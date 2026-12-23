import type { ResearchState, SourceRunReport, WatchEntry } from "@scp/shared/playbook";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  events,
  jobs,
  llmCalls,
  notifications,
  schedules,
  sites,
  sourceSuggestions,
  watchedPages,
} from "../src/db/schema.js";
import type { RawRequest, RawResponse } from "../src/lib/fetch.js";
import { UNTRUSTED_CONTENT_RULES } from "../src/lib/untrusted.js";
import { setResearchFetchHooks } from "../src/modules/playbook/pages.js";
import { NOT_LISTED_AS_OFFICIAL, SOURCES_JOB } from "../src/modules/playbook/sources.js";
import { getSetting, setSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";

/* The web is `web` below and the model is a fake; nothing leaves the process. */

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});

const DOCS = "https://docs.example.com/titles";
const FEED = "https://data.example.org/feed";
const NEW_DOC = "https://docs.example.com/answers";
const NEW_FEED = "https://lab.example.net/rss";

const entry = (url: string, over: Partial<WatchEntry> = {}): WatchEntry => ({
  url,
  title: `Source ${url}`,
  type: "page",
  authority: "official",
  categories: ["meta"],
  ...over,
});
const LIST = [entry(DOCS), entry(FEED, { type: "feed", authority: "geo", categories: ["geo"] })];

