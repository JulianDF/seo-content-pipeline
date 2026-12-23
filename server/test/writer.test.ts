import {
  DEFAULT_WRITER_SETTINGS,
  type EditorialReport,
  type WriterSettings,
  writerSettingsSchema,
} from "@scp/shared/articles";
import type { Rule } from "@scp/shared/playbook";
import { and, eq, inArray, ne } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  articles,
  articleVersions,
  events,
  jobs,
  llmCalls,
  notifications,
  playbookRules,
  settings,
  wpPosts,
} from "../src/db/schema.js";
import type { FakeRequest } from "../src/llm/providers/fake.js";
import { applyEdits } from "../src/modules/articles/edits.js";
import { readReport } from "../src/modules/articles/service.js";
import {
  NO_SEO_RULES_WARNING,
  routeRules,
  TRUNCATED_MESSAGE,
} from "../src/modules/articles/writer.js";
import { getActiveRules } from "../src/modules/playbook/store.js";
import { getSetting, setSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  articleRow,
  claim,
  DEAD,
  draftHtml,
  edit,
  editorObject,
  GOOD,
  GOOD2,
  installWeb,
  jobRow,
  jsonReply,
  makeDue,
  PAGES,
  pageHtml,
  queueWrite,
  revisionObject,
  type Scripted,
  scripted,
  seoRequest,
  specialistObject,
  userText,
  writerObject,
} from "./articles-helpers.js";

const report = (a: { editorialReport: unknown }) => a.editorialReport as EditorialReport;
const draftReply = (html: string, over: Record<string, unknown> = {}) =>
  jsonReply(writerObject({ html, ...over }));
const stepsOf = async (id: string) => (await jobRow(t, id)).steps.map((x) => x.name);

let t: TestApp;
let s: Scripted;

beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
  // The seed playbook changes, so the tests bring rules of their own.
  await getActiveRules(t.db, t.siteId);
  await t.db.insert(playbookRules).values(
    (["must", "should", "nice"] as const).map((tier) => ({
      siteId: t.siteId,
      key: `test-${tier}`,
      title: `Test ${tier}`,
      body: "Do it.",
      why: "A reason nobody needs.",
      category: "sourcing" as const,
      origin: "manual" as const,
      tier,
    })),
  );
  await t.db.insert(playbookRules).values({
    siteId: t.siteId,
    key: "test-seo",
    title: "Test SEO",
    body: "Do that.",
    why: "",
    category: "structure",
    origin: "manual",
    tier: "nice",
  });
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  s = scripted(t);
  installWeb();
  await t.db.delete(settings).where(eq(settings.key, "usage_limit"));
  await t.db.delete(settings).where(eq(settings.key, "writer_settings"));
});

async function versions(articleId: string) {
  return t.db
    .select()
    .from(articleVersions)
    .where(eq(articleVersions.articleId, articleId))
    .orderBy(articleVersions.number);
}

const setWriter = (over: Partial<WriterSettings>) =>
  setSetting(t.db, t.siteId, "writer_settings", {
    ...writerSettingsSchema.parse({ auto_generate_images: false }),
    ...over,
  });
const reviewReply = (over: Record<string, unknown>) => jsonReply(editorObject(over));
const reqOf = (r: FakeRequest | undefined) => {
  if (r?.op !== "object") throw new Error("no such call");
  return r.req;
};
const editorPrompt = () => userText(s.calls.review[0] as never);

