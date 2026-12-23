import { eq, sql } from "drizzle-orm";
import { articles, jobs } from "../src/db/schema.js";
import type { RawRequest, RawResponse } from "../src/lib/fetch.js";
import { sanitizeArticleHtml } from "../src/lib/html.js";
import type { FakeReply, FakeRequest } from "../src/llm/providers/fake.js";
import { addVersion } from "../src/modules/articles/service.js";
import { setWriterFetchHooks, WRITE_JOB } from "../src/modules/articles/writer.js";
import type { TestApp } from "./app.js";

/** Test helpers for the articles module: a scripted fake model, a fake web, fixtures. */

export type Kind =
  | "research"
  | "plan"
  | "draft"
  | "seo"
  | "revision"
  | "review"
  | "rewrite"
  | "rewrite_plan"
  | "embed"
  | "image"
  | "other";

export function userText(r: FakeRequest): string {
  if (r.op !== "text" && r.op !== "object") return "";
  const last = r.req.messages[r.req.messages.length - 1];
  if (!last) return "";
  return typeof last.content === "string"
    ? last.content
    : last.content.map((p) => (p.type === "text" ? p.text : "")).join("");
}

export function classify(r: FakeRequest): Kind {
  switch (r.op) {
    case "research":
      return "research";
    case "embed":
      return "embed";
    case "image":
      return "image";
    case "object": {
      const names: Record<string, Kind> = {
        article_draft: "draft",
        seo_requests: "seo",
        article_revision: "revision",
        article_plan: "plan",
        editor_review: "review",
        rewrite_plan: "rewrite_plan",
      };
      return names[r.req.schemaName] ?? "other";
    }
    case "text": {
      const u = userText(r);
      if (u.includes("The section to rewrite")) return "rewrite";
      return "other";
    }
  }
}

type Step = FakeReply | ((r: FakeRequest) => FakeReply);
/** One reply for every call, a list consumed in order (the last one repeats), or a function. */
export type Script = Partial<Record<Kind, Step | Step[]>>;

export type Scripted = {
  calls: Record<Kind, FakeRequest[]>;
  count(kind: Kind): number;
  set(script: Script): void;
};

const json = (v: unknown): FakeReply => ({ text: JSON.stringify(v) });

/** Installs a responder on both fake providers that answers by kind of call. */
export function scripted(t: TestApp, initial: Script = {}): Scripted {
  let script: Script = { ...defaultScript(), ...initial };
  const calls = {} as Record<Kind, FakeRequest[]>;
  const reset = () => {
    for (const k of [
      "research",
      "plan",
      "draft",
      "seo",
      "revision",
      "review",
      "rewrite",
      "rewrite_plan",
      "embed",
      "image",
      "other",
    ] as Kind[]) {
      calls[k] = [];
    }
  };
  reset();
  const responder = (r: FakeRequest): FakeReply => {
    const kind = classify(r);
    const i = calls[kind].length;
    calls[kind].push(r);
    const entry = script[kind];
    if (entry === undefined) throw new Error(`unexpected ${kind} call`);
    const step = Array.isArray(entry) ? (entry[Math.min(i, entry.length - 1)] as Step) : entry;
    return typeof step === "function" ? step(r) : step;
  };
  for (const f of [t.fake.anthropic, t.fake.openai]) {
    f.setResponder(responder);
    f.requests.length = 0;
  }
  return {
    calls,
    count: (k) => calls[k].length,
    set(s) {
      script = { ...defaultScript(), ...s };
      reset();
    },
  };
}

// ---- fixtures ----

export const KEYWORD = "compost bins";
export const GOOD = "https://standards.example.org/composting/guide";
export const GOOD2 = "https://agency.example.gov/home-compost";
export const DEAD = "https://dead.example.com/missing";
export const INVENTED = "https://invented.example.net/study";
export const SITE = "https://garden.example.com";