const PAGE = `<html><body><main><p>${"A page with enough text to be read by the program. ".repeat(8)}</p></main></body></html>`;
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Post</title><link>https://lab.example.net/1</link></item></channel></rss>`;
const EMPTY_RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title></channel></rss>`;

/** A body, an HTTP status, or an address to redirect to. */
let web: Record<string, string | number | { to: string }> = {};
let fetched: string[] = [];

type Addition = WatchEntry & { reason: string };
const add = (url: string, over: Partial<Addition> = {}): Addition => ({
  ...entry(url),
  reason: "It adds something.",
  ...over,
});
let answer: { additions: Addition[]; removals: { url: string; reason: string }[] };

beforeEach(async () => {
  web = { [NEW_DOC]: PAGE, [NEW_FEED]: RSS };
  fetched = [];
  answer = { additions: [], removals: [] };
  setResearchFetchHooks({
    request: async (req: RawRequest): Promise<RawResponse> => {
      const url = req.url.toString();
      fetched.push(url);
      const hit = web[url] ?? 404;
      const redirect = typeof hit === "object" ? hit.to : null;
      const body = typeof hit === "string" ? hit : "Error";
      return {
        status: redirect ? 302 : typeof hit === "number" ? hit : 200,
        headers: {
          "content-type": body.startsWith("<?xml") ? "application/rss+xml" : "text/html",
          ...(redirect ? { location: redirect } : {}),
        },
        body: (async function* () {
          yield Buffer.from(body);
        })(),
        destroy() {},
      };
    },
    resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
  });
  t.fake.anthropic.setResponder(() => ({ text: JSON.stringify(answer), searchesUsed: 3 }));
  t.fake.anthropic.requests.length = 0;
  for (const table of [sourceSuggestions, llmCalls, jobs, notifications, watchedPages]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
  await setSetting(t.db, t.siteId, "research_watch_list", LIST);
});
afterEach(() => setResearchFetchHooks(undefined));

async function runJob() {
  const job = await t.ctx.enqueue({ siteId: t.siteId, type: SOURCES_JOB, payload: {} });
  await t.runJobs();
  const [row] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
  if (!row) throw new Error("job vanished");
  return row;
}
async function run(next: Partial<typeof answer>): Promise<SourceRunReport> {
  answer = { additions: [], removals: [], ...next };
  const row = await runJob();
  expect(row.error).toBeNull();
  return (row.result as { report: SourceRunReport }).report;
}
const state = async (): Promise<ResearchState> =>
  (await t.request("editor", "GET", "/api/playbook/research")).json();
const urls = async () =>
  (await getSetting(t.db, t.siteId, "research_watch_list")).map((e) => e.url);
const decide = (
  id: string | undefined,
  accept: boolean,
  who: "admin" | "editor" | "anon" = "admin",
) => t.request(who, "POST", `/api/playbook/sources/${id}/decide`, { accept });
const raised = async () =>
  t.db.select().from(notifications).where(eq(notifications.kind, "source_suggestions_pending"));
const reasons = (r: SourceRunReport) => r.dropped.map((d) => [d.action, d.url, d.reason]);

describe("a run", () => {
  it("makes one search call with the state of the list, and stores what it may suggest", async () => {
    await t.db.insert(watchedPages).values({
      siteId: t.siteId,
      url: DOCS,
      failedRuns: 4,
      lastError: "The page answered with HTTP 404.",
      lastCheckedAt: new Date("2026-05-02T00:00:00Z"),
    });
    const report = await run({
      additions: [add(NEW_DOC), add(NEW_FEED, { type: "feed", authority: "geo" })],
      removals: [{ url: `${DOCS}/`, reason: "It is gone." }],
    });
    expect(report).toEqual({ searches: 3, suggested: 3, dropped: [] });

    const [req, ...more] = t.fake.anthropic.requests;
    expect(more).toHaveLength(0);
    if (req?.op !== "object") throw new Error("no structured call");
    expect(req.req.webSearch).toEqual({ maxSearches: 8 });
    expect(req.req.system).toContain(UNTRUSTED_CONTENT_RULES);
    const prompt = String(req.req.messages[0]?.content);
    expect(prompt).toContain(`Today is ${new Date().toISOString().slice(0, 10)}`);
    expect(prompt).toContain("last read 2026-05-02");
    expect(prompt).toContain("failed 4 runs in a row: The page answered with HTTP 404.");
    expect((await t.db.select().from(llmCalls)).map((c) => c.role)).toEqual(["research"]);

    expect(fetched).toEqual([NEW_DOC, NEW_FEED]);
    const s = await state();
    expect(s.suggestions).toHaveLength(3);
    expect(s.suggestions).toContainEqual(
      expect.objectContaining({ ...entry(NEW_DOC), action: "add", reason: "It adds something." }),
    );
    expect(s.suggestions).toContainEqual(
      expect.objectContaining({ ...entry(DOCS), action: "remove", reason: "It is gone." }),
    );
    expect(s.last_source_run?.report).toEqual(report);
    // The list itself is untouched, and people hear about it once.
    expect(await urls()).toEqual([DOCS, FEED]);
    expect((await raised()).map((n) => n.payload)).toMatchObject([{ count: 3 }]);
  });

  it("suggests nothing and stays quiet when the model finds nothing", async () => {
    expect(await run({})).toEqual({ searches: 3, suggested: 0, dropped: [] });
    expect(await raised()).toHaveLength(0);
  });

  it("drops what cannot be read, with the reason", async () => {
    const thin = "https://a.example.net/thin";
    const empty = "https://a.example.net/empty";
    web[thin] = "<html><body><p>Loading</p></body></html>";
    web[empty] = EMPTY_RSS;
    const report = await run({
      additions: [
        add("https://a.example.net/gone"),
        add(thin),
        add(NEW_DOC, { type: "feed" }),
        add(empty, { type: "feed" }),
        add("ftp://a.example.net/x"),
      ],
      removals: [{ url: "https://a.example.net/unknown", reason: "Old." }],
    });
    expect(report.suggested).toBe(0);
    expect(reasons(report)).toEqual([
      ["add", "https://a.example.net/gone", expect.stringContaining("HTTP 404")],
      ["add", thin, expect.stringContaining("no readable text")],
      ["add", NEW_DOC, expect.stringContaining("RSS or Atom")],
      ["add", empty, expect.stringContaining("no items")],
      ["add", "ftp://a.example.net/x", expect.stringContaining("Not a valid source")],
      ["remove", "https://a.example.net/unknown", "Not on the list."],
    ]);
  });

  it("refuses private addresses", async () => {
    const report = await run({ additions: [add("http://127.0.0.1/admin")] });
    expect(report.suggested).toBe(0);
    expect(report.dropped).toHaveLength(1);
    expect(fetched).toEqual([]);
  });

  it("never suggests a listed source, also not through a redirect or twice", async () => {
    const moved = "https://other.example.net/t";
    web[moved] = { to: DOCS };
    web[DOCS] = PAGE;
    const report = await run({
      additions: [
        add("http://www.docs.example.com/titles/#top"),
        add(moved),
        add(NEW_DOC),
        add(`${NEW_DOC}/`),
      ],
    });
    expect(report.suggested).toBe(1);
    expect(reasons(report).map((r) => r[2])).toEqual([
      "Already on the list.",
      expect.stringContaining("It leads to a source on the list"),
      "A suggestion for this address already waits for a decision.",
    ]);
  });

  it("takes at most five additions and reports the rest", async () => {
    const many = Array.from({ length: 6 }, (_, i) => `https://docs.example.com/n${i}`);
    for (const url of many) web[url] = PAGE;
    const report = await run({ additions: many.map((u) => add(u)) });
    expect(report.suggested).toBe(5);
    expect(reasons(report)).toEqual([["add", many[5], "A run suggests at most 5."]]);
  });

  it("does not repeat a waiting suggestion", async () => {
    await run({ additions: [add(NEW_DOC)] });
    const again = await run({ additions: [add(NEW_DOC)] });
    expect(again.suggested).toBe(0);
    expect(again.dropped).toHaveLength(1);
    expect((await state()).suggestions).toHaveLength(1);
    expect(await raised()).toHaveLength(1);
    const last = t.fake.anthropic.requests.at(-1);
    expect(last?.op === "object" && String(last.req.messages[0]?.content)).toContain(
      `add | ${NEW_DOC}`,
    );
  });

  it("remembers rejections of additions and of removals", async () => {
    const both = {
      additions: [add(NEW_DOC)],
      removals: [{ url: DOCS, reason: "Old." }],
    };
    await run(both);
    for (const s of (await state()).suggestions) {
      expect((await decide(s.id, false)).json()).toEqual({ status: "rejected" });
    }
    expect(await urls()).toEqual([DOCS, FEED]);
    const again = await run(both);
    expect(again.suggested).toBe(0);
    expect(again.dropped.map((d) => d.reason)).toEqual(
      Array(2).fill("A person rejected this before."),
    );
    expect((await state()).suggestions).toEqual([]);
  });

  it("keeps official only for hosts of official pages on the list", async () => {
    const page = "https://help.example.net/ai";
    const onFeedHost = "https://feeds.example.net/anyone";
    const redirecting = "https://docs.example.com/out";
    web[page] = PAGE;
    web[onFeedHost] = RSS;
    web[redirecting] = { to: page };
    await setSetting(t.db, t.siteId, "research_watch_list", [
      ...LIST,
      entry("https://feeds.example.net/official", { type: "feed" }),
    ]);
    await run({
      additions: [add(NEW_DOC), add(page), add(onFeedHost, { type: "feed" }), add(redirecting)],
    });
    const found = new Map((await state()).suggestions.map((s) => [s.url, s]));
    expect(found.get(NEW_DOC)?.authority).toBe("official");
    for (const url of [page, onFeedHost, redirecting]) {
      expect(found.get(url)?.authority, url).toBe("geo");
      expect(found.get(url)?.reason, url).toBe(`It adds something. ${NOT_LISTED_AS_OFFICIAL}`);
    }
  });

  it("fails when the model answered without searching", async () => {
    t.fake.anthropic.setResponder(() => ({
      text: JSON.stringify({ additions: [], removals: [] }),
      searchesUsed: 0,
    }));
    const row = await runJob();
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(1);
    expect(JSON.stringify(row.error)).toContain("without searching the web");
  });

  it("fails without a second paid attempt when the answer cannot be used", async () => {
    t.fake.anthropic.setResponder(() => ({ text: "no" }));
    const row = await runJob();
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(1);
    expect(JSON.stringify(row.error)).toContain("source_search_unusable");
  });
});

