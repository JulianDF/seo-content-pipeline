import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  articleImages,
  articles,
  events,
  ideas,
  images,
  jobs,
  llmCalls,
  schedules,
  topicClusters,
} from "../src/db/schema.js";
import { enqueueLimited } from "../src/jobs/queue.js";
import { cleanUpJobs } from "../src/jobs/retention.js";
import { TruncatedOutputError } from "../src/llm/errors.js";
import type { FakeReply, FakeRequest } from "../src/llm/providers/fake.js";
import { PUSH_JOB } from "../src/modules/articles/edit-lock.js";
import { withMoreRoom } from "../src/modules/articles/model-errors.js";
import { syncSchedules, tickSchedules } from "../src/scheduler/scheduler.js";
import { setSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";
import { articleRow, reviewArticle, scripted } from "./articles-helpers.js";
import {
  disableRole,
  generate,
  installFakes,
  plan,
  reset,
  seedCluster,
  seedIdea,
  seedPost,
} from "./ideas-helpers.js";

/** Jobs that are retried, started in parallel, scheduled or cleaned up; and what they may cost. */

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await reset(t);
  installFakes(t);
});

async function insertJob(type: string, over: Partial<typeof jobs.$inferInsert> = {}) {
  const [row] = await t.db
    .insert(jobs)
    .values({ siteId: t.siteId, type, ...over })
    .returning();
  if (!row) throw new Error("no job");
  return row;
}
const jobRow = async (id: string) => {
  const [row] = await t.db.select().from(jobs).where(eq(jobs.id, id));
  if (!row) throw new Error("no job");
  return row;
};
const retry = (id: string) => t.request("editor", "POST", `/api/jobs/${id}/retry`);
const reachLimit = async () => {
  await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 1 });
  await t.db.insert(llmCalls).values({
    siteId: t.siteId,
    role: "writing",
    provider: "anthropic",
    model: "m",
    inputTokens: 10,
    outputTokens: 10,
    durationMs: 1,
    status: "ok",
  });
};

/** Runs the fake model's usual answers, but `change` may replace one. */
function intercept(change: (r: FakeRequest, name: string) => FakeReply | undefined) {
  let usual: ((r: FakeRequest) => FakeReply | Promise<FakeReply>) | undefined;
  const { anthropic } = t.fake;
  const set = anthropic.setResponder;
  anthropic.setResponder = (fn) => {
    usual = fn;
  };
  installFakes(t);
  anthropic.setResponder = set;
  anthropic.setResponder(
    (r) => (r.op === "object" && change(r, r.req.schemaName)) || (usual?.(r) ?? { text: "{}" }),
  );
}

