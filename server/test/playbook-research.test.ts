import type { RuleSnapshot, VersionSnapshot, WatchEntry } from "@scp/shared/playbook";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  jobs,
  llmCalls,
  notifications,
  playbookChanges,
  playbookProposals,
  playbookRules,
  playbookVersions,
  schedules,
  watchedPages,
} from "../src/db/schema.js";
import type { RawRequest, RawResponse } from "../src/lib/fetch.js";
import { UNTRUSTED_CONTENT_RULES } from "../src/lib/untrusted.js";
import { costOf } from "../src/llm/client.js";
import type { FakeReply, FakeRequest } from "../src/llm/providers/fake.js";
import { clearRole, setRole } from "../src/llm/roles.js";
import { invalidateSpendCache } from "../src/llm/usage-limit.js";
import {
  changedPassages,
  PAGE_LIMITS,
  parseFeed,
  quoteOnPage,
  setResearchFetchHooks,
} from "../src/modules/playbook/pages.js";
import { RESEARCH_JOB, RESEARCH_LIMITS } from "../src/modules/playbook/research.js";
import {
  createProposal,
  decideProposal,
  getActiveRules,
  getProposal,
  getVersion,
} from "../src/modules/playbook/store.js";
import { SEED_RULES, SEED_WATCH_LIST } from "../src/seed/index.js";
import { getSetting, setSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";

/*
 * The tests replace the seeded playbook with fixture rules and the watch list with fixture
 * sources. Pages and feeds come from `web`; nothing leaves the process.
 */

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});

const DOCS = "https://docs.example.com/titles";
const LINKS = "https://docs.example.com/links";
const FEED = "https://data.example.org/feed";
const post = (n: number) => `https://data.example.org/post-${n}`;

const entry = (url: string, over: Partial<WatchEntry> = {}): WatchEntry => ({
  url,
  title: `Source ${url}`,
  type: "page",
  authority: "official",
  categories: ["meta"],
  ...over,
});

const TITLES_TEXT = [
  "Write a descriptive title for every page so that readers know what they will get from it.",
  "Avoid repeating the same words in a title, because it looks like spam to readers and to us.",
  "A title that is out of date can be replaced with other text from the page in the results.",
];
const LINKS_TEXT = [
  "Link text should say where the link goes, in a few words that fit into the sentence.",
  "Every page you care about should have a link from at least one other page on your site.",
  "Avoid generic link text, because it tells the reader nothing about the page behind it.",
];
const NEW_PARAGRAPH =
  "Titles longer than the display are now shortened in the middle, not at the end.";
const STUDY_TEXT = [
  "We measured 12,000 answers from three AI assistants over the course of eight weeks in total.",
  "Pages with a comparison table were cited in 31 percent of the answers, against 18 percent without.",
  "The sample covers English queries only and the tables were counted by a script, not by hand.",
];

const html = (paragraphs: readonly string[]) =>
  `<html><head><title>T</title></head><body><nav>Home Docs</nav><main>${paragraphs
    .map((p) => `<p>${p}</p>`)
    .join("")}</main></body></html>`;