describe("article.write", () => {
  it("writes once, has the editor read it once and marks it ready", async () => {
    s.set({
      draft: jsonReply(writerObject({ note: "The timing in the second section is approximate." })),
      review: reviewReply({
        rules_missed: [{ rule_key: "test-should", reason: "Background comes first." }],
        rules_not_applicable: ["test-nice"],
      }),
    });
    const { article, job } = await queueWrite(t, { attributes: { experiment: "x1" } });
    await t.runJobs();

    expect((await jobRow(t, job.id)).status).toBe("succeeded");
    expect(await stepsOf(job.id)).toEqual(["Write", "SEO", "Images", "Edit", "Ready"]);
    const a = await articleRow(t, article.id);
    expect(a.status).toBe("review");
    expect(a.title).toBe("Compost bins for small gardens");
    expect(a.slug).toBe("compost-bins-guide");
    expect(a.plan).toBeNull();
    const r = report(a);
    expect(r.verdict).toBe("approve");
    expect(r.edits).toEqual([]);
    expect(r.score).toBeNull();
    expect(r.writer_note).toBe("The timing in the second section is approximate.");
    expect(r.final_version_id).toBe(a.currentVersionId);
    // The editor names the rules missed and not applicable; code counts the rest as met.
    const results = Object.fromEntries(r.rule_assessment.map((x) => [x.rule_key, x]));
    expect(results["test-must"]).toMatchObject({ tier: "must", result: "met", reason: "" });
    expect(results["test-should"]).toMatchObject({
      result: "missed",
      reason: "Background comes first.",
    });
    expect(results["test-nice"]).toMatchObject({ result: "not_applicable" });
    expect(a.attributes).toMatchObject({
      experiment: "x1",
      revised: false,
      editor_verdict: "approve",
      playbook_version: 1,
    });
    expect((await versions(article.id)).map((v) => v.source)).toEqual(["ai_draft"]);

    // Three model calls: the specialist asked for nothing, so the writer is not asked again.
    expect(s.count("draft")).toBe(1);
    expect(s.count("seo")).toBe(1);
    expect(s.count("revision")).toBe(0);
    expect(s.count("review")).toBe(1);
    const calls = await t.db.select().from(llmCalls).where(eq(llmCalls.jobId, job.id));
    expect(calls.map((c) => [c.step, c.role]).sort()).toEqual([
      ["Edit", "editor"],
      ["SEO", "editor"],
      ["Write", "writing"],
    ]);

    const draft = reqOf(s.calls.draft[0]);
    expect(draft.cacheableSystem).toBe(true);
    expect(draft.system).toContain("UNTRUSTED_CONTENT");
    expect(draft.system).toContain("English (en)");
    // The writer gets no playbook rules.
    const user = userText(s.calls.draft[0] as never);
    expect(user).not.toContain("[test-");
    expect(user).not.toContain("Do it.");

    // The editor gets the rules about trust and sourcing, the writer's note, the measurements and the cited page.
    const editor = editorPrompt();
    expect(editor).toContain("- [test-nice] (nice) Test nice. Do it.");
    expect(editor).not.toContain("A reason nobody needs.");
    expect(editor).not.toContain("[test-seo]");
    expect(editor).not.toContain("## What was changed for search");
    expect(editor).toContain("The timing in the second section is approximate.");
    expect(editor).toContain("## Measurements");
    expect(editor).toContain("Compost bins come in three types");
    expect(r.link_checks[GOOD]?.ok).toBe(true);

    const [n] = await t.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.subjectId, article.id), eq(notifications.kind, "draft_ready")));
    expect(n).toBeDefined();
    const ev = await t.db.select().from(events).where(eq(events.subjectId, article.id));
    expect(ev.map((e) => e.type)).toContain("article.drafted");
    expect(ev.map((e) => e.type)).not.toContain("article.revised");
  });

  it("applies the editor's edits as a new version and lists them in the report", async () => {
    s.set({
      review: reviewReply({
        edits: [
          edit({ rule_key: "TEST-MUST", reason_kind: "rule" }),
          edit({
            section_key: "common-mistakes",
            find: "",
            replace: "<h2>Common mistakes</h2><p>Too wet.</p><script>x()</script>",
          }),
        ],
        meta_edits: [
          { field: "meta_title", value: "Compost bins that work", reason: "Shorter." },
          { field: "title", value: "Not a field", reason: "" },
        ],
      }),
    });
    const { article } = await queueWrite(t);
    await t.runJobs();
    const vs = await versions(article.id);
    expect(vs.map((v) => v.source)).toEqual(["ai_draft", "ai_revision"]);
    const html = vs[1]?.html ?? "";
    expect(html).toContain("Buy the closed bin.");
    expect(html).not.toContain("easier than it looks");
    expect(html).toContain("<p>Too wet.</p>");
    expect(html).not.toContain("script");
    const a = await articleRow(t, article.id);
    expect(a.metaTitle).toBe("Compost bins that work");
    expect(a.currentVersionId).toBe(vs[1]?.id);
    const r = report(a);
    expect(r.verdict).toBe("revised");
    expect(r.final_version_id).toBe(vs[1]?.id);
    expect(r.edits.map((e) => [e.section_key, e.field, e.reason_kind, e.rule_key])).toEqual([
      ["intro", null, "rule", "test-must"],
      ["common-mistakes", null, "voice", null],
      [null, "meta_title", "rule", null],
    ]);
    expect(r.edits[0]).toMatchObject({
      before: "Choosing compost bins is easier than it looks.",
      after: "Buy the closed bin.",
      reason: "The opening says nothing.",
    });
    expect(a.attributes).toMatchObject({ revised: true, editor_verdict: "revised" });
    const ev = await t.db.select().from(events).where(eq(events.subjectId, article.id));
    expect(ev.map((e) => e.type)).toContain("article.revised");
  });

  it("turns edits it cannot apply into notes, and counts their rules as missed", async () => {
    s.set({
      review: reviewReply({
        edits: [
          edit({ find: "compost", replace: "x" }),
          edit({ find: "Text the draft does not have.", rule_key: "test-must" }),
          edit({ section_key: "nowhere" }),
        ],
      }),
    });
    const { article } = await queueWrite(t);
    await t.runJobs();
    expect((await versions(article.id)).map((v) => v.source)).toEqual(["ai_draft"]);
    const r = report(await articleRow(t, article.id));
    expect(r.verdict).toBe("approve");
    expect(r.edits).toEqual([]);
    expect(r.notes_for_person).toHaveLength(3);
    expect(r.notes_for_person[1]).toMatchObject({
      section_key: "intro",
      quote: "Text the draft does not have.",
      rule_key: "test-must",
    });
    expect(r.notes_for_person[1]?.note).toContain("Suggested text: Buy the closed bin.");
    expect(r.notes_for_person[2]?.section_key).toBeNull();
    expect(r.rule_assessment.find((x) => x.rule_key === "test-must")?.result).toBe("missed");
  });

  it("reports the risky claims, and says so when an edit took one out", async () => {
    const gone = "Most bins compost in two weeks.";
    s.set({
      draft: draftReply(`${draftHtml()}<p>${gone}</p>`),
      review: reviewReply({
        edits: [edit({ section_key: "common-mistakes", find: `<p>${gone}</p>`, replace: "" })],
        claims: [
          claim({ claim: gone, status: "contradicted", section_key: "common-mistakes" }),
          claim({
            claim: "We tried four bins.",
            kind: "first_hand",
            source_url: null,
            checked_against: "person_notes",
          }),
          claim({
            claim: "We won a prize.",
            kind: "first hand",
            source_url: null,
            checked_against: "none",
          }),
        ],
      }),
    });
    const { article } = await queueWrite(t, {
      attributes: { writer_notes: "We tried four bins." },
    });
    await t.runJobs();
    expect(userText(s.calls.draft[0] as never)).toContain("in these notes are real");
    const claims = report(await articleRow(t, article.id)).fact_check?.claims ?? [];
    expect(claims.map((c) => [c.id, c.kind, c.status, c.in_final])).toEqual([
      ["f1", "figure", "contradicted", false],
      ["f2", "first_hand", "supported", undefined],
      ["f3", "first_hand", "not_found", undefined],
    ]);
  });

  it("leaves the article to the person when edits cannot repair it", async () => {
    s.set({ review: reviewReply({ needs_person: "It never compares the bins it promises to." }) });
    const { article } = await queueWrite(t);
    await t.runJobs();
    const r = report(await articleRow(t, article.id));
    expect(r.verdict).toBe("needs_person");
    expect(r.blocking).toMatchObject([
      { problem: "It never compares the bins it promises to.", status: "open" },
    ]);
    const list = await t.request("editor", "GET", "/api/articles");
    const row = (list.json().articles as { id: string; open_comments: number }[]).find(
      (x) => x.id === article.id,
    );
    expect(row?.open_comments).toBe(1);
  });

  it("removes links to pages that do not exist, and keeps ones that only refuse", async () => {
    const refused = "https://shop.example.com/bins";
    const added = "https://new.example.com/gone";
    installWeb(PAGES, { statuses: { [refused]: 403 } });
    s.set({
      draft: draftReply(draftHtml({ links: [DEAD, refused] }), {
        sources_list: {
          heading: "Sources",
          items: [
            { title: "Dead page", url: DEAD },
            { title: "Shop", url: refused },
          ],
        },
      }),
      review: reviewReply({
        edits: [edit({ replace: `Buy the <a href="${added}">closed bin</a>.` })],
      }),
    });
    const { article } = await queueWrite(t);
    await t.runJobs();
    const html = (await versions(article.id)).at(-1)?.html ?? "";
    expect(html).not.toContain(DEAD);
    expect(html).not.toContain(added);
    expect(html).toContain("See this guide.");
    expect(html).toContain("Buy the closed bin.");
    expect(html).not.toContain("Dead page");
    expect(html.split(refused)).toHaveLength(3);
    const r = report(await articleRow(t, article.id));
    expect(Object.fromEntries(r.broken_links.map((b) => [b.url, b.removed]))).toEqual({
      [added]: true,
      [DEAD]: true,
      [refused]: false,
    });
    expect(editorPrompt()).toContain(`- ${DEAD} (HTTP 404): the app removes this link`);
    expect(editorPrompt()).toContain(`- ${refused} (HTTP 403): it stays`);
  });

  it("removes a dead link even when the editor changes nothing", async () => {
    s.set({ draft: draftReply(draftHtml({ links: [DEAD] })) });
    const { article } = await queueWrite(t);
    await t.runJobs();
    const vs = await versions(article.id);
    expect(vs.map((v) => v.source)).toEqual(["ai_draft", "ai_revision"]);
    expect(vs[1]?.html).not.toContain(DEAD);
    expect(report(await articleRow(t, article.id)).verdict).toBe("approve");
  });

  it("gives the editor the matching passages of a long page, and says when a page has no text", async () => {
    const filler = Array.from(
      { length: 40 },
      (_, i) => `<p>Unrelated ${i}. ${"lorem ".repeat(40)}</p>`,
    );
    filler.splice(
      30,
      0,
      "<p>Choosing compost bins is easier with a tumbler for a small space.</p>",
    );
    installWeb(
      { [GOOD]: pageHtml("Long", filler.join("")), [GOOD2]: "%PDF-1.7" },
      { types: { [GOOD2]: "application/pdf" } },
    );
    s.set({ draft: draftReply(draftHtml({ links: [GOOD, GOOD2] })) });
    await queueWrite(t);
    await t.runJobs();
    const page = editorPrompt().split("## Pages the article cites")[1]?.split("## The writer")[0];
    expect(page).toContain("easier with a tumbler");
    expect(page).toContain("Its text is not available");
    expect(page?.length).toBeLessThan(4500);
  });

  it("gives the editor what is left of the article's search cap, three at most", async () => {
    await setWriter({
      search_cap_per_article: 5,
      searches_per_article: 4,
      seo_searches_per_article: 1,
    });
    s.set({
      draft: { ...draftReply(draftHtml()), searchesUsed: 3 },
      seo: { ...jsonReply(specialistObject()), searchesUsed: 1 },
    });
    const { article } = await queueWrite(t);
    await t.runJobs();
    expect(reqOf(s.calls.draft[0]).webSearch?.maxSearches).toBe(4);
    expect(reqOf(s.calls.seo[0]).webSearch?.maxSearches).toBe(1);
    // The specialist used its search, so one of the cap of five is left.
    expect(reqOf(s.calls.review[0]).webSearch?.maxSearches).toBe(1);
    expect(report(await articleRow(t, article.id)).searches).toMatchObject({
      writer: 3,
      seo: 1,
      calls: [
        { step: "Write", granted: 4, used: 3 },
        { step: "SEO", granted: 1, used: 1 },
        { step: "Edit", granted: 1, used: 0 },
      ],
    });

    await setWriter({ search_cap_per_article: 0 });
    s.set({});
    await queueWrite(t);
    await t.runJobs();
    expect(reqOf(s.calls.draft[0]).webSearch).toBeUndefined();
    expect(reqOf(s.calls.seo[0]).webSearch).toBeUndefined();
    expect(reqOf(s.calls.review[0]).webSearch).toBeUndefined();
    expect(editorPrompt()).toContain("Web search is not available");
  });

  it("with editor_edits off, changes nothing and reports the edits as notes", async () => {
    await setWriter({ editor_edits: false });
    s.set({
      draft: draftReply(draftHtml({ links: [DEAD] })),
      review: reviewReply({
        edits: [edit()],
        meta_edits: [{ field: "meta_title", value: "Other", reason: "Shorter." }],
      }),
    });
    const { article } = await queueWrite(t);
    await t.runJobs();
    const vs = await versions(article.id);
    expect(vs.map((v) => v.source)).toEqual(["ai_draft"]);
    expect(vs[0]?.html).toContain(DEAD);
    const a = await articleRow(t, article.id);
    expect(a.metaTitle).toBe(writerObject().meta_title);
    const r = report(a);
    expect(r.verdict).toBe("approve");
    expect(r.edits).toEqual([]);
    expect(r.broken_links).toMatchObject([{ url: DEAD, removed: false }]);
    expect(r.notes_for_person.map((n) => n.note)).toEqual([
      "The opening says nothing. Suggested text: Buy the closed bin.",
      "Shorter. Suggested text: Other",
    ]);
  });

  it("does not fail the article when the editor fails", async () => {
    s.set({
      draft: draftReply(draftHtml({ links: [DEAD] })),
      review: { error: new Error("editor overloaded") },
    });
    const { article, job } = await queueWrite(t, {}, { maxAttempts: 1 });
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("succeeded");
    const a = await articleRow(t, article.id);
    expect(a.status).toBe("review");
    const r = report(a);
    expect(r.verdict).toBe("not_reviewed");
    expect(r.fact_check).toBeNull();
    // What the SEO specialist read still counts.
    expect(r.rule_assessment.map((x) => x.rule_key)).toContain("test-seo");
    expect(r.rule_assessment.map((x) => x.rule_key)).not.toContain("test-must");
    expect(r.warnings.join(" ")).toContain("The AI editor could not read the draft");
    expect(r.warnings.join(" ")).toContain("editor overloaded");
    // The link check does not depend on the editor.
    expect(r.broken_links).toMatchObject([{ url: DEAD, removed: true }]);
  });

  it("retries a failed edit without writing the article again", async () => {
    s.set({ review: [{ error: new Error("overloaded") }, reviewReply({ edits: [edit()] })] });
    const { article, job } = await queueWrite(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("queued");
    await makeDue(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("succeeded");
    expect(s.count("draft")).toBe(1);
    expect(s.count("review")).toBe(2);
    expect(report(await articleRow(t, article.id)).verdict).toBe("revised");
  });

  it("reuses a saved edit when the job stopped before the step was recorded", async () => {
    s.set({ review: reviewReply({ edits: [edit()] }) });
    const { article, job } = await queueWrite(t);
    await t.runJobs();
    const steps = (await jobRow(t, job.id)).steps.filter(
      (x) => !["Edit", "Ready"].includes(x.name),
    );
    await t.db
      .update(jobs)
      .set({ status: "queued", steps, attempts: 0, finishedAt: null })
      .where(eq(jobs.id, job.id));
    await t.db.update(articles).set({ status: "working" }).where(eq(articles.id, article.id));
    await makeDue(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("succeeded");
    expect(s.count("review")).toBe(1);
    expect(await versions(article.id)).toHaveLength(2);
    expect(report(await articleRow(t, article.id)).edits).toHaveLength(1);
  });

  it("refreshes an existing post: imports it as version 1 and keeps its slug", async () => {
    const [post] = await t.db
      .insert(wpPosts)
      .values({
        siteId: t.siteId,
        wpId: 77,
        url: "https://garden.example.com/old-compost-post",
        slug: "old-compost-post",
        title: "Old compost post",
        contentText: "Compost bins were popular in 2019.\n\nThis paragraph is out of date.",
        status: "publish",
      })
      .returning();
    const { article } = await queueWrite(t, { kind: "refresh", refreshPostId: post?.id });
    await t.runJobs();
    const vs = await versions(article.id);
    expect(vs.map((v) => v.source)).toEqual(["import", "ai_draft"]);
    expect(vs[0]?.html).toContain("<p>This paragraph is out of date.</p>");
    expect(userText(s.calls.draft[0] as never)).toContain("out of date");
    expect((await articleRow(t, article.id)).slug).toBe("old-compost-post");
  });

  it("does not change the slug of a refresh in the SEO step, and says so", async () => {
    const [post] = await t.db
      .insert(wpPosts)
      .values({
        siteId: t.siteId,
        wpId: 78,
        url: "https://garden.example.com/old-bins",
        slug: "old-bins",
        title: "Old bins",
        contentText: "Compost bins were popular.",
        status: "publish",
      })
      .returning();
    s.set({
      seo: jsonReply(specialistObject({ requests: [seoRequest({ where: "slug" })] })),
      revision: jsonReply(
        revisionObject({
          edits: [],
          meta_edits: [{ field: "slug", value: "new-bins", request: 1 }],
        }),
      ),
    });
    const { article } = await queueWrite(t, { kind: "refresh", refreshPostId: post?.id });
    await t.runJobs();
    const a = await articleRow(t, article.id);
    expect(a.slug).toBe("old-bins");
    expect(report(a).seo?.requests[0]).toMatchObject({
      applied: 0,
      not_applied: ["slug: new-bins"],
    });
    expect(userText(s.calls.seo[0] as never)).toContain("its slug stays as it is");
  });

  it("retries a cut-off draft once with a higher cap", async () => {
    s.set({ draft: [{ text: '{"html": "cut', stopReason: "length" }, draftReply(draftHtml())] });
    const { article } = await queueWrite(t);
    await t.runJobs();
    expect((await articleRow(t, article.id)).status).toBe("review");
    const caps = s.calls.draft.map((r) => (r.op === "object" ? r.req.maxOutputTokens : 0));
    expect(caps).toHaveLength(2);
    expect(caps[1]).toBeGreaterThan(caps[0] ?? 0);
  });

  it("fails for good when the draft is cut off twice, and stores nothing", async () => {
    s.set({ draft: { text: '{"html": "cut', stopReason: "length" } });
    const { article, job } = await queueWrite(t);
    await t.runJobs();
    const j = await jobRow(t, job.id);
    expect(j.status).toBe("failed");
    const a = await articleRow(t, article.id);
    expect(a.status).toBe("failed");
    expect(report(a).error).toBe(TRUNCATED_MESSAGE);
    expect(await versions(article.id)).toHaveLength(0);
  });

  it("retries a failed draft and then finishes", async () => {
    s.set({ draft: [{ error: new Error("overloaded") }, draftReply(draftHtml())] });
    const { article, job } = await queueWrite(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("queued");
    expect((await articleRow(t, article.id)).status).toBe("working");
    await makeDue(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("succeeded");
    expect((await articleRow(t, article.id)).status).toBe("review");
    expect(s.count("draft")).toBe(2);
  });

  it("never stores a stub draft", async () => {
    s.set({ draft: draftReply("<p>Compost bins are good.</p>") });
    const { article } = await queueWrite(t, {}, { maxAttempts: 1 });
    await t.runJobs();
    const a = await articleRow(t, article.id);
    expect(a.status).toBe("failed");
    expect(report(a).error).toContain("only 4 words");
    expect(await versions(article.id)).toHaveLength(0);
  });

  it("refuses to start when the monthly spending limit is reached", async () => {
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: 1 });
    await t.db.insert(llmCalls).values({
      siteId: t.siteId,
      role: "writing",
      provider: "anthropic",
      model: "m",
      costUsd: "2.5",
      status: "ok",
    });
    const { article, job } = await queueWrite(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("failed");
    const a = await articleRow(t, article.id);
    expect(report(a).error).toContain("monthly spending limit of $1.00");
    expect(report(a).error).toContain("was not finished");
    await t.db.delete(llmCalls).where(eq(llmCalls.siteId, t.siteId));
  });

  it("the retry route resumes the failed job and keeps finished steps", async () => {
    s.set({ draft: { error: new Error("overloaded") } });
    const { article, job } = await queueWrite(t, {}, { maxAttempts: 1 });
    await t.runJobs();
    expect((await articleRow(t, article.id)).status).toBe("failed");
    s.set({ draft: draftReply(draftHtml()) });
    const res = await t.request("editor", "POST", `/api/articles/${article.id}/retry`);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ job_id: job.id, resumed: true });
    await t.runJobs();
    expect((await articleRow(t, article.id)).status).toBe("review");
    const [j] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(j?.status).toBe("succeeded");
  });
});