describe("retrying idea generation", () => {
  const TERMS = ["yoga", "running", "sleep", "nutrition", "meditation", "hydration"];

  it("keeps each idea with its own cluster when the clusters changed in between", async () => {
    for (const [i, term] of TERMS.entries()) {
      await seedCluster(t, { name: `About ${term}`, score: 0.9 - i * 0.1, terms: [term] });
    }
    plan.items = TERMS.map((term) => ({
      title: `Guide to ${term}`,
      keyword: term,
      cluster: `About ${term}`,
    }));
    let calls = 0;
    intercept((_r, name) =>
      name === "article_ideas" && ++calls === 2 ? { error: new Error("dropped") } : undefined,
    );
    const failed = await generate(t, 6);
    expect(failed.status).toBe("failed");

    // A rebuild in between: other clusters, in another order, one of them gone.
    await t.db.delete(topicClusters).where(eq(topicClusters.siteId, t.siteId));
    for (const [i, term] of [...TERMS].reverse().entries()) {
      if (term === "yoga") continue;
      await seedCluster(t, { name: `About ${term}`, score: 0.9 - i * 0.1, terms: [term] });
    }
    expect((await retry(failed.id)).statusCode).toBe(200);
    await t.runJobs();
    expect((await jobRow(failed.id)).status).toBe("succeeded");
    // The finished call is not paid for again.
    expect(calls).toBe(3);
    const rows = await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId));
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      const { cluster } = r.evidence as { cluster: { name: string } };
      expect(cluster.name).toBe(`About ${r.targetKeyword}`);
    }
    expect(rows.find((r) => r.targetKeyword === "yoga")?.clusterId).toBeNull();
  });

  it("asks again when an answer was empty or incomplete", async () => {
    await seedCluster(t, { name: "Wellness", score: 0.8, terms: ["nutrition"] });
    await seedPost(t, { title: "Nutrition for busy people", wpId: 11 });
    plan.items = [{ title: "Nutrition basics", keyword: "nutrition", cluster: "Wellness" }];
    const bad = new Set(["article_ideas", "refresh_angles"]);
    intercept((_r, name) =>
      bad.delete(name)
        ? { text: JSON.stringify(name === "article_ideas" ? { ideas: [] } : { updates: [] }) }
        : undefined,
    );
    const job = await generate(t, 1);
    expect(job.status).toBe("failed");
    await retry(job.id);
    await t.runJobs();
    // The failed attempt of the second answer is retried by the runner or by a person.
    if ((await jobRow(job.id)).status === "failed") {
      await retry(job.id);
      await t.runJobs();
    }
    expect((await jobRow(job.id)).status).toBe("succeeded");
    const [row] = await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId));
    expect(row).toMatchObject({ kind: "refresh" });
    expect(row?.angle).toContain("Add fresh examples");
  });

  it("does not store the ideas twice when the worker stopped right after storing them", async () => {
    await seedCluster(t, { name: "Wellness", score: 0.8, terms: ["yoga"] });
    plan.items = [{ title: "Yoga at home", keyword: "yoga", cluster: "Wellness" }];
    const job = await generate(t, 1);
    const { steps } = await jobRow(job.id);
    await t.db
      .update(jobs)
      .set({ status: "queued", steps: steps.filter((s) => s.name !== "store") })
      .where(eq(jobs.id, job.id));
    await t.runJobs();
    expect((await jobRow(job.id)).status).toBe("succeeded");
    expect(await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId))).toHaveLength(1);
  });

  it("stops a run that an earlier version started", async () => {
    await seedCluster(t, { name: "Wellness", score: 0.8, terms: ["yoga"] });
    const old = { title: "Yoga", angle: "", keyword: "yoga", secondary: [], source: 0, score: 1 };
    const at = new Date().toISOString();
    const job = await insertJob("ideas.generate", {
      steps: [
        {
          name: "candidates:0",
          status: "succeeded",
          started_at: at,
          finished_at: at,
          detail: [old],
        },
      ],
    });
    await t.runJobs();
    expect(await jobRow(job.id)).toMatchObject({ status: "failed", attempts: 1 });
  });
});

describe("the monthly limit at every paid start", () => {
  it("refuses to accept an idea, run a paid schedule or retry a paid job", async () => {
    const idea = await seedIdea(t, { title: "Yoga at home" });
    const paid = await insertJob("article.rewrite", { status: "failed" });
    const free = await insertJob("wordpress.sync", { status: "failed" });
    await t.syncSchedules();
    await reachLimit();
    for (const url of [
      `/api/ideas/${idea}/accept`,
      `/api/posts/${randomUUID()}/refresh`,
      "/api/schedules/playbook.research/run",
      "/api/signals/rebuild",
      `/api/jobs/${paid.id}/retry`,
    ]) {
      const res = await t.request("admin", "POST", url);
      expect([url, res.statusCode, res.json().error]).toEqual([url, 409, "usage_limit"]);
    }
    const [row] = await t.db.select().from(ideas).where(eq(ideas.id, idea));
    expect(row?.status).toBe("open");
    // Work that needs no model goes on.
    expect((await t.request("admin", "POST", `/api/jobs/${free.id}/retry`)).statusCode).toBe(200);
    expect(
      (await t.request("admin", "POST", "/api/schedules/notifications.watch/run")).statusCode,
    ).toBe(202);
  });

  it("does not accept an idea when no writing model is ready", async () => {
    const idea = await seedIdea(t, { title: "Yoga at home" });
    await disableRole(t, "writing");
    const res = await t.request("editor", "POST", `/api/ideas/${idea}/accept`);
    expect([res.statusCode, res.json().error]).toEqual([409, "writing_not_configured"]);
    const [row] = await t.db.select().from(ideas).where(eq(ideas.id, idea));
    expect(row?.status).toBe("open");
  });
});