const sentence =
  "A compost bin turns kitchen scraps and garden waste into rich soil when it gets air, moisture and a balance of green and brown material.";

export function words(n: number): string {
  const base = sentence.split(" ");
  const out: string[] = [];
  for (let i = 0; i < n; i += 1) out.push(base[i % base.length] as string);
  return out.join(" ");
}

export function draftHtml(opts: { links?: string[]; perSection?: number } = {}): string {
  const per = opts.perSection ?? 120;
  const links = (opts.links ?? [GOOD]).map((u) => ` See <a href="${u}">this guide</a>.`).join("");
  return [
    `<p>Choosing compost bins is easier than it looks. ${words(60)}${links}</p>`,
    `<h2>Which compost bins suit a small garden</h2><p>${words(per)}</p>`,
    `<h2>How to start composting</h2><p>${words(per)}</p>`,
    `<h2>Common mistakes</h2><p>${words(per)}</p>`,
  ].join("\n");
}

export const META = {
  slug: "compost-bins-guide",
  excerpt: "How to pick a compost bin and start composting.",
  meta_title: "Compost bins: a practical guide for home gardens",
  meta_description:
    "Compost bins explained: which type suits a small garden, how to start composting at home, and the common mistakes that keep a heap from working well.",
};

/** What the writer returns: the article, its metadata and an optional note to the editor. */
export function writerObject(over: Record<string, unknown> = {}) {
  return {
    ...META,
    html: draftHtml(),
    sources_list: null,
    note: "",
    ...over,
  };
}

/** One edit of the AI editor. By default it changes a sentence that `draftHtml` has once. */
export function edit(over: Record<string, unknown> = {}) {
  return {
    section_key: "intro",
    find: "Choosing compost bins is easier than it looks.",
    replace: "Buy the closed bin.",
    reason_kind: "voice",
    rule_key: null,
    reason: "The opening says nothing.",
    ...over,
  };
}

/** One risky claim as the AI editor reports it. */
export function claim(over: Record<string, unknown> = {}) {
  return {
    claim: "A claim",
    section_key: null,
    kind: "figure",
    status: "supported",
    source_url: GOOD,
    checked_against: "writer_source",
    note: "",
    ...over,
  };
}

/** What the AI editor returns. Changes nothing by default. */
export function editorObject(over: Record<string, unknown> = {}) {
  return {
    summary: "Clear and accurate; ready for a person to review.",
    edits: [],
    meta_edits: [],
    claims: [],
    notes_for_person: [],
    rules_missed: [],
    rules_not_applicable: [],
    needs_person: null,
    ...over,
  };
}

/** What the SEO specialist returns. Asks for nothing by default. */
export function specialistObject(over: Record<string, unknown> = {}) {
  return {
    assessment: "A searcher gets the answer here.",
    requests: [],
    for_person: [],
    rules_missed: [],
    rules_not_applicable: [],
    ...over,
  };
}

/** One request of the SEO specialist. */
export function seoRequest(over: Record<string, unknown> = {}) {
  return {
    where: "intro",
    problem: "The answer comes late.",
    change: "Name the bin in the opening.",
    rule_keys: [],
    impact: "high",
    ...over,
  };
}

/** The writer's answer to the requests: one edit for the first one by default. */
export function revisionObject(over: Record<string, unknown> = {}) {
  return {
    edits: [
      {
        section_key: "intro",
        find: "Choosing compost bins is easier than it looks.",
        replace: "For a small garden, take a closed compost bin.",
        request: 1,
      },
    ],
    meta_edits: [],
    answers: [{ request: 1, status: "done", note: "Opened with the answer." }],
    ...over,
  };
}

export function defaultScript(): Script {
  return {
    research: {
      research: {
        text: `Sources: ${GOOD2} (2026) and ${DEAD}.`,
        citations: [{ url: GOOD, title: "Composting guide" }],
      },
    },
    draft: json(writerObject()),
    seo: json(specialistObject()),
    revision: json(revisionObject()),
    review: json(editorObject()),
    embed: (r) => ({ vectors: r.op === "embed" ? r.texts.map((x) => [x.length, 1]) : [] }),
    image: { error: new Error("image service down") },
  };
}

