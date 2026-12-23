import { DEFAULT_SITE_PROFILE } from "@scp/shared/site-profile";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { articles, events, ideas, jobs, sites } from "../src/db/schema.js";
import { WRITE_TIMEOUT_SECONDS } from "../src/modules/articles/service.js";
import ideasModule from "../src/modules/ideas/index.js";
import { getCurrentVersion } from "../src/modules/playbook/store.js";
import schedulesModule from "../src/modules/schedules/index.js";
import { saveSiteProfile } from "../src/modules/site/profile.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  disableRole,
  installFakes,
  reset,
  seedCluster,
  seedIdea,
  seedPost,
} from "./ideas-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ modules: [ideasModule, schedulesModule] });
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await reset(t);
  installFakes(t);
  await saveSiteProfile(t.db, t.siteId, { ...DEFAULT_SITE_PROFILE, language: "de" });
});

async function eventsOf(type: string) {
  return t.db
    .select()
    .from(events)
    .where(and(eq(events.siteId, t.siteId), eq(events.type, type)));
}

describe("auth and listing", () => {
  it("needs a signed-in user", async () => {
    expect((await t.request("anon", "GET", "/api/ideas")).statusCode).toBe(401);
    expect((await t.request("anon", "GET", "/api/ideas/summary")).statusCode).toBe(401);
    expect((await t.request("anon", "POST", "/api/ideas", { title: "x y z" })).statusCode).toBe(
      401,
    );
    expect((await t.request("anon", "POST", "/api/ideas/generate", {})).statusCode).toBe(401);
    const id = await seedIdea(t, { title: "Open idea" });
    expect((await t.request("anon", "POST", `/api/ideas/${id}/accept`, {})).statusCode).toBe(401);
    expect((await t.request("editor", "GET", "/api/ideas")).statusCode).toBe(200);
  });

  it("lists open ideas by score, filters, searches and pages", async () => {
    await seedIdea(t, { title: "Low", score: 1 });
    await seedIdea(t, { title: "High yoga", keyword: "yoga", score: 9 });
    await seedIdea(t, { title: "Updated post", kind: "refresh", score: 5 });
    await seedIdea(t, { title: "Rejected one", status: "rejected", decidedAt: new Date() });
    const all = (await t.request("admin", "GET", "/api/ideas")).json();
    expect(all.ideas.map((i: { title: string }) => i.title)).toEqual([
      "High yoga",
      "Updated post",
      "Low",
    ]);
    expect(all.total).toBe(3);
    expect(all.ideas[0].evidence.rationale).toBe("seeded");
    const rejected = (await t.request("admin", "GET", "/api/ideas?status=rejected")).json();
    expect(rejected.ideas).toHaveLength(1);
    const everything = (await t.request("admin", "GET", "/api/ideas?status=all")).json();
    expect(everything.total).toBe(4);
    const kind = (await t.request("admin", "GET", "/api/ideas?kind=refresh")).json();
    expect(kind.ideas.map((i: { title: string }) => i.title)).toEqual(["Updated post"]);
    const q = (await t.request("admin", "GET", "/api/ideas?q=yoga")).json();
    expect(q.ideas).toHaveLength(1);
    const literal = (await t.request("admin", "GET", "/api/ideas?q=%25")).json();
    expect(literal.total).toBe(0);
    const page2 = (await t.request("admin", "GET", "/api/ideas?page=2")).json();
    expect(page2.ideas).toHaveLength(0);
    expect((await t.request("admin", "GET", "/api/ideas?status=bogus")).statusCode).toBe(400);
    expect((await t.request("admin", "GET", "/api/ideas?page=0")).statusCode).toBe(400);
  });

  it("gets one idea and 404s for unknown ids", async () => {
    const id = await seedIdea(t, { title: "Open idea" });
    const res = await t.request("admin", "GET", `/api/ideas/${id}`);
    expect(res.json().idea).toMatchObject({
      id,
      title: "Open idea",
      status: "open",
      article_id: null,
    });
    expect(
      (await t.request("admin", "GET", "/api/ideas/00000000-0000-4000-8000-000000000000"))
        .statusCode,
    ).toBe(404);
    expect((await t.request("admin", "GET", "/api/ideas/not-a-uuid")).statusCode).toBe(400);
  });

  it("summarises counts and why generation is not possible", async () => {
    await seedIdea(t, { title: "A" });
    await seedIdea(t, { title: "B", status: "rejected", decidedAt: new Date() });
    let s = (await t.request("admin", "GET", "/api/ideas/summary")).json();
    expect(s.counts).toEqual({ open: 1, accepted: 0, rejected: 1, archived: 0 });
    expect(s.generation).toEqual({
      possible: false,
      reason: "no_signals",
      duplicate_check: "embeddings",
    });
    expect(s.backlog_target).toBe(12);
    await seedCluster(t, { name: "C", score: 1, terms: ["yoga"] });
    s = (await t.request("admin", "GET", "/api/ideas/summary")).json();
    expect(s.generation).toEqual({ possible: true, reason: null, duplicate_check: "embeddings" });
    await disableRole(t, "writing");
    await disableRole(t, "embeddings");
    s = (await t.request("admin", "GET", "/api/ideas/summary")).json();
    expect(s.generation).toEqual({ possible: false, reason: "no_model", duplicate_check: "text" });
  });
});