describe("an article and its write job", () => {
  it("are stored together or not at all", async () => {
    const idea = await seedIdea(t, { title: "Yoga at home" });
    const post = await seedPost(t, { title: "Running shoes", wpId: 12, embed: false });
    await t.db.execute(
      sql`alter table jobs add constraint no_write check (type <> 'article.write') not valid`,
    );
    try {
      for (const [url, body] of [
        ["/api/articles", { title: "A new article" }],
        [`/api/ideas/${idea}/accept`, {}],
        [`/api/posts/${post}/refresh`, {}],
      ] as const) {
        expect((await t.request("editor", "POST", url, body)).statusCode).toBe(500);
      }
    } finally {
      await t.db.execute(sql`alter table jobs drop constraint no_write`);
    }
    expect(await t.db.select().from(articles).where(eq(articles.siteId, t.siteId))).toEqual([]);
    const [row] = await t.db.select().from(ideas).where(eq(ideas.id, idea));
    expect(row?.status).toBe("open");
    const again = await t.request("editor", "POST", `/api/ideas/${idea}/accept`);
    expect(again.statusCode).toBe(200);
  });

  it("an article left without a job can be tried again", async () => {
    const [stuck, fresh] = await t.db
      .insert(articles)
      .values([
        { siteId: t.siteId, title: "Old", updatedAt: new Date(Date.now() - 3_600_000) },
        { siteId: t.siteId, title: "Just made" },
      ])
      .returning();
    const status = async (id = "") =>
      (await t.request("editor", "GET", `/api/articles/${id}`)).json().article.status;
    expect(await status(stuck?.id)).toBe("failed");
    expect(await status(fresh?.id)).toBe("queued");
    const res = await t.request("editor", "POST", `/api/articles/${stuck?.id}/retry`);
    expect(res.statusCode).toBeLessThan(300);
  });

  it("taking it out of the archive happens once", async () => {
    const { article } = await reviewArticle(t);
    await t.db.update(articles).set({ status: "archived" }).where(eq(articles.id, article.id));
    const url = `/api/articles/${article.id}/unarchive`;
    // Another request is taking it out at this moment and has not finished.
    let late: ReturnType<typeof t.request> | undefined;
    await t.db.transaction(async (tx) => {
      await tx.update(articles).set({ status: "review" }).where(eq(articles.id, article.id));
      late = t.request("editor", "POST", url);
      await new Promise((r) => setTimeout(r, 100));
    });
    expect((await late)?.statusCode).toBe(409);
    const seen = await t.db
      .select()
      .from(events)
      .where(and(eq(events.type, "article.unarchived"), eq(events.subjectId, article.id)));
    expect(seen).toHaveLength(0);
  });
});