describe("decisions", () => {
  it("accepting changes the list, once", async () => {
    await run({ additions: [add(NEW_DOC)], removals: [{ url: DOCS, reason: "Old." }] });
    const { suggestions } = await state();
    const id = (action: string) => suggestions.find((s) => s.action === action)?.id;
    const both = await Promise.all([decide(id("add"), true), decide(id("remove"), true)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await getSetting(t.db, t.siteId, "research_watch_list")).toEqual([
      LIST[1],
      entry(NEW_DOC),
    ]);
    const again = await decide(id("add"), false);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_decided");
    const logged = await t.db
      .select()
      .from(events)
      .where(eq(events.type, "playbook.source_suggestion_accepted"));
    expect(logged.map((e) => e.data)).toContainEqual({ action: "add", url: NEW_DOC });
  });

  it("leaves the list alone when a person already made the change", async () => {
    await run({ additions: [add(NEW_DOC)] });
    const own = [...LIST, entry(NEW_DOC, { title: "My title" })];
    await setSetting(t.db, t.siteId, "research_watch_list", own);
    expect((await decide((await state()).suggestions[0]?.id, true)).statusCode).toBe(200);
    expect(await getSetting(t.db, t.siteId, "research_watch_list")).toEqual(own);
  });

  it("answers 409 when the list is full or would be empty, and the suggestion still waits", async () => {
    await run({ additions: [add(NEW_DOC)], removals: [{ url: DOCS, reason: "Old." }] });
    const { suggestions } = await state();
    const id = (action: string) => suggestions.find((s) => s.action === action)?.id;
    await setSetting(
      t.db,
      t.siteId,
      "research_watch_list",
      Array.from({ length: 60 }, (_, i) => entry(`https://docs.example.com/f${i}`)),
    );
    const full = await decide(id("add"), true);
    expect(full.statusCode).toBe(409);
    expect(full.json()).toMatchObject({
      error: "watch_list_full",
      message: expect.stringContaining("60 sources"),
    });
    await setSetting(t.db, t.siteId, "research_watch_list", [entry(DOCS)]);
    const last = await decide(id("remove"), true);
    expect(last.statusCode).toBe(409);
    expect(last.json().error).toBe("watch_list_last");
    expect((await state()).suggestions).toHaveLength(2);
  });

  it("is for admins, validates its input and stays inside the site", async () => {
    await run({ additions: [add(NEW_DOC)] });
    const id = (await state()).suggestions[0]?.id;
    expect((await decide(id, true, "anon")).statusCode).toBe(401);
    expect((await decide(id, true, "editor")).statusCode).toBe(403);
    expect((await decide("nope", true)).statusCode).toBe(400);
    const extra = await t.request("admin", "POST", `/api/playbook/sources/${id}/decide`, {});
    expect(extra.statusCode).toBe(400);

    const [other] = await t.db.insert(sites).values({ name: "Other" }).returning();
    const [foreign] = await t.db
      .insert(sourceSuggestions)
      .values({
        ...entry(NEW_FEED),
        siteId: other?.id ?? "",
        action: "add",
        urlKey: "lab.example.net/rss",
        reason: "r",
      })
      .returning();
    expect((await decide(foreign?.id, true)).statusCode).toBe(404);
    expect((await state()).suggestions.map((s) => s.url)).toEqual([NEW_DOC]);
    // Another site's waiting suggestion does not block this site's.
    expect((await run({ additions: [add(NEW_FEED, { type: "feed" })] })).suggested).toBe(1);
    expect(await urls()).toEqual([DOCS, FEED]);
  });
});

describe("starting a run", () => {
  it("is scheduled every 30 days, enabled by default", async () => {
    await t.syncSchedules();
    const [s] = await t.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.siteId, t.siteId), eq(schedules.key, "playbook.sources")));
    expect(s).toMatchObject({ jobType: SOURCES_JOB, intervalSeconds: 2_592_000, enabled: true });
  });

  it("the route is admin-only and joins a run that is under way", async () => {
    const start = (who: "admin" | "editor" | "anon") =>
      t.request(who, "POST", "/api/playbook/sources");
    expect((await start("anon")).statusCode).toBe(401);
    expect((await start("editor")).statusCode).toBe(403);
    const res = await start("admin");
    expect(res.statusCode).toBe(202);
    expect((await start("admin")).json().job_id).toBe(res.json().job_id);
  });

  it("without web search the route answers 409 and the job fails; research still starts", async () => {
    const { capabilities } = t.fake.anthropic;
    capabilities.webSearch = false;
    try {
      const res = await t.request("admin", "POST", "/api/playbook/sources");
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        error: "source_search_not_configured",
        role: "research",
        message: expect.stringContaining("web search"),
      });
      const row = await runJob();
      expect(row.status).toBe("failed");
      expect(row.attempts).toBe(1);
      expect(JSON.stringify(row.error)).toContain("source_search_not_configured");
      expect(t.fake.anthropic.requests).toHaveLength(0);
      const research = await t.request("admin", "POST", "/api/playbook/research");
      expect(research.statusCode).toBe(202);
    } finally {
      capabilities.webSearch = true;
    }
  });
});
