import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { jobs, sites, users } from "../src/db/schema.js";
import { registerJobRoutes } from "../src/http/routes/jobs.js";
import { claimNext, enqueue, fail } from "../src/jobs/queue.js";
import { setupJobsDb } from "./jobs-helpers.js";

let t: Awaited<ReturnType<typeof setupJobsDb>>;
let app: FastifyInstance;
let otherSiteId: string;
let authed = true;

beforeAll(async () => {
  t = await setupJobsDb();
  const [other] = await t.db.insert(sites).values({ name: "Other" }).returning();
  if (!other) throw new Error("site insert failed");
  otherSiteId = other.id;
  const [admin] = await t.db
    .insert(users)
    .values({ username: "jobs-admin", passwordHash: "x", role: "admin" })
    .returning();
  if (!admin) throw new Error("user insert failed");
  app = Fastify();
  registerJobRoutes(app, {
    db: t.db,
    config: parseConfig({
      DATABASE_URL: t.url,
      APP_SECRET: "x".repeat(32),
      ADMIN_PASSWORD: "a-long-enough-password",
    }),
    guards: {
      requireUser: async (req, reply) => {
        if (!authed) return reply.code(401).send({ error: "unauthorized" });
        req.user = { id: admin.id, username: admin.username, role: "admin" };
      },
      requireAdmin: async () => undefined,
    },
    getSiteId: async () => t.siteId,
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await t.cleanup();
});
beforeEach(async () => {
  authed = true;
  await t.db.delete(jobs);
});

describe("job routes", () => {
  it("requires a user", async () => {
    authed = false;
    const res = await app.inject({ method: "GET", url: "/api/jobs" });
    expect(res.statusCode).toBe(401);
  });

  it("lists newest first, filters, and never exposes the payload", async () => {
    const subjectId = crypto.randomUUID();
    const a = await enqueue(t.db, {
      siteId: t.siteId,
      type: "demo",
      payload: { secret: "top-secret-payload" },
      subjectType: "article",
      subjectId,
    });
    const b = await enqueue(t.db, { siteId: t.siteId, type: "demo", payload: { x: 1 } });
    await enqueue(t.db, { siteId: otherSiteId, type: "demo", payload: {} });

    const all = await app.inject({ method: "GET", url: "/api/jobs" });
    expect(all.statusCode).toBe(200);
    expect(all.json().jobs.map((j: { id: string }) => j.id)).toEqual([b.id, a.id]);
    expect(all.body).not.toContain("top-secret-payload");
    expect(all.body).not.toContain("payload");

    const filtered = await app.inject({
      method: "GET",
      url: `/api/jobs?subject_type=article&subject_id=${subjectId}&status=queued&limit=5`,
    });
    expect(filtered.json().jobs).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/api/jobs?limit=500" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/jobs?status=bogus" })).statusCode).toBe(
      400,
    );
  });

  it("returns 404 for a job of another site and for unknown ids", async () => {
    const foreign = await enqueue(t.db, { siteId: otherSiteId, type: "demo", payload: {} });
    for (const [method, path] of [
      ["GET", ""],
      ["POST", "/cancel"],
      ["POST", "/retry"],
    ] as const) {
      const res = await app.inject({ method, url: `/api/jobs/${foreign.id}${path}` });
      expect(res.statusCode).toBe(404);
    }
    const unknown = await app.inject({ method: "GET", url: `/api/jobs/${crypto.randomUUID()}` });
    expect(unknown.statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/jobs/not-a-uuid" })).statusCode).toBe(400);
  });

  it("cancels and retries", async () => {
    const job = await enqueue(t.db, { siteId: t.siteId, type: "demo", payload: { p: 1 } });
    expect(
      (await app.inject({ method: "POST", url: `/api/jobs/${job.id}/retry` })).statusCode,
    ).toBe(409);
    const cancelled = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/cancel` });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ status: "cancelled", type: "demo", max_attempts: 3 });
    expect(
      (await app.inject({ method: "POST", url: `/api/jobs/${job.id}/cancel` })).statusCode,
    ).toBe(409);
    const retried = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/retry` });
    expect(retried.json()).toMatchObject({ status: "queued", attempts: 0 });
    expect(retried.body).not.toContain('"payload"');
  });

  it("shows step names and the error but not step details", async () => {
    const job = await enqueue(t.db, {
      siteId: t.siteId,
      type: "demo",
      payload: {},
      maxAttempts: 1,
    });
    await claimNext(t.db, "w");
    await t.db.update(jobs).set({
      steps: [
        {
          name: "draft",
          status: "succeeded",
          started_at: null,
          finished_at: null,
          detail: "ARTICLE-BODY",
        },
      ],
    });
    await fail(t.db, job.id, "w", { message: "nope", step: "draft" }, { retryable: false });
    const res = await app.inject({ method: "GET", url: `/api/jobs/${job.id}` });
    const body = res.json();
    expect(body.steps).toEqual([
      { name: "draft", status: "succeeded", started_at: null, finished_at: null },
    ]);
    expect(body.error).toMatchObject({ message: "nope", step: "draft", retryable: false });
    expect(res.body).not.toContain("ARTICLE-BODY");
  });
});