describe("answers cut off by the output limit", () => {
  it("get twice the room once, then end for good", async () => {
    const asked: number[] = [];
    const cutOff = withMoreRoom(100, async (n) => {
      asked.push(n);
      throw new TruncatedOutputError();
    });
    await expect(cutOff).rejects.toMatchObject({ name: "PermanentJobError" });
    expect(asked).toEqual([100, 200]);
  });

  it("does not pay three times for a rewrite plan that is cut off", async () => {
    const s = scripted(t, { rewrite_plan: { text: "{", stopReason: "length" } });
    const { article } = await reviewArticle(t);
    await t.request("editor", "POST", `/api/articles/${article.id}/rewrite`, {
      general_instruction: "Make it shorter",
    });
    await t.runJobs();
    expect(s.count("rewrite_plan")).toBe(2);
    const [job] = await t.db.select().from(jobs).where(eq(jobs.type, "article.rewrite"));
    expect(job).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("keeps the article when the editor is cut off", async () => {
    const s = scripted(t, { review: { text: "{", stopReason: "length" } });
    const res = await t.request("editor", "POST", "/api/articles", { title: "Compost bins" });
    await t.runJobs();
    expect(s.count("review")).toBe(2);
    const row = await articleRow(t, res.json().id);
    expect(row.status).toBe("review");
    expect(JSON.stringify(row.editorialReport)).toContain("could not read the draft");
  });
});

describe("images", () => {
  it("never starts more than three generations, also in parallel", async () => {
    const res = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        t.request("editor", "POST", "/api/images/generate", { prompt: `door ${i}` }),
      ),
    );
    expect(res.filter((r) => r.statusCode === 202)).toHaveLength(3);
    expect(res.filter((r) => r.statusCode === 429)).toHaveLength(5);

    // A start whose transaction is still open counts too.
    const active = await t.db.select().from(jobs).where(eq(jobs.type, "images.generate"));
    await t.db.delete(jobs).where(eq(jobs.id, active[0]?.id ?? ""));
    let late: ReturnType<typeof t.request> | undefined;
    await t.db.transaction(async (tx) => {
      await enqueueLimited(
        tx as unknown as typeof t.db,
        { siteId: t.siteId, type: "images.generate", payload: {} },
        3,
      );
      late = t.request("editor", "POST", "/api/images/generate", { prompt: "a late door" });
      await new Promise((r) => setTimeout(r, 100));
    });
    expect((await late)?.statusCode).toBe(429);
  });

  it("does not catalogue an image again while a push uses it", async () => {
    const { article } = await reviewArticle(t);
    const [img] = await t.db
      .insert(images)
      .values({
        siteId: t.siteId,
        sha256: randomUUID(),
        storagePath: "aa/x.png",
        mediaType: "image/png",
        width: 1,
        height: 1,
        bytes: 1,
        origin: "upload",
        status: "ready",
      })
      .returning();
    const imageId = img?.id ?? "";
    await t.db
      .insert(articleImages)
      .values({ siteId: t.siteId, articleId: article.id, imageId, slot: "featured" });
    const failed = await insertJob("images.catalogue", {
      status: "failed",
      payload: { imageId },
      subjectType: "image",
      subjectId: imageId,
    });
    const push = await insertJob(PUSH_JOB, { subjectType: "article", subjectId: article.id });
    const refused = await retry(failed.id);
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: "push_running" }]);
    expect((await jobRow(failed.id)).status).toBe("failed");
    await t.db.update(jobs).set({ status: "succeeded" }).where(eq(jobs.id, push.id));
    expect((await retry(failed.id)).statusCode).toBe(200);
    await t.db.delete(images).where(eq(images.siteId, t.siteId));
  });
});