describe("manual ideas and adjustments", () => {
  it("creates a manual idea with an evidence note and an event", async () => {
    const res = await t.request("editor", "POST", "/api/ideas", {
      title: "Schlaf verbessern",
      angle: "Ein Leitfaden.",
      target_keyword: "besser schlafen",
      secondary_keywords: ["einschlafen"],
    });
    expect(res.statusCode).toBe(201);
    const idea = res.json().idea;
    expect(idea).toMatchObject({
      status: "open",
      kind: "new",
      target_keyword: "besser schlafen",
      secondary_keywords: ["einschlafen"],
    });
    expect(idea.evidence.rationale).toBe("Added by an editor");
    const ev = await eventsOf("idea.created");
    expect(ev).toHaveLength(1);
    expect(ev[0]?.actorUserId).toBe(t.editor.userId);
    expect((await t.request("admin", "POST", "/api/ideas", { title: "ab" })).statusCode).toBe(400);
  });

  it("adjusts only while open and records before and after", async () => {
    const id = await seedIdea(t, { title: "Old title", angle: "Old angle" });
    const res = await t.request("admin", "PATCH", `/api/ideas/${id}`, {
      title: "New title",
      secondary_keywords: ["one"],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().idea).toMatchObject({
      title: "New title",
      angle: "Old angle",
      secondary_keywords: ["one"],
    });
    const [ev] = await eventsOf("idea.adjusted");
    expect(ev?.subjectId).toBe(id);
    expect(ev?.data).toEqual({
      before: { title: "Old title", secondary_keywords: [] },
      after: { title: "New title", secondary_keywords: ["one"] },
    });
    // No change, no event.
    await t.request("admin", "PATCH", `/api/ideas/${id}`, { title: "New title" });
    expect(await eventsOf("idea.adjusted")).toHaveLength(1);
    expect((await t.request("admin", "PATCH", `/api/ideas/${id}`, {})).statusCode).toBe(400);
    await t.request("admin", "POST", `/api/ideas/${id}/reject`, { reason: "other" });
    expect(
      (await t.request("admin", "PATCH", `/api/ideas/${id}`, { title: "Again" })).statusCode,
    ).toBe(409);
  });
});

describe("reject and reopen", () => {
  it("rejects with a reason and note, and keeps both", async () => {
    const id = await seedIdea(t, { title: "Open idea" });
    expect((await t.request("admin", "POST", `/api/ideas/${id}/reject`, {})).statusCode).toBe(400);
    expect(
      (await t.request("admin", "POST", `/api/ideas/${id}/reject`, { reason: "nope" })).statusCode,
    ).toBe(400);
    const long = await t.request("admin", "POST", `/api/ideas/${id}/reject`, {
      reason: "other",
      note: "x".repeat(501),
    });
    expect(long.statusCode).toBe(400);
    const res = await t.request("editor", "POST", `/api/ideas/${id}/reject`, {
      reason: "wrong_audience",
      note: "Too advanced for our readers",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().idea).toMatchObject({
      status: "rejected",
      reject_reason: "wrong_audience",
      reject_note: "Too advanced for our readers",
    });
    const [ev] = await eventsOf("idea.rejected");
    expect(ev?.data).toMatchObject({
      reason: "wrong_audience",
      note: "Too advanced for our readers",
    });
    expect(ev?.actorUserId).toBe(t.editor.userId);
    // Rejecting twice is refused.
    expect(
      (await t.request("admin", "POST", `/api/ideas/${id}/reject`, { reason: "other" })).statusCode,
    ).toBe(409);
  });

  it("reopens a rejected idea and clears the decision", async () => {
    const id = await seedIdea(t, { title: "Open idea" });
    expect((await t.request("admin", "POST", `/api/ideas/${id}/reopen`, {})).statusCode).toBe(409);
    await t.request("admin", "POST", `/api/ideas/${id}/reject`, {
      reason: "bad_timing",
      note: "later",
    });
    const res = await t.request("admin", "POST", `/api/ideas/${id}/reopen`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().idea).toMatchObject({
      status: "open",
      reject_reason: null,
      reject_note: null,
      decided_at: null,
    });
    expect(await eventsOf("idea.reopened")).toHaveLength(1);
  });

  it("cannot reject or reopen an accepted idea", async () => {
    const id = await seedIdea(t, { title: "Open idea" });
    expect((await t.request("admin", "POST", `/api/ideas/${id}/accept`, {})).statusCode).toBe(200);
    expect(
      (await t.request("admin", "POST", `/api/ideas/${id}/reject`, { reason: "other" })).statusCode,
    ).toBe(409);
    expect((await t.request("admin", "POST", `/api/ideas/${id}/reopen`, {})).statusCode).toBe(409);
  });
});

describe("accept", () => {
  it("accepts in one step: article row, job and events", async () => {
    const cluster = await seedCluster(t, { name: "Schlaf", score: 1, terms: ["schlaf"] });
    const id = await seedIdea(t, { title: "Besser schlafen", keyword: "besser schlafen" });
    await t.db
      .update(ideas)
      .set({ clusterId: cluster, intent: "informational", secondaryKeywords: ["einschlafen"] })
      .where(eq(ideas.id, id));
    const version = await getCurrentVersion(t.db, t.siteId);

    const res = await t.request("editor", "POST", `/api/ideas/${id}/accept`, {});
    expect(res.statusCode).toBe(200);
    const { article_id: articleId, job_id: jobId } = res.json();

    const [idea] = await t.db.select().from(ideas).where(eq(ideas.id, id));
    expect(idea).toMatchObject({ status: "accepted", decidedBy: t.editor.userId });
    expect(idea?.decidedAt).not.toBeNull();

    const [article] = await t.db.select().from(articles).where(eq(articles.id, articleId));
    expect(article).toMatchObject({
      ideaId: id,
      kind: "new",
      refreshPostId: null,
      title: "Besser schlafen",
      targetKeyword: "besser schlafen",
      language: "de",
      status: "queued",
      playbookVersionId: version.id,
      lastJobId: jobId,
      attributes: {
        cluster_id: cluster,
        cluster_name: null,
        secondary_keywords: ["einschlafen"],
        intent: "informational",
        idea_estimated: false,
      },
    });

    const [job] = await t.db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job).toMatchObject({
      type: "article.write",
      payload: { articleId },
      subjectType: "article",
      subjectId: articleId,
      status: "queued",
      createdBy: t.editor.userId,
    });
    const ev = await eventsOf("idea.accepted");
    expect(ev).toHaveLength(1);
    expect(ev[0]?.data).toMatchObject({ article_id: articleId });

    const view = (await t.request("admin", "GET", `/api/ideas/${id}`)).json().idea;
    expect(view).toMatchObject({ status: "accepted", article_id: articleId });
  });

  it("carries a refresh idea over to its article", async () => {
    const postId = await seedPost(t, { title: "Old post", wpId: 5, embed: false });
    const id = await seedIdea(t, {
      title: "Update: Old post",
      kind: "refresh",
      refreshPostId: postId,
    });
    const res = await t.request("admin", "POST", `/api/ideas/${id}/accept`, {});
    const [article] = await t.db
      .select()
      .from(articles)
      .where(eq(articles.id, res.json().article_id));
    expect(article).toMatchObject({ kind: "refresh", refreshPostId: postId });
  });

  it("is idempotent: accepting twice returns the same article and job", async () => {
    const id = await seedIdea(t, { title: "Besser schlafen" });
    const first = (await t.request("admin", "POST", `/api/ideas/${id}/accept`, {})).json();
    const second = (await t.request("editor", "POST", `/api/ideas/${id}/accept`, {})).json();
    expect(second).toEqual(first);
    expect(await t.db.select().from(articles).where(eq(articles.ideaId, id))).toHaveLength(1);
    expect(await t.db.select().from(jobs).where(eq(jobs.type, "article.write"))).toHaveLength(1);
    expect(await eventsOf("idea.accepted")).toHaveLength(1);
  });

  it("gives one article and one job to concurrent accepts", async () => {
    const id = await seedIdea(t, { title: "Besser schlafen" });
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => t.request("admin", "POST", `/api/ideas/${id}/accept`, {})),
    );
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    const bodies = results.map((r) => r.json());
    expect(new Set(bodies.map((b) => b.article_id)).size).toBe(1);
    expect(new Set(bodies.map((b) => b.job_id)).size).toBe(1);
    expect(await t.db.select().from(articles).where(eq(articles.ideaId, id))).toHaveLength(1);
    expect(await t.db.select().from(jobs).where(eq(jobs.type, "article.write"))).toHaveLength(1);
    const [article] = await t.db.select().from(articles).where(eq(articles.ideaId, id));
    expect(article?.lastJobId).toBe(bodies[0].job_id);
  });

  it("leaves the idea open when the article cannot be created", async () => {
    await t.db.execute(sql`
      create function scp_test_block() returns trigger language plpgsql as
      $$ begin if new.title = 'BLOCKED' then raise exception 'blocked'; end if; return new; end $$`);
    await t.db.execute(
      sql`create trigger scp_test_block before insert on articles for each row execute function scp_test_block()`,
    );
    try {
      const id = await seedIdea(t, { title: "BLOCKED" });
      const res = await t.request("admin", "POST", `/api/ideas/${id}/accept`, {});
      expect(res.statusCode).toBe(500);
      const [idea] = await t.db.select().from(ideas).where(eq(ideas.id, id));
      expect(idea?.status).toBe("open");
      expect(idea?.decidedAt).toBeNull();
      expect(await t.db.select().from(articles).where(eq(articles.siteId, t.siteId))).toHaveLength(
        0,
      );
      expect(await t.db.select().from(jobs).where(eq(jobs.type, "article.write"))).toHaveLength(0);
      expect(await eventsOf("idea.accepted")).toHaveLength(0);
    } finally {
      await t.db.execute(sql`drop trigger scp_test_block on articles`);
      await t.db.execute(sql`drop function scp_test_block()`);
    }
  });

  it("refuses to accept a rejected idea", async () => {
    const id = await seedIdea(t, { title: "No", status: "rejected", decidedAt: new Date() });
    expect((await t.request("admin", "POST", `/api/ideas/${id}/accept`, {})).statusCode).toBe(409);
    expect(await t.db.select().from(articles).where(eq(articles.siteId, t.siteId))).toHaveLength(0);
  });
});