type Item = { id: number; title?: string; days?: number };
const rss = (items: readonly Item[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${items
    .map(
      ({ id, title, days = 1 }) =>
        `<item><title>${title ?? `Post ${id}`}</title><link>${post(id)}</link><guid>g-${id}</guid><description>&lt;p&gt;Summary ${id}&lt;/p&gt;</description><pubDate>${new Date(Date.now() - days * 86_400_000).toUTCString()}</pubDate></item>`,
    )
    .join("")}</channel></rss>`;

/** What the fake web serves: a body, or an HTTP status. */
let web: Record<string, string | number> = {};

function fixtureRule(key: string, over: Partial<RuleSnapshot> = {}): RuleSnapshot {
  return {
    key,
    title: `Rule ${key}`,
    body: `Do the practice of ${key}.`,
    why: "The documentation says so.",
    applies_to: "Every article.",
    set_aside_when: "",
    evidence_level: "documented",
    category: "meta",
    acted_by: "writer",
    tier: "should",
    person_input: "",
    sources: [{ url: DOCS, title: "Docs", accessed: "2026-01-01" }],
    evidence: {},
    status: "active",
    ...over,
  };
}

const RULES = [
  fixtureRule("title-rule", { tier: "must" }),
  fixtureRule("spam-rule"),
  fixtureRule("table-rule", {
    category: "geo",
    evidence_level: "study",
    sources: [{ url: "https://old.example.org/study", title: "Study", accessed: "2026-01-01" }],
  }),
  fixtureRule("link-rule", {
    category: "links",
    sources: [{ url: LINKS, title: "Links", accessed: "2026-01-01" }],
  }),
];

/** Replaces the playbook with the fixture rules as version 1. */
async function resetPlaybook(rules: readonly RuleSnapshot[] = RULES) {
  for (const table of [playbookChanges, playbookProposals, playbookVersions, playbookRules]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
  await t.db.insert(playbookRules).values(
    rules.map((r) => ({
      siteId: t.siteId,
      key: r.key,
      title: r.title,
      body: r.body,
      why: r.why,
      appliesTo: r.applies_to,
      setAsideWhen: r.set_aside_when,
      evidenceLevel: r.evidence_level,
      category: r.category,
      actedBy: r.acted_by,
      tier: r.tier,
      personInput: r.person_input,
      sources: r.sources,
      evidence: r.evidence,
      origin: "seed" as const,
    })),
  );
  const snapshot: VersionSnapshot = { rules: [...rules] };
  await t.db
    .insert(playbookVersions)
    .values({ siteId: t.siteId, number: 1, snapshot, note: "fixture" });
}

// ---- The fake model ----

type Proposal = {
  action: "modify" | "retire" | "add";
  key: string;
  set?: Record<string, string>;
  reason?: string;
  quote: string;
  replaces?: string;
};
type Check = { key: string; supported: boolean; quote?: string; reason?: string };
/** The model's answer per source address; a source without one gets an empty answer. */
let answers: Record<string, { checks?: Check[]; proposals?: Proposal[] }> = {};
let picks: number[] = [];

function responder(req: FakeRequest): FakeReply {
  if (req.op !== "object") throw new Error(`unexpected fake request ${req.op}`);
  if (req.req.schemaName === "feed_picks") {
    return { text: JSON.stringify({ picks: picks.map((item) => ({ item, reason: "Data." })) }) };
  }
  const url = /^Source: (.*)$/m.exec(promptOf(req))?.[1] ?? "";
  const { checks = [], proposals = [] } = answers[url] ?? {};
  return {
    text: JSON.stringify({
      checks: checks.map((c) => ({ quote: "", reason: "", ...c })),
      proposals: proposals.map((p) => ({
        reason: "The page says so.",
        replaces: "",
        ...p,
        set: Object.entries(p.set ?? {}).map(([field, value]) => ({ field, value })),
      })),
    }),
  };
}

function promptOf(req: FakeRequest): string {
  if (req.op !== "object") return "";
  const content = req.req.messages[0]?.content;
  return typeof content === "string" ? content : JSON.stringify(content);
}
const calls = (name: string) =>
  t.fake.anthropic.requests.filter((r) => r.op === "object" && r.req.schemaName === name);
const rolesUsed = async () =>
  [...new Set((await t.db.select().from(llmCalls)).map((c) => c.role))].sort();
const readCalls = () => calls("playbook_page");

const newRule = (over: Record<string, string> = {}) => ({
  title: "Use tables for comparisons",
  body: "Put a comparison into a table.",
  why: "A study of 12,000 answers found it.",
  applies_to: "Comparisons.",
  set_aside_when: "",
  evidence_level: "study",
  tier: "should",
  category: "geo",
  acted_by: "writer",
  person_input: "",
  ...over,
});

beforeEach(async () => {
  web = { [DOCS]: html(TITLES_TEXT), [LINKS]: html(LINKS_TEXT) };
  answers = {};
  picks = [];
  setResearchFetchHooks({
    request: async (req: RawRequest): Promise<RawResponse> => {
      const url = req.url.toString();
      const body = web[url] ?? 404;
      return {
        status: typeof body === "number" ? body : 200,
        headers: { "content-type": url === FEED ? "application/rss+xml" : "text/html" },
        body: (async function* () {
          yield Buffer.from(typeof body === "number" ? "Error" : body);
        })(),
        destroy() {},
      };
    },
    resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
  });
  t.fake.anthropic.setResponder(responder);
  t.fake.anthropic.requests.length = 0;
  for (const table of [llmCalls, jobs, notifications, watchedPages]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
  await setSetting(t.db, t.siteId, "research_watch_list", [
    entry(DOCS),
    entry(LINKS, { categories: ["links"] }),
  ]);
  await setSetting(t.db, t.siteId, "playbook_max_rules", 30);
  await resetPlaybook();
});
afterEach(() => setResearchFetchHooks(undefined));

async function runJob() {
  const job = await t.ctx.enqueue({ siteId: t.siteId, type: RESEARCH_JOB, payload: {} });
  await t.runJobs();
  const [row] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
  if (!row) throw new Error("job vanished");
  return row;
}

type Result = {
  outcome: string;
  summary: string;
  proposal_id: string | null;
  report: import("@scp/shared/playbook").ResearchRunReport;
};
async function run(): Promise<Result> {
  t.fake.anthropic.requests.length = 0;
  const row = await runJob();
  expect(row.error).toBeNull();
  expect(row.status).toBe("succeeded");
  return row.result as Result;
}
const proposalOf = async (r: Result) => {
  const p = await getProposal(t.db, t.siteId, r.proposal_id as string);
  if (!p) throw new Error("no proposal");
  return p;
};
const ruleOf = async (key: string) =>
  (await getActiveRules(t.db, t.siteId)).find((r) => r.key === key);
const decide = async (r: Result, approve: boolean) =>
  t.request("admin", "POST", `/api/playbook/proposals/${r.proposal_id}/decide`, {
    decisions: (await proposalOf(r)).changes.map((c) => ({ change_id: c.id, approve })),
  });
const watched = async (url: string) =>
  (await t.db.select().from(watchedPages).where(eq(watchedPages.url, url)))[0];

describe("first run", () => {
  it("reads each whole page and records a quoted check per rule that cites it", async () => {
    answers = {
      [DOCS]: {
        checks: [
          { key: "title-rule", supported: true, quote: TITLES_TEXT[0] },
          { key: "spam-rule", supported: false, reason: "The page says nothing on this." },
          // Not cited by the rule, so no check.
          { key: "link-rule", supported: true, quote: TITLES_TEXT[1] },
        ],
      },
      [LINKS]: {
        checks: [{ key: "link-rule", supported: true, quote: "This sentence is not on the page." }],
      },
    };
    const r = await run();
    expect(r.outcome).toBe("no_changes");
    expect(r.proposal_id).toBeNull();
    expect(readCalls()).toHaveLength(2);
    const [first] = readCalls();
    expect(await rolesUsed()).toEqual(["research"]);
    expect(first?.op === "object" && first.req.webSearch).toBeUndefined();
    expect(first?.op === "object" && first.req.system).toContain(UNTRUSTED_CONTENT_RULES);
    const prompt = promptOf(first as FakeRequest);
    for (const p of TITLES_TEXT) expect(prompt).toContain(p);
    const toCheck = /Rules to check:\n([\s\S]*?)\n\n/.exec(prompt)?.[1]?.split("\n");
    expect(toCheck?.sort()).toEqual(["- spam-rule", "- title-rule"]);
    expect(prompt).toContain("Do the practice of title-rule.");
    expect(prompt).toContain("- [link-rule] Rule link-rule");
    expect(prompt).not.toContain("Do the practice of link-rule.");

    expect(r.report.pages.map((p) => p.status)).toEqual(["new", "new"]);
    expect(r.report.checks.map((c) => [c.key, c.supported])).toEqual([
      ["title-rule", true],
      ["spam-rule", false],
    ]);
    expect(r.report.dropped.map((d) => d.key)).toEqual(["link-rule"]);
    expect(r.summary).toContain("found no support");
    // The outcome is stored with the rule, without a new version and not as a hand edit.
    expect((await ruleOf("title-rule"))?.evidence.page_checks).toMatchObject([
      { url: DOCS, supported: true, quote: TITLES_TEXT[0] },
    ]);
    expect((await ruleOf("spam-rule"))?.evidence.page_checks).toMatchObject([
      { url: DOCS, supported: false, reason: "The page says nothing on this." },
    ]);
    expect(await getVersion(t.db, t.siteId, 2)).toBeNull();
  });

  it("says when a long page was read in part", async () => {
    const long = Array.from({ length: 900 }, (_, i) => `Paragraph number ${i}. ${TITLES_TEXT[0]}`);
    web[DOCS] = html(long);
    const r = await run();
    expect(r.report.pages[0]?.note).toContain("only its first part");
    expect(promptOf(readCalls()[0] as FakeRequest).length).toBeLessThan(
      PAGE_LIMITS.pageChars + 10_000,
    );
  });
});

describe("later runs", () => {
  it("makes no model call for unchanged pages, also when only noise changed", async () => {
    await run();
    const same = await run();
    expect(t.fake.anthropic.requests).toHaveLength(0);
    expect(same.report.pages.map((p) => p.status)).toEqual(["unchanged", "unchanged"]);
    web[DOCS] = html([
      "Last updated 2026-12-20 UTC.",
      "Menu",
      ...TITLES_TEXT.map((p) => ` ${p}\n`),
    ]);
    await run();
    expect(t.fake.anthropic.requests).toHaveLength(0);
    expect(await watched(DOCS)).toMatchObject({ lastChangedAt: null, lastError: null });
  });

  it("sends what changed, and turns a quoted change into one proposal for review", async () => {
    answers = {
      [DOCS]: {
        checks: [
          { key: "title-rule", supported: true, quote: TITLES_TEXT[2] },
          { key: "spam-rule", supported: true, quote: TITLES_TEXT[1] },
        ],
      },
    };
    await run();
    web[DOCS] = html([TITLES_TEXT[0], TITLES_TEXT[1], NEW_PARAGRAPH] as string[]);
    answers = {
      [DOCS]: {
        proposals: [
          {
            action: "modify",
            key: "title-rule",
            set: { body: "Put the main words at both ends.", title: "Rule title-rule" },
            reason: "Titles are now shortened in the middle.",
            quote: NEW_PARAGRAPH.replace("not at", "not  at"),
          },
        ],
      },
    };
    const r = await run();
    expect(readCalls()).toHaveLength(1);
    const prompt = promptOf(readCalls()[0] as FakeRequest);
    expect(prompt).toContain(`+ ${NEW_PARAGRAPH}`);
    expect(prompt).toContain(TITLES_TEXT[1]);
    expect(prompt).not.toContain(TITLES_TEXT[0]);
    expect(prompt).toMatch(/Gone from the page:[\s\S]*A title that is out of date/);
    // Only the rule whose stored quote is gone needs a new check.
    expect(prompt).toContain("Rules to check:\n- title-rule\n\n");

    expect(r.outcome).toBe("proposed");
    const p = await proposalOf(r);
    expect(p).toMatchObject({ source: "research", status: "pending" });
    expect(p.run_report?.proposed).toMatchObject([
      { action: "modify", key: "title-rule", fields: ["body"], url: DOCS },
    ]);
    expect(p.changes[0]?.evidence).toMatchObject({ quote: expect.stringContaining("shortened") });
    // Nothing applies before a person approves.
    expect((await ruleOf("title-rule"))?.body).toBe("Do the practice of title-rule.");
    const raised = await t.db.select().from(notifications);
    expect(raised.map((n) => n.kind)).toEqual(["playbook_proposal_pending"]);

    expect((await decide(r, true)).statusCode).toBe(200);
    expect(await ruleOf("title-rule")).toMatchObject({
      body: "Put the main words at both ends.",
      tier: "must",
    });
    expect((await watched(DOCS))?.lastChangedAt).not.toBeNull();
  });

  it("drops a proposal whose quote is not on the page", async () => {
    answers = {
      [DOCS]: {
        proposals: [
          { action: "retire", key: "spam-rule", quote: "Repeating words in a title is now fine." },
          { action: "retire", key: "title-rule", quote: "a title" },
          { action: "retire", key: "no-such-rule", quote: TITLES_TEXT[0] as string },
        ],
      },
    };
    const r = await run();
    expect(r.outcome).toBe("no_changes");
    expect(r.report.dropped).toMatchObject([
      { key: "spam-rule", reason: "The quote is not on the page.", url: DOCS },
      { key: "title-rule", reason: "The quote is not on the page." },
      { key: "no-such-rule", reason: "There is no such rule." },
    ]);
  });
});

describe("what research may change", () => {
  const modify = (key: string, quote = TITLES_TEXT[0] as string): Proposal => ({
    action: "modify",
    key,
    set: { body: `A new body for ${key}.` },
    reason: "The page says more.",
    quote,
  });

  it("leaves hand-edited rules and rules from the site's own data alone", async () => {
    await resetPlaybook([
      ...RULES,
      fixtureRule("own-data-rule", { evidence_level: "site_data", sources: [] }),
    ]);
    const { id } = (await ruleOf("title-rule")) ?? {};
    const edit = await t.request("admin", "PATCH", `/api/playbook/rules/${id}`, {
      body: "Our own wording.",
    });
    expect(edit.statusCode).toBe(200);
    answers = { [DOCS]: { proposals: [modify("title-rule"), modify("own-data-rule")] } };
    const r = await run();
    expect(r.outcome).toBe("no_changes");
    expect(r.report.suggestions).toMatchObject([
      { key: "title-rule", why_not_changed: "A person edited this rule.", url: DOCS },
      { key: "own-data-rule", finding: "The page says more." },
    ]);
    expect((await ruleOf("title-rule"))?.body).toBe("Our own wording.");
  });

  it("does not repeat a rejected change until the page has new text for it", async () => {
    answers = { [DOCS]: { proposals: [modify("title-rule")] } };
    const first = await run();
    expect((await decide(first, false)).statusCode).toBe(200);

    web[DOCS] = html([...TITLES_TEXT, NEW_PARAGRAPH]);
    const second = await run();
    expect(promptOf(readCalls()[0] as FakeRequest)).toMatch(
      /Rejected by a person[^\n]*\n- modify \[title-rule\]/,
    );
    expect(second.outcome).toBe("no_changes");
    expect(second.report.dropped[0]?.reason).toContain("A person rejected this modify before");

    const later = "Titles are now taken from the first heading whenever the two of them differ.";
    web[DOCS] = html([...TITLES_TEXT, NEW_PARAGRAPH, later]);
    answers = { [DOCS]: { proposals: [modify("title-rule", later)] } };
    expect((await run()).outcome).toBe("proposed");
  });

  it("does not stack a second change on a rule whose change still waits", async () => {
    answers = { [DOCS]: { proposals: [modify("title-rule")] } };
    const first = await run();
    web[DOCS] = html([...TITLES_TEXT, NEW_PARAGRAPH]);
    answers = { [DOCS]: { proposals: [modify("title-rule", NEW_PARAGRAPH)] } };
    const second = await run();
    expect(second.report.suggestions[0]?.why_not_changed).toContain("waits for a decision");
    expect((await proposalOf(first)).status).toBe("pending");
  });

  it("does not count the publishing checklist toward the cap", async () => {
    await resetPlaybook([...RULES, fixtureRule("dates-rule", { acted_by: "publisher" })]);
    await setSetting(t.db, t.siteId, "playbook_max_rules", 5);
    const add = (key: string, over: Record<string, string> = {}, replaces = ""): Proposal => ({
      action: "add",
      key,
      set: newRule({ title: `New ${key}`, ...over }),
      quote: TITLES_TEXT[1] as string,
      replaces,
    });
    answers = {
      [DOCS]: {
        proposals: [
          add("one"),
          add("bylines", { acted_by: "publisher" }),
          add("two"),
          // Retiring a checklist rule makes no room for a writer rule.
          add("three", {}, "dates-rule"),
        ],
      },
    };
    const r = await run();
    expect(promptOf(readCalls()[0] as FakeRequest)).toContain(
      "The playbook has 4 writer and planner rules, and the limit is 5. Publisher rules do not count.",
    );
    expect(r.report).toMatchObject({ active_rules: 4, max_rules: 5 });
    expect(r.report.proposed.map((p) => p.key)).toEqual(["one", "bylines"]);
    expect(r.report.suggestions.map((x) => x.key)).toEqual(["two", "three"]);
    // Waiting additions count the same way in the next run.
    answers = {};
    web[DOCS] = html([...TITLES_TEXT, NEW_PARAGRAPH]);
    await run();
    expect(promptOf(readCalls().at(-1) as FakeRequest)).toContain("has 5 writer and planner rules");
  });

  it("keeps additions beyond the cap as suggestions unless they replace a rule", async () => {
    await setSetting(t.db, t.siteId, "playbook_max_rules", 5);
    const add = (key: string, over: Partial<Proposal> = {}): Proposal => ({
      action: "add",
      key,
      set: newRule({ title: `New ${key}`, evidence_level: "documented", tier: "must" }),
      quote: TITLES_TEXT[1] as string,
      ...over,
    });
    answers = {
      [DOCS]: { proposals: [add("one"), add("two"), add("three", { replaces: "spam-rule" })] },
    };
    const r = await run();
    expect(promptOf(readCalls()[0] as FakeRequest)).toContain(
      "The playbook has 4 writer and planner rules, and the limit is 5.",
    );
    // The next source is told that the limit is reached.
    expect(promptOf(readCalls()[1] as FakeRequest)).toContain("you add that replaces none");
    expect(r.report).toMatchObject({ active_rules: 4, max_rules: 5 });
    expect(r.report.proposed.map((p) => [p.action, p.key])).toEqual([
      ["add", "one"],
      ["add", "three"],
      ["retire", "spam-rule"],
    ]);
    expect(r.report.suggestions).toMatchObject([
      {
        key: "two",
        why_not_changed: expect.stringContaining("limit of 5 writer and planner rules"),
      },
    ]);
    expect((await decide(r, true)).statusCode).toBe(200);
    expect(await getActiveRules(t.db, t.siteId)).toHaveLength(5);
    // An official page can carry a must.
    expect((await ruleOf("one"))?.tier).toBe("must");
  });
});

describe("feeds", () => {
  const watchFeed = (authority: "geo" | "official" = "geo") =>
    setSetting(t.db, t.siteId, "research_watch_list", [
      entry(DOCS),
      entry(FEED, { type: "feed", authority, categories: ["geo"] }),
    ]);

  it("first looks at recent items only, then at new ones, and reads at most three", async () => {
    await watchFeed();
    const many = Array.from({ length: 14 }, (_, i) => ({ id: i + 1 }));
    web[FEED] = rss([{ id: 99, title: "Too old", days: 90 }, ...many]);
    for (const { id } of many) web[post(id)] = html(STUDY_TEXT);
    picks = [1, 2, 3, 4, 40];
    const r = await run();
    const [pick] = calls("feed_picks");
    expect(await rolesUsed()).toEqual(["fast", "research"]);
    expect(pick?.op === "object" && pick.req.system).toContain(UNTRUSTED_CONTENT_RULES);
    const prompt = promptOf(pick as FakeRequest);
    expect(prompt).toContain("1. Post 1\n   Summary 1");
    expect(prompt).toContain(`${RESEARCH_LIMITS.itemsFirstRun}. Post`);
    expect(prompt).not.toContain(`${RESEARCH_LIMITS.itemsFirstRun + 1}. Post`);
    expect(prompt).not.toContain("Too old");
    expect(r.report.pages.filter((p) => p.kind === "item").map((p) => p.url)).toEqual([
      post(1),
      post(2),
      post(3),
    ]);

    await run();
    expect(t.fake.anthropic.requests).toHaveLength(0);

    web[FEED] = rss([{ id: 20 }, ...many]);
    web[post(20)] = html(STUDY_TEXT);
    picks = [1];
    const later = await run();
    expect(promptOf(calls("feed_picks")[0] as FakeRequest)).toContain("1. Post 20");
    expect(promptOf(calls("feed_picks")[0] as FakeRequest)).not.toContain("Post 1\n");
    expect(later.report.pages.filter((p) => p.kind === "item")).toHaveLength(1);
  });

  it("an outside source cannot create a must or change a documented rule", async () => {
    await watchFeed();
    web[FEED] = rss([{ id: 1 }]);
    web[post(1)] = html(STUDY_TEXT);
    picks = [1];
    const quote = STUDY_TEXT[1] as string;
    answers = {
      [post(1)]: {
        proposals: [
          {
            action: "add",
            key: "tables",
            set: newRule({ tier: "must", evidence_level: "documented" }),
            quote,
          },
          { action: "modify", key: "table-rule", set: { tier: "must" }, quote },
          { action: "retire", key: "title-rule", quote },
        ],
      },
    };
    const r = await run();
    const change = (await proposalOf(r)).changes.find((c) => c.action === "add");
    expect(change?.after).toMatchObject({
      tier: "should",
      evidence_level: "practitioner_consensus",
      sources: [{ url: post(1) }],
    });
    expect(r.report.proposed.map((p) => p.key)).toEqual(["tables"]);
    expect(r.report.dropped).toMatchObject([{ key: "table-rule" }]);
    expect(r.report.suggestions).toMatchObject([
      { key: "title-rule", why_not_changed: expect.stringContaining("not official") },
    ]);
  });

  it("looks again at a picked item that could not be read", async () => {
    await watchFeed();
    web[FEED] = rss([{ id: 1 }, { id: 2 }]);
    picks = [1];
    const r = await run();
    expect(r.report.pages.find((p) => p.kind === "item")).toMatchObject({
      status: "failed",
      error: expect.stringContaining("404"),
    });
    web[post(1)] = html(STUDY_TEXT);
    const again = await run();
    expect(promptOf(calls("feed_picks")[0] as FakeRequest)).not.toContain("Post 2");
    expect(again.report.pages.find((p) => p.kind === "item")?.status).toBe("new");
  });
});

describe("failures", () => {
  it("one page failing does not fail the run, and repeated failures are flagged", async () => {
    web[LINKS] = 403;
    const first = await run();
    expect(first.report.pages).toMatchObject([
      { url: DOCS, status: "new" },
      { url: LINKS, status: "failed", failed_runs: 1, error: expect.stringContaining("403") },
    ]);
    expect(first.summary).not.toContain("Failing for several runs");
    await run();
    const third = await run();
    expect(third.report.pages[1]?.failed_runs).toBe(RESEARCH_LIMITS.repeatedFailures);
    expect(third.summary).toContain(`Failing for several runs: Source ${LINKS}`);
    // The page is read as new once it answers.
    web[LINKS] = html(LINKS_TEXT);
    expect((await run()).report.pages[1]).toMatchObject({ status: "new", failed_runs: 0 });
  });

  it("an unusable answer for one page is reported, and the page is read again", async () => {
    let bad = true;
    t.fake.anthropic.setResponder((req) => {
      if (bad && promptOf(req).startsWith(`Source: ${LINKS}`)) return { text: '{"checks": 1}' };
      return responder(req);
    });
    const r = await run();
    expect(r.report.pages[1]).toMatchObject({ status: "failed" });
    expect(r.report.pages[1]?.error).toContain("answer could not be used");
    bad = false;
    expect((await run()).report.pages.map((p) => p.status)).toEqual(["unchanged", "new"]);
  });

  it("fails with a clear error when no source can be read", async () => {
    web = { [DOCS]: 403, [LINKS]: html(["Loading"]) };
    const row = await runJob();
    expect(row.status).toBe("failed");
    expect(JSON.stringify(row.error)).toContain("None of the 2 watched sources could be read");
    expect(t.fake.anthropic.requests).toHaveLength(0);
    expect(await watched(LINKS)).toMatchObject({
      failedRuns: 1,
      lastError: expect.stringContaining("no readable text"),
    });
  });

  it("reuses finished readings on a retry", async () => {
    let fail = true;
    t.fake.anthropic.setResponder((req) => {
      if (fail && promptOf(req).startsWith(`Source: ${LINKS}`)) {
        fail = false;
        return { error: new Error("model overloaded") };
      }
      return responder(req);
    });
    const job = await t.ctx.enqueue({ siteId: t.siteId, type: RESEARCH_JOB, payload: {} });
    await t.runJobs();
    let [row] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(row?.status).toBe("queued");
    await t.db
      .update(jobs)
      .set({ runAfter: new Date(Date.now() - 60_000) })
      .where(eq(jobs.id, job.id));
    await t.runJobs();
    [row] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(row?.status).toBe("succeeded");
    expect(readCalls().filter((c) => promptOf(c).startsWith(`Source: ${DOCS}`))).toHaveLength(1);
  });

  it("stops at the spending limit instead of storing a partial run", async () => {
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: 0 });
    await setSetting(t.db, t.siteId, "pricing", {
      "fake-model": { input_per_mtok: 1, output_per_mtok: 1 },
    });
    invalidateSpendCache();
    try {
      const job = await t.ctx.enqueue({
        siteId: t.siteId,
        type: RESEARCH_JOB,
        payload: {},
        maxAttempts: 1,
      });
      await t.runJobs();
      const [row] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
      expect(row?.status).toBe("failed");
      expect(JSON.stringify(row?.error)).toContain("spending limit");
      expect(await watched(DOCS)).toBeUndefined();
      const [v] = await t.db
        .select()
        .from(playbookVersions)
        .where(eq(playbookVersions.siteId, t.siteId))
        .orderBy(desc(playbookVersions.number));
      expect(v?.number).toBe(1);
    } finally {
      await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null });
      invalidateSpendCache();
    }
  });

  it("fails permanently when a role is not usable", async () => {
    const deps = { db: t.db, config: t.config, adapters: t.ctx.adapters };
    for (const role of ["research", "fast"] as const) {
      await setRole(deps, t.siteId, role, { provider: "anthropic", model: "m", enabled: false });
      try {
        const row = await runJob();
        expect(row.status).toBe("failed");
        expect(JSON.stringify(row.error)).toContain("research_not_configured");
        expect(t.fake.anthropic.requests).toHaveLength(0);
      } finally {
        await clearRole(deps, t.siteId, role);
      }
    }
  });
});

describe("routes, schedule and settings", () => {
  it("is scheduled every 14 days, enabled by default", async () => {
    await t.syncSchedules();
    const [s] = await t.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.siteId, t.siteId), eq(schedules.key, "playbook.research")));
    expect(s).toMatchObject({ jobType: RESEARCH_JOB, intervalSeconds: 1_209_600, enabled: true });
  });

  it("the route is admin-only and enqueues the job", async () => {
    expect((await t.request("editor", "POST", "/api/playbook/research")).statusCode).toBe(403);
    const res = await t.request("admin", "POST", "/api/playbook/research");
    expect(res.statusCode).toBe(202);
    const again = await t.request("admin", "POST", "/api/playbook/research");
    expect(again.json().job_id).toBe(res.json().job_id);
  });

  it("shows the watch list with its status and the last report", async () => {
    const before = await t.request("editor", "GET", "/api/playbook/research");
    expect(before.json()).toMatchObject({
      watch_list: [{ url: DOCS, last_checked_at: null, failed_runs: 0 }, { url: LINKS }],
      max_rules: 30,
      last_run: null,
    });
    web[LINKS] = 403;
    await run();
    const after = (await t.request("editor", "GET", "/api/playbook/research")).json();
    expect(after.watch_list[0]).toMatchObject({ last_error: null });
    expect(after.watch_list[0].last_checked_at).not.toBeNull();
    expect(after.watch_list[1]).toMatchObject({ failed_runs: 1, last_error: expect.any(String) });
    expect(after.last_run.report.outcome).toBe("no_changes");

    // A run report in the shape of an earlier version reads as none.
    await t.db.update(jobs).set({ result: { report: { calls: [], confirmed: [] } } });
    const old = await t.request("editor", "GET", "/api/playbook/research");
    expect(old.statusCode).toBe(200);
    expect(old.json().last_run).toBeNull();
  });

  it("forgets a source that left the watch list", async () => {
    await run();
    await setSetting(t.db, t.siteId, "research_watch_list", [entry(DOCS)]);
    await run();
    expect(await watched(LINKS)).toBeUndefined();
    expect(await watched(DOCS)).toBeDefined();
  });

  it("has a seeded watch list and validates the settings", async () => {
    const put = (key: string, value: unknown) =>
      t.request("admin", "PUT", `/api/settings/${key}`, { value });
    expect((await put("research_watch_list", SEED_WATCH_LIST)).statusCode).toBe(200);
    expect((await put("research_watch_list", [])).statusCode).toBe(400);
    expect((await put("research_watch_list", [entry("ftp://x.example")])).statusCode).toBe(400);
    expect((await put("research_watch_list", [entry(DOCS), entry(DOCS)])).statusCode).toBe(400);
    expect((await put("playbook_max_rules", 0)).statusCode).toBe(400);
    expect((await put("playbook_max_rules", 40)).statusCode).toBe(200);
    expect(await getSetting(t.db, t.siteId, "playbook_max_rules")).toBe(40);
    for (const gone of ["research_brief", "playbook_research_apply", "research_primary_hosts"]) {
      expect((await t.request("admin", "GET", `/api/settings/${gone}`)).statusCode).toBe(404);
    }
    // The seed covers every page the watch list can check a seeded rule against.
    const cited = new Set(SEED_RULES.flatMap((r) => r.sources.map((s) => s.url)));
    const official = SEED_WATCH_LIST.filter((e) => e.type === "page");
    expect(official.filter((e) => cited.has(e.url)).length).toBeGreaterThan(15);
  });

  it("counts web searches in a call's cost when the model has a search price", () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0, searches: 8 };
    const pricing = { m: { input_per_mtok: 1, output_per_mtok: 1, search_per_1k: 10 } };
    expect(costOf(pricing, "m", usage)).toBeCloseTo(1.08);
    expect(costOf({ m: { input_per_mtok: 1, output_per_mtok: 1 } }, "m", usage)).toBeCloseTo(1);
  });
});

describe("restoring a version", () => {
  it("creates a new version equal to the restored one, and it is not a hand edit", async () => {
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "s",
      changes: [
        { action: "modify", key: "title-rule", set: { body: "Changed." }, rationale: "r" },
        { action: "retire", key: "spam-rule", rationale: "r" },
        {
          action: "add",
          rule: { key: "added-then-reverted", title: "T", body: "B", category: "other" },
          rationale: "r",
        },
      ],
    });
    await decideProposal(
      t.db,
      t.siteId,
      p.id,
      p.changes.map((c) => ({ change_id: c.id, approve: true })),
      null,
    );
    expect(
      (await t.request("editor", "POST", "/api/playbook/versions/1/restore", {})).statusCode,
    ).toBe(403);
    const res = await t.request("admin", "POST", "/api/playbook/versions/1/restore", {});
    expect(res.statusCode).toBe(201);
    expect(res.json().version.number).toBe(3);
    const v1 = await getVersion(t.db, t.siteId, 1);
    const v3 = await getVersion(t.db, t.siteId, 3);
    const byKey = (rules: readonly RuleSnapshot[] = []) =>
      [...rules].sort((a, b) => a.key.localeCompare(b.key));
    expect(byKey(v3?.snapshot.rules)).toEqual(byKey(v1?.snapshot.rules));
    expect(v3?.change_summary?.restored_from).toBe(1);
    expect(v3?.change_summary?.added.map((a) => a.key)).toEqual(["spam-rule"]);
    expect(v3?.change_summary?.retired.map((a) => a.key)).toEqual(["added-then-reverted"]);

    const again = await t.request("admin", "POST", "/api/playbook/versions/3/restore", {});
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_current");
    expect(
      (await t.request("admin", "POST", "/api/playbook/versions/99/restore", {})).statusCode,
    ).toBe(404);

    // A restored rule is not a hand edit: research may change it like any other.
    answers = {
      [DOCS]: {
        proposals: [
          { action: "retire", key: "title-rule", quote: TITLES_TEXT[0] as string },
          { action: "retire", key: "spam-rule", quote: TITLES_TEXT[0] as string },
        ],
      },
    };
    const r = await run();
    expect(r.report.proposed.map((x) => x.key)).toEqual(["title-rule", "spam-rule"]);
  });
});

describe("page text, quotes and feeds", () => {
  it("compares paragraphs and ignores dates, labels and order", () => {
    const [a, b, c] = TITLES_TEXT as [string, string, string];
    const before = [a, b, c].join("\n\n");
    expect(changedPassages(before, ["Updated 3 May 2026", a, "New", b, c].join("\n\n"))).toBeNull();
    expect(changedPassages(before, [b, a, c].join("\n\n"))).toBeNull();
    expect(changedPassages(before, [a, b].join("\n\n"))).toEqual({ passages: "", removed: c });
    const diff = changedPassages(before, [a, b, c, NEW_PARAGRAPH].join("\n\n"));
    expect(diff).toEqual({ passages: `${c}\n\n+ ${NEW_PARAGRAPH}`, removed: "" });
  });

  it("finds a quote whatever its quote marks and white space, but not a changed one", () => {
    const page = "He said \u201cit\u2019s a good\n idea\u201d to write \u2013 and to read.";
    expect(quoteOnPage('"it\'s a good idea" to write - and', page)).toBe(true);
    expect(quoteOnPage("it's a great idea to write", page)).toBe(false);
    expect(quoteOnPage("to write", page)).toBe(false);
  });

  it("reads RSS and Atom, and refuses anything else", () => {
    expect(parseFeed(rss([{ id: 7 }]))).toMatchObject([
      { id: "g-7", title: "Post 7", url: post(7), summary: "Summary 7" },
    ]);
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>a1</id><title>A</title><link rel="alternate" href="https://x.example/a"/><summary>S</summary><published>2026-12-01T00:00:00Z</published></entry></feed>`;
    expect(parseFeed(atom)).toEqual([
      {
        id: "a1",
        title: "A",
        url: "https://x.example/a",
        summary: "S",
        date: "2026-12-01T00:00:00.000Z",
      },
    ]);
    expect(parseFeed("<html><body>Blocked</body></html>")).toBeNull();
  });
});