describe("the SEO step", () => {
  const ask = (requests: unknown[], over: Record<string, unknown> = {}) =>
    jsonReply(specialistObject({ requests, ...over }));

  it("has the writer make the requested changes once, as a version of their own", async () => {
    s.set({
      seo: ask(
        [
          seoRequest({ rule_keys: ["TEST-SEO"] }),
          seoRequest({ where: "meta_title", rule_keys: ["no-such-rule"], impact: "low" }),
        ],
        { for_person: ["A photo of your own bin."] },
      ),
      revision: jsonReply(
        revisionObject({
          meta_edits: [{ field: "meta_title", value: "The bin to take", request: 2 }],
          answers: [
            { request: 1, status: "done", note: "Opened with the answer." },
            { request: 2, status: "Adapted", note: "Shorter." },
          ],
        }),
      ),
      review: reviewReply({
        edits: [edit({ find: "For a small garden, take", replace: "In a small garden, use" })],
      }),
    });
    const { article, job } = await queueWrite(t, { attributes: { writer_notes: "I own two." } });
    await t.runJobs();
    const vs = await versions(article.id);
    expect(vs.map((v) => v.source)).toEqual(["ai_draft", "ai_seo", "ai_revision"]);
    expect(vs[1]?.html).toContain("For a small garden, take a closed compost bin.");
    expect(vs[1]?.note).toBe("SEO changes: 2");
    const a = await articleRow(t, article.id);
    expect(a.metaTitle).toBe("The bin to take");
    const r = report(a);
    expect(r.seo).toMatchObject({
      assessment: "A searcher gets the answer here.",
      for_person: ["A photo of your own bin."],
      answered: true,
      requests: [
        { rule_keys: ["test-seo"], impact: "high", answer: "done", applied: 1, not_applied: [] },
        { rule_keys: [], impact: "medium", answer: "adapted", note: "Shorter.", applied: 1 },
      ],
    });
    // Both groups of rules are assessed, and the rule behind a made change counts as met.
    const results = Object.fromEntries(r.rule_assessment.map((x) => [x.rule_key, x.result]));
    expect(results).toMatchObject({ "test-seo": "met", "test-must": "met" });
    expect(new Set(r.rule_assessment.map((x) => x.rule_key)).size).toBe(r.rule_assessment.length);
    expect(r.edits).toHaveLength(1);

    const calls = await t.db.select().from(llmCalls).where(eq(llmCalls.jobId, job.id));
    expect(calls.filter((c) => c.step === "SEO").map((c) => c.role)).toEqual(["editor", "writing"]);

    // The specialist gets its rules, not the editor's, and the site's guidance.
    const specialist = userText(s.calls.seo[0] as never);
    expect(specialist).toContain("[test-seo] (nice)");
    expect(specialist).not.toContain("[test-must]");
    expect(reqOf(s.calls.seo[0]).system).toContain("## Editorial guidelines");
    expect(reqOf(s.calls.seo[0]).webSearch?.maxSearches).toBe(2);
    // The writer gets what it had, its article and the requests, and no rules.
    const revision = userText(s.calls.revision[0] as never);
    expect(revision).toContain("I own two.");
    expect(revision).toContain("Name the bin in the opening.");
    expect(revision).toContain('<section key="intro">');
    expect(revision).not.toContain("[test-");
    // The editor gets the changed article and the reasons.
    expect(editorPrompt()).toContain("## What was changed for search");
    expect(editorPrompt()).toContain("The answer comes late. Wanted: Name the bin");
    expect(editorPrompt()).toContain("For a small garden, take a closed compost bin.");
  });

  it("reports declined, unapplied and unanswered requests, and counts their rules as missed", async () => {
    s.set({
      seo: ask([
        seoRequest({ rule_keys: ["test-seo"] }),
        seoRequest({ where: "How to start composting" }),
        seoRequest({ where: "Common mistakes" }),
      ]),
      revision: jsonReply(
        revisionObject({
          edits: [
            { section_key: "intro", find: "Not in the draft.", replace: "<p>New.</p>", request: 2 },
            { section_key: "intro", find: "Choosing", replace: "Picking", request: 9 },
          ],
          answers: [
            { request: 1, status: "declined", note: "It would repeat the title." },
            { request: 2, status: "done", note: "" },
          ],
        }),
      ),
    });
    const { article } = await queueWrite(t);
    await t.runJobs();
    expect((await versions(article.id)).map((v) => v.source)).toEqual(["ai_draft"]);
    const r = report(await articleRow(t, article.id));
    expect(r.seo?.requests).toMatchObject([
      { answer: "declined", note: "It would repeat the title.", applied: 0, not_applied: [] },
      { answer: "done", applied: 0, not_applied: ["New."] },
      { answer: null, applied: 0, not_applied: [] },
    ]);
    const rule = r.rule_assessment.find((x) => x.rule_key === "test-seo");
    expect(rule?.result).toBe("missed");
    expect(rule?.reason).toContain("The writer declined: It would repeat the title.");
    expect(r.warnings.join(" ")).toContain("belong to no request, and were not made: 1.");
    expect(editorPrompt()).not.toContain("## What was changed for search");
  });

  it("sends the writer six requests at most, and counts the rules of the others as missed", async () => {
    const six = Array.from({ length: 6 }, () => seoRequest());
    s.set({ seo: ask([...six, seoRequest({ rule_keys: ["test-seo"], problem: "Left out." })]) });
    const { article } = await queueWrite(t);
    await t.runJobs();
    const r = report(await articleRow(t, article.id));
    expect(r.seo?.requests).toHaveLength(6);
    expect(userText(s.calls.revision[0] as never)).not.toContain("Left out.");
    expect(r.rule_assessment.find((x) => x.rule_key === "test-seo")).toMatchObject({
      result: "missed",
      reason: "Left out.",
    });
  });

  it("goes on with a warning when the specialist fails for good", async () => {
    s.set({ seo: { error: new Error("specialist overloaded") } });
    const { article, job } = await queueWrite(t, {}, { maxAttempts: 1 });
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("succeeded");
    const a = await articleRow(t, article.id);
    expect(a.status).toBe("review");
    const r = report(a);
    expect(r.verdict).toBe("approve");
    expect(r.seo).toBeNull();
    expect(r.warnings.join(" ")).toContain(
      "The SEO specialist could not read the draft: specialist overloaded",
    );
    expect(r.rule_assessment.map((x) => x.rule_key)).not.toContain("test-seo");
  });

  it("keeps the requests and warns when the writer cannot answer them", async () => {
    s.set({
      seo: ask([seoRequest({ rule_keys: ["test-seo"] })]),
      revision: { error: new Error("writer overloaded") },
    });
    const { article } = await queueWrite(t, {}, { maxAttempts: 1 });
    await t.runJobs();
    const r = report(await articleRow(t, article.id));
    expect(r.seo).toMatchObject({ answered: false, requests: [{ answer: null }] });
    expect(r.warnings.join(" ")).toContain("The writer could not make the changes");
    expect(r.rule_assessment.find((x) => x.rule_key === "test-seo")?.result).toBe("missed");
  });

  it("does not pay again for finished calls after a retry", async () => {
    s.set({
      seo: ask([seoRequest()]),
      revision: [{ error: new Error("overloaded") }, jsonReply(revisionObject())],
    });
    const { article, job } = await queueWrite(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("queued");
    await makeDue(t);
    await t.runJobs();
    expect([s.count("draft"), s.count("seo"), s.count("revision")]).toEqual([1, 1, 2]);

    // The changes were saved, but the job stopped before the step was recorded.
    const steps = (await jobRow(t, job.id)).steps.filter((x) => x.name === "Write");
    await t.db
      .update(jobs)
      .set({ status: "queued", steps, attempts: 0, finishedAt: null })
      .where(eq(jobs.id, job.id));
    await t.db.update(articles).set({ status: "working" }).where(eq(articles.id, article.id));
    await makeDue(t);
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("succeeded");
    expect([s.count("draft"), s.count("seo"), s.count("revision")]).toEqual([1, 1, 2]);
    expect((await versions(article.id)).map((v) => v.source)).toEqual(["ai_draft", "ai_seo"]);
  });

  it("is skipped with a recorded reason when the playbook has no rules for it", async () => {
    const active = eq(playbookRules.status, "active");
    const seoRule = and(active, ne(playbookRules.category, "sourcing"));
    const off = await t.db
      .update(playbookRules)
      .set({ status: "retired" })
      .where(seoRule)
      .returning({ id: playbookRules.id });
    try {
      const { article } = await queueWrite(t);
      await t.runJobs();
      expect(s.count("seo")).toBe(0);
      const r = report(await articleRow(t, article.id));
      expect(r.seo).toBeNull();
      expect(r.warnings).toContain(NO_SEO_RULES_WARNING);
    } finally {
      await t.db
        .update(playbookRules)
        .set({ status: "active" })
        .where(
          inArray(
            playbookRules.id,
            off.map((x) => x.id),
          ),
        );
    }
  });

  it("routes the rules by who acts on them and by category", () => {
    const rule = (key: string, category: string, acted_by = "writer") =>
      ({ key, category, acted_by, title: key, body: "", person_input: "" }) as unknown as Rule;
    const { writerRules, editorRules } = routeRules(
      [
        rule("a", "structure"),
        rule("b", "trust"),
        rule("c", "sourcing"),
        rule("d", "policy"),
        rule("e", "policy", "planner"),
        rule("f", "trust", "publisher"),
      ],
      { writerNotes: null },
    );
    expect(writerRules.map((r) => r.key)).toEqual(["a", "d"]);
    expect(editorRules.map((r) => r.key)).toEqual(["b", "c", "e"]);
  });
});

describe("applyEdits", () => {
  const meta = { meta_title: "T", meta_description: "D", slug: "old-post", excerpt: "E" };
  const run = (edits: unknown[], over: Record<string, unknown> = {}) =>
    applyEdits(
      { edits, meta_edits: [], ...over } as never,
      { html: draftHtml(), meta, language: "en", fixedSlug: true },
      true,
    );

  it("does not remove most of the article", () => {
    const keys = ["intro", "which-compost-bins-suit-a-small-garden", "how-to-start-composting"];
    const r = run(keys.map((section_key) => edit({ section_key, find: "", replace: "" })));
    expect(r.applied.length).toBeLessThan(3);
    expect(r.notes.length).toBeGreaterThan(0);
    expect(r.html).toContain("Common mistakes");
  });

  it("applies later edits to the text the earlier ones left", () => {
    const r = run([edit(), edit({ find: "Buy the closed bin.", replace: "Buy a closed bin." })]);
    expect(r.applied).toHaveLength(2);
    expect(r.html).toContain("Buy a closed bin.");
  });

  it("keeps the slug of a published post", () => {
    const r = run([], { meta_edits: [{ field: "slug", value: "new-post", reason: "" }] });
    expect(r.meta.slug).toBe("old-post");
    expect(r.applied).toEqual([]);
  });

  it("keeps an unclosed tag inside its own section", () => {
    const r = run([edit({ replace: "<strong>Buy" })]);
    expect(r.html).toContain("<h2>How to start composting</h2>");
    expect(r.html).toContain("</strong>");
  });
});

describe("writer settings stored before the editor edited the text", () => {
  it("still parse, and 0 revisions means the editor only reports", async () => {
    const old = {
      auto_generate_images: true,
      editor_rounds: 1,
      fact_check: true,
      fact_check_focus: "first_hand",
      searches_per_article: 2,
    };
    expect(writerSettingsSchema.parse(old)).toEqual({
      default_words: 1000,
      auto_generate_images: true,
      editor_edits: true,
      searches_per_article: 2,
      seo_searches_per_article: DEFAULT_WRITER_SETTINGS.seo_searches_per_article,
      search_cap_per_article: DEFAULT_WRITER_SETTINGS.search_cap_per_article,
      exemplar_post_ids: [],
    });
    expect(writerSettingsSchema.parse({ ...old, editor_rounds: 0 }).editor_edits).toBe(false);
    await t.db
      .insert(settings)
      .values({ siteId: t.siteId, key: "writer_settings", value: { ...old, editor_rounds: 0 } });
    expect(await getSetting(t.db, t.siteId, "writer_settings")).toMatchObject({
      editor_edits: false,
      searches_per_article: 2,
    });
  });
});

describe("reports stored before the editor edited the text", () => {
  it("load in the new shape", () => {
    const old = {
      rounds: [
        {
          round: 1,
          version_id: "v1",
          writer_notes: { set_aside: [], doubts: [], replies: [], uncertain_claims: [] },
          verdict: "revise",
          summary: "Needs work.",
          comments: [
            {
              id: "r1c1",
              section_key: "intro",
              quote: "",
              problem: "Answer first.",
              suggestion: "Move it up.",
              rule_key: "str-2",
              needs_research: false,
            },
          ],
          deviations: [],
          at: "2026-12-01T10:00:00.000Z",
        },
      ],
      round_limit: 3,
      final_verdict: "revise",
      unresolved_comments: [
        {
          id: "r1c1",
          section_key: "intro",
          quote: "",
          problem: "Answer first.",
          suggestion: "Move it up.",
          rule_key: "str-2",
          needs_research: false,
        },
      ],
      deviations: [{ rule_key: "str-2", reason: "x", accepted: false, editor_reason: "y" }],
      writer_notes: { set_aside: [], doubts: ["Unsure of the date."], replies: [] },
      final_version_id: "v1",
      warnings: ["A warning."],
      sources_verified: 2,
      fact_check: {
        claims: [
          {
            id: "f1",
            claim: "A figure.",
            kind: "figure",
            status: "not_found",
            source_url: null,
            note: "",
            checked_against: "research_notes",
            version_id: "v1",
            section_key: null,
            checked_at: "2026-12-01T10:00:00.000Z",
            editor_decision: null,
          },
        ],
        runs: [{ version_id: "v1", at: "2026-12-01T10:00:00.000Z", claims: 1, error: null }],
      },
      link_checks: {},
      generated_at: "2026-12-01T10:00:00.000Z",
    };
    const r = readReport(old);
    expect(r).not.toBeNull();
    expect(r?.verdict).toBe("needs_person");
    expect(r?.summary).toBe("Needs work.");
    expect(r?.edits).toEqual([]);
    expect(r?.blocking.map((b) => [b.id, b.status])).toEqual([["r1c1", "open"]]);
    expect(r?.writer_note).toContain("Unsure of the date.");
    expect(r?.fact_check?.claims.map((c) => c.claim)).toEqual(["A figure."]);
    expect(r?.warnings).toEqual(["A warning."]);
    expect(r?.score).toBeNull();
    expect(r?.rule_assessment).toEqual([]);
    expect(r?.searches.calls).toEqual([]);
    expect(r?.seo).toBeNull();
    expect(r?.searches.seo).toBe(0);
  });

  it("load with their score, sent-back comments and broken links", () => {
    const comment = {
      id: "r1b1",
      kind: "must_rule",
      section_key: "intro",
      quote: "",
      problem: "The answer comes late.",
      suggestion: "",
      rule_key: "a-rule",
      claim_id: null,
      status: "revised",
    };
    const r = readReport({
      verdict: "revised",
      summary: "Better now.",
      blocking: [comment],
      notes_for_person: [],
      unverified_claims: [],
      readings: [{ reading: 1, version_id: "v1", summary: "x", blocking: [], score: 60, at: "" }],
      max_revisions: 1,
      revisions: 1,
      score: 60,
      broken_links: [{ url: DEAD, reason: "HTTP 404" }],
      rule_assessment: [{ rule_key: "a-rule", tier: "must", result: "missed", reason: "Late." }],
    });
    expect(r).toMatchObject({
      verdict: "revised",
      summary: "Better now.",
      score: 60,
      blocking: [comment],
      edits: [],
      broken_links: [{ url: DEAD, removed: false }],
      rule_assessment: [{ rule_key: "a-rule", result: "missed" }],
    });
  });

  it("an article with an old report still opens", async () => {
    const { article } = await queueWrite(t, {
      status: "review",
      editorialReport: {
        rounds: [],
        round_limit: 1,
        final_verdict: "approved",
        unresolved_comments: [],
        deviations: [],
        writer_notes: { set_aside: [], doubts: [], replies: [] },
        final_version_id: null,
        warnings: [],
        sources_verified: 0,
        link_checks: {},
        generated_at: "2026-12-01T10:00:00.000Z",
      } as never,
    });
    await t.db.delete(jobs).where(eq(jobs.subjectId, article.id));
    const res = await t.request("editor", "GET", `/api/articles/${article.id}`);
    expect(res.statusCode).toBe(200);
    const list = await t.request("editor", "GET", "/api/articles");
    const row = (list.json().articles as { id: string; editor_verdict: string | null }[]).find(
      (x) => x.id === article.id,
    );
    expect(row?.editor_verdict).toBe("approve");
  });
});