export const jsonReply = json;

// ---- a fake web for cited pages ----

export function pageHtml(title: string, body: string): string {
  return `<html><head><title>${title}</title></head><body><nav>Home | About</nav><main><h1>${title}</h1><p>${body}</p></main><footer>Copyright</footer></body></html>`;
}

export const PAGES: Record<string, string> = {
  [GOOD]: pageHtml(
    "Home composting guide",
    `Compost bins come in three types: open bins, closed bins and tumblers. ${words(80)}`,
  ),
  [GOOD2]: pageHtml(
    "Compost at home",
    `The agency recommends compost bins for households. ${words(80)}`,
  ),
};

/** Pages by URL; anything else answers 404. `statuses` and `types` override single URLs. */
export function installWeb(
  pages: Record<string, string> = PAGES,
  opts: { statuses?: Record<string, number>; types?: Record<string, string> } = {},
): { urls: string[] } {
  const urls: string[] = [];
  const request = async (req: RawRequest): Promise<RawResponse> => {
    const url = req.url.toString();
    urls.push(url);
    const body = pages[url];
    return {
      status: opts.statuses?.[url] ?? (body ? 200 : 404),
      headers: { "content-type": opts.types?.[url] ?? "text/html; charset=utf-8" },
      body: (async function* () {
        yield Buffer.from(body ?? "<html><body>Not found</body></html>");
      })(),
      destroy() {},
    };
  };
  setWriterFetchHooks({
    request,
    resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
  });
  return { urls };
}

// ---- database fixtures ----

export async function insertArticle(
  t: TestApp,
  over: Partial<typeof articles.$inferInsert> = {},
): Promise<typeof articles.$inferSelect> {
  const [row] = await t.db
    .insert(articles)
    .values({
      siteId: t.siteId,
      title: "Compost bins for small gardens",
      targetKeyword: KEYWORD,
      language: "en",
      status: "queued",
      ...over,
    })
    .returning();
  if (!row) throw new Error("no article");
  return row;
}

/** Like the ideas module: inserts a queued article and enqueues the write job. */
export async function queueWrite(
  t: TestApp,
  over: Partial<typeof articles.$inferInsert> = {},
  jobOpts: { maxAttempts?: number } = {},
) {
  const article = await insertArticle(t, over);
  const job = await t.ctx.enqueue({
    siteId: t.siteId,
    type: WRITE_JOB,
    payload: { articleId: article.id },
    subjectType: "article",
    subjectId: article.id,
    ...jobOpts,
  });
  return { article, job };
}

export async function articleRow(t: TestApp, id: string) {
  const [row] = await t.db.select().from(articles).where(eq(articles.id, id));
  if (!row) throw new Error("article vanished");
  return row;
}

export async function jobRow(t: TestApp, id: string) {
  const [row] = await t.db.select().from(jobs).where(eq(jobs.id, id));
  if (!row) throw new Error("job vanished");
  return row;
}

/** Makes requeued jobs due now, so a test can run the next attempt without waiting. */
export async function makeDue(t: TestApp) {
  await t.db.execute(sql`update jobs set run_after = now() where status = 'queued'`);
}

/** An article in review with one AI draft version. */
export async function reviewArticle(
  t: TestApp,
  html: string = draftHtml(),
  over: Partial<typeof articles.$inferInsert> = {},
) {
  const article = await insertArticle(t, { status: "review", ...over });
  const v = await addVersion(t.db, {
    siteId: article.siteId,
    articleId: article.id,
    html: sanitizeArticleHtml(html),
    source: "ai_draft",
  });
  return { article: await articleRow(t, article.id), version: v };
}