describe("generate route", () => {
  it("enqueues ideas.generate once and returns the job", async () => {
    const a = await t.request("editor", "POST", "/api/ideas/generate", { count: 4 });
    expect(a.statusCode).toBe(202);
    const b = await t.request("admin", "POST", "/api/ideas/generate", { count: 4 });
    expect(b.json().job_id).toBe(a.json().job_id);
    const [job] = await t.db.select().from(jobs).where(eq(jobs.id, a.json().job_id));
    expect(job).toMatchObject({
      type: "ideas.generate",
      payload: { count: 4 },
      createdBy: t.editor.userId,
    });
    expect((await t.request("admin", "POST", "/api/ideas/generate", { count: 0 })).statusCode).toBe(
      400,
    );
    expect(
      (await t.request("admin", "POST", "/api/ideas/generate", { count: 31 })).statusCode,
    ).toBe(400);
  });
});

describe("site scoping", () => {
  it("never shows or changes another site's ideas", async () => {
    const [other] = await t.db.insert(sites).values({ name: "Other" }).returning({ id: sites.id });
    if (!other) throw new Error("no site");
    const id = await seedIdea(t, { title: "Foreign idea", siteId: other.id });
    const list = (await t.request("admin", "GET", "/api/ideas?status=all")).json();
    expect(list.ideas.map((i: { id: string }) => i.id)).not.toContain(id);
    expect((await t.request("admin", "GET", `/api/ideas/${id}`)).statusCode).toBe(404);
    expect(
      (await t.request("admin", "PATCH", `/api/ideas/${id}`, { title: "Hijack" })).statusCode,
    ).toBe(404);
    expect(
      (await t.request("admin", "POST", `/api/ideas/${id}/reject`, { reason: "other" })).statusCode,
    ).toBe(404);
    expect((await t.request("admin", "POST", `/api/ideas/${id}/reopen`, {})).statusCode).toBe(404);
    expect((await t.request("admin", "POST", `/api/ideas/${id}/accept`, {})).statusCode).toBe(404);
    const [row] = await t.db.select().from(ideas).where(eq(ideas.id, id));
    expect(row).toMatchObject({ status: "open", title: "Foreign idea" });
    await t.db.delete(ideas).where(eq(ideas.id, id));
    await t.db.delete(sites).where(eq(sites.id, other.id));
  });
});