describe("the scheduler", () => {
  it("does not lose a run whose job could not be queued, and starts the others", async () => {
    await t.db.delete(schedules).where(eq(schedules.siteId, t.siteId));
    const def = { intervalSeconds: 86_400, enabledByDefault: true };
    await syncSchedules(t.db, t.siteId, [
      {
        schedules: [
          // Refused by the queue.
          { ...def, key: "test.broken", jobType: "test.broken", timeoutSeconds: 0 },
          { ...def, key: "test.fine", jobType: "test.fine" },
        ],
      },
    ]);
    const past = new Date(Date.now() - 1000);
    await t.db.update(schedules).set({ nextRunAt: past });
    expect(await tickSchedules(t.ctx, t.siteId)).toEqual(["test.fine"]);
    const [broken] = await t.db.select().from(schedules).where(eq(schedules.key, "test.broken"));
    // Not counted as a run, and tried again in a minute.
    expect(broken?.lastRunAt).toBeNull();
    const wait = (broken?.nextRunAt.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(30_000);
    expect(wait).toBeLessThan(90_000);
    await t.db.delete(schedules).where(eq(schedules.siteId, t.siteId));
  });
});

describe("the clean-up of old jobs", () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
  const old = (type: string, days: number, over: Partial<typeof jobs.$inferInsert> = {}) => ({
    siteId: t.siteId,
    type,
    status: "succeeded" as const,
    createdAt: daysAgo(days),
    finishedAt: daysAgo(days),
    ...over,
  });

  it("deletes only old finished jobs that nothing needs", async () => {
    const articleId = randomUUID();
    const subject = { subjectType: "article", subjectId: articleId };
    const rows = await t.db
      .insert(jobs)
      .values([
        // 60 finished syncs, the newest 100 days old: 50 stay.
        ...Array.from({ length: 60 }, (_, i) => old("wordpress.sync", 100 + i)),
        // A failed job stays for 180 days, and the last job of an article for good.
        ...Array.from({ length: 60 }, (_, i) =>
          old("article.write", 100 + i, { status: "failed" }),
        ),
        ...Array.from({ length: 55 }, (_, i) =>
          old("article.write", 200 + i, { status: "failed" }),
        ),
        old("article.write", 900, { status: "failed", ...subject }),
        old("wordpress.sync", 900, { status: "queued", finishedAt: null }),
        old("wordpress.sync", 900, { status: "running", finishedAt: null }),
      ])
      .returning();
    const spent = rows[59]?.id as string;
    await t.db.insert(llmCalls).values({
      siteId: t.siteId,
      jobId: spent,
      role: "writing",
      provider: "anthropic",
      model: "kept",
      costUsd: "1.500000",
      durationMs: 1,
      status: "ok",
    });
    expect(await cleanUpJobs(t.db, t.siteId)).toEqual({ deleted: 65, trimmed: 0 });
    const left = await t.db.select().from(jobs).where(eq(jobs.siteId, t.siteId));
    const count = (type: string, status: string) =>
      left.filter((j) => j.type === type && j.status === status).length;
    expect(count("wordpress.sync", "succeeded")).toBe(50);
    expect(count("wordpress.sync", "queued") + count("wordpress.sync", "running")).toBe(2);
    expect(count("article.write", "failed")).toBe(61);
    expect(left.some((j) => j.subjectId === articleId)).toBe(true);
    // The money stays in the spending history.
    const [call] = await t.db.select().from(llmCalls).where(eq(llmCalls.model, "kept"));
    expect(call).toMatchObject({ jobId: null, costUsd: "1.500000" });
    expect(await cleanUpJobs(t.db, t.siteId)).toEqual({ deleted: 0, trimmed: 0 });
  });

  it("drops large step results of old successes and keeps the list of steps", async () => {
    const at = daysAgo(40).toISOString();
    const base = { status: "succeeded" as const, started_at: at, finished_at: at };
    const steps = [
      { name: "a", ...base, detail: "x".repeat(10_000) },
      { name: "b", ...base, detail: { id: 1 } },
    ];
    const done = await insertJob("ideas.generate", old("ideas.generate", 40, { steps }));
    const recent = await insertJob("ideas.generate", old("ideas.generate", 5, { steps }));
    const failed = await insertJob(
      "ideas.generate",
      old("ideas.generate", 40, { steps, status: "failed" }),
    );
    expect(await cleanUpJobs(t.db, t.siteId)).toEqual({ deleted: 0, trimmed: 1 });
    expect((await jobRow(done.id)).steps).toEqual([{ name: "a", ...base }, steps[1]]);
    // A failed job can be retried and then reads its finished steps.
    for (const j of [recent, failed]) expect((await jobRow(j.id)).steps).toEqual(steps);
  });
});