describe("schedule", () => {
  it("creates the daily top-up schedule", async () => {
    await t.syncSchedules();
    const res = await t.request("admin", "GET", "/api/schedules");
    const s = res.json().schedules.find((x: { key: string }) => x.key === "ideas.topup");
    expect(s).toMatchObject({ job_type: "ideas.topup", interval_seconds: 86_400, enabled: true });
  });
});

describe("job settings and subjects", () => {
  it("accepting an idea queues the writer with the writer's 30 minute timeout", async () => {
    const id = await seedIdea(t, { title: "Timeout idea" });
    const res = await t.request("editor", "POST", `/api/ideas/${id}/accept`, {});
    const [job] = await t.db.select().from(jobs).where(eq(jobs.id, res.json().job_id));
    expect(job).toMatchObject({ type: "article.write", timeoutSeconds: WRITE_TIMEOUT_SECONDS });
    expect(WRITE_TIMEOUT_SECONDS).toBe(1800);
  });

  it("manual generation uses the site subject the scheduler uses, so runs never overlap", async () => {
    const a = await t.request("editor", "POST", "/api/ideas/generate", {});
    const b = await t.request("editor", "POST", "/api/ideas/generate", { count: 3 });
    expect(b.json().job_id).toBe(a.json().job_id);
    const [job] = await t.db.select().from(jobs).where(eq(jobs.id, a.json().job_id));
    expect(job).toMatchObject({ subjectType: "site", subjectId: t.siteId });
    // A job queued with the same subject (as the scheduler does) is the same job.
    const scheduled = await t.ctx.enqueue({
      siteId: t.siteId,
      type: "ideas.generate",
      payload: {},
      subjectType: "site",
      subjectId: t.siteId,
      dedupe: true,
    });
    expect(scheduled.id).toBe(a.json().job_id);
  });
});
