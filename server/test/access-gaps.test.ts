import { randomUUID } from "node:crypto";
import { canControlJob, EDITOR_JOB_TYPES } from "@scp/shared";
import { and, eq } from "drizzle-orm";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connections, events, jobs } from "../src/db/schema.js";
import { enqueue, type JobRow, retry } from "../src/jobs/queue.js";
import { getConnection } from "../src/lib/connections.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(jobs);
  await t.db.delete(events);
  await t.db.delete(connections);
});

type JobInput = Partial<Pick<JobRow, "status" | "subjectType" | "subjectId">>;
async function insertJob(type: string, input: JobInput = {}): Promise<JobRow> {
  const [row] = await t.db
    .insert(jobs)
    .values({ siteId: t.siteId, type, payload: {}, status: "failed", ...input })
    .returning();
  if (!row) throw new Error("job insert failed");
  return row;
}
const statusOf = async (id: string) =>
  (await t.db.select().from(jobs).where(eq(jobs.id, id)))[0]?.status;
const act = (as: "admin" | "editor" | "anon", id: string, action: "cancel" | "retry") =>
  t.request(as, "POST", `/api/jobs/${id}/${action}`);

describe("CSRF check and the raw URL", () => {
  const send = (url: string, headers: Record<string, string>, method: InjectOptions["method"]) =>
    t.inject("admin", {
      method,
      url,
      headers: { "content-type": "application/json", ...headers },
      payload: "{}",
    });

  it.each([
    ["a foreign origin", { origin: "https://evil.test" }],
    ["a same-site page", { "sec-fetch-site": "same-site" }],
    ["a form content type", { "content-type": "text/plain" }],
  ])("refuses an encoded path from %s", async (_name, headers) => {
    const job = await insertJob("article.write", { status: "queued" });
    for (const base of ["/api", "/%61pi", "/%61%70%69"]) {
      const res = await send(`${base}/jobs/${job.id}/cancel`, headers, "POST");
      expect([base, res.statusCode, res.json()]).toEqual([base, 403, { error: "bad_origin" }]);
    }
    const del = await send("/%61pi/notifications/email", headers, "DELETE");
    expect(del.json()).toEqual({ error: "bad_origin" });
    expect(await statusOf(job.id)).toBe("queued");
  });

  it("still serves the app's own requests and safe methods", async () => {
    const job = await insertJob("article.write", { status: "queued" });
    const own = { origin: new URL(t.config.baseUrl).origin, "sec-fetch-site": "same-origin" };
    expect((await send(`/%61pi/jobs/${job.id}/cancel`, own, "POST")).statusCode).toBe(200);
    const get = await t.inject("admin", {
      method: "GET",
      url: "/api/jobs",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(get.statusCode).toBe(200);
  });
});

describe("SMTP login and a changed server", () => {
  const { username, password, ...server } = {
    host: "smtp.example.com",
    port: 587,
    secure: "starttls",
    from: "pipeline@example.com",
    to: ["me@example.com"],
    username: "user",
    password: "hunter2-secret",
  };
  const put = (body: Record<string, unknown>) =>
    t.request("admin", "PUT", "/api/notifications/email", body);
  const stored = () => getConnection({ db: t.db, config: t.config }, t.siteId, "smtp");

  it.each([
    ["host", { host: "smtp.other.example" }],
    ["port", { port: 2525 }],
    ["encryption", { secure: "tls" }],
  ])("asks for the login again when the %s changes", async (_name, change) => {
    expect((await put({ ...server, username, password })).statusCode).toBe(200);
    const res = await put({ ...server, ...change });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: "password_required",
      message: expect.stringContaining("enter the username and password again"),
    });
    expect(res.body).not.toContain(password);
    expect((await stored())?.config).toMatchObject(server);
  });

  it("accepts a new login, or its removal, with the new server", async () => {
    await put({ ...server, username, password });
    const moved = { ...server, host: "smtp.other.example" };
    expect((await put({ ...moved, username, password: "new-secret" })).statusCode).toBe(200);
    expect((await stored())?.secret).toContain("new-secret");
    expect((await put({ ...server, username: "", password: "" })).statusCode).toBe(200);
    expect((await stored())?.secret).toBeNull();
    // Nothing is stored any more, so the server can change freely.
    expect((await put(moved)).statusCode).toBe(200);
  });

  it("keeps the login when only the case of the host or the other fields change", async () => {
    await put({ ...server, username, password });
    const res = await put({ ...server, host: "SMTP.Example.com", from: "other@example.com" });
    expect(res.statusCode).toBe(200);
    expect((await stored())?.secret).toContain(password);
  });
});

describe("who may cancel and retry a job", () => {
  const ADMIN_ONLY = [
    "wordpress.sync",
    "wordpress.import_media",
    "playbook.research",
    "playbook.sources",
    "voice.distill",
    "signals.rebuild",
    "learning.propose",
    "ideas.topup",
    "notifications.send",
    "no.such.type",
  ];

  it.each(ADMIN_ONLY)("%s needs an admin", async (type) => {
    const queued = await insertJob(type, { status: "queued" });
    const failed = await insertJob(type);
    for (const [id, action] of [
      [queued.id, "cancel"],
      [failed.id, "retry"],
    ] as const) {
      const res = await act("editor", id, action);
      expect([res.statusCode, res.json()]).toEqual([403, { error: "forbidden" }]);
      expect((await act("anon", id, action)).statusCode).toBe(401);
    }
    expect([await statusOf(queued.id), await statusOf(failed.id)]).toEqual(["queued", "failed"]);
    expect(await t.db.select().from(events)).toHaveLength(0);
    expect((await act("admin", queued.id, "cancel")).statusCode).toBe(200);
    expect((await act("admin", failed.id, "retry")).statusCode).toBe(200);
  });

  it.each(EDITOR_JOB_TYPES)("%s is open to editors, with an event", async (type) => {
    const job = await insertJob(type, { status: "queued" });
    expect((await act("editor", job.id, "cancel")).json()).toMatchObject({ status: "cancelled" });
    expect((await act("editor", job.id, "retry")).json()).toMatchObject({ status: "queued" });
    const rows = await t.db.select().from(events).where(eq(events.subjectId, job.id));
    expect(rows.map((e) => e.type).sort()).toEqual(["job.cancel_requested", "job.retried"]);
    for (const e of rows) {
      expect(e).toMatchObject({
        siteId: t.siteId,
        subjectType: "job",
        actorUserId: t.editor.userId,
        data: { job_type: type },
      });
    }
  });

  it("records nothing when nothing changed", async () => {
    const done = await insertJob("article.write", { status: "succeeded" });
    expect((await act("editor", done.id, "cancel")).json()).toEqual({ error: "not_cancellable" });
    expect((await act("editor", done.id, "retry")).json()).toEqual({ error: "not_retryable" });
    expect(await t.db.select().from(events)).toHaveLength(0);
  });

  it("gives nobody without a role control", () => {
    expect(canControlJob(undefined, "article.write")).toBe(false);
  });
});

describe("retry beside an active run", () => {
  const subject = () => ({ subjectType: "article", subjectId: randomUUID() });
  const running = {
    error: "already_running",
    message: "The same task is already waiting or running. Wait for it to finish.",
  };

  it.each(["queued", "running"] as const)("is refused while a job is %s", async (status) => {
    const s = subject();
    const failed = await insertJob("article.rewrite", s);
    const active = await insertJob("article.rewrite", { ...s, status });
    const res = await act("editor", failed.id, "retry");
    expect([res.statusCode, res.json()]).toEqual([409, running]);
    expect(await statusOf(failed.id)).toBe("failed");
    expect(await t.db.select().from(events)).toHaveLength(0);

    await t.db.update(jobs).set({ status: "succeeded" }).where(eq(jobs.id, active.id));
    expect((await act("editor", failed.id, "retry")).statusCode).toBe(200);
  });

  it("is not blocked by another subject or type", async () => {
    const s = subject();
    const failed = await insertJob("article.rewrite", s);
    await insertJob("article.rewrite", { ...subject(), status: "running" });
    await insertJob("wordpress.push", { ...s, status: "running" });
    expect((await act("editor", failed.id, "retry")).statusCode).toBe(200);
  });

  it("starts one of several parallel retries for the same subject", async () => {
    const s = subject();
    const failed = await Promise.all(
      Array.from({ length: 5 }, () => insertJob("article.rewrite", s)),
    );
    const res = await Promise.all(failed.map((j) => act("editor", j.id, "retry")));
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409]);
    const queued = await t.db.select().from(jobs).where(eq(jobs.status, "queued"));
    expect(queued).toHaveLength(1);
  });

  it("shares the lock with a start that is still open", async () => {
    const s = subject();
    const failed = await insertJob("article.rewrite", s);
    let retried: ReturnType<typeof retry> | undefined;
    await t.db.transaction(async (tx) => {
      const input = { siteId: t.siteId, type: "article.rewrite", payload: {}, ...s, dedupe: true };
      await enqueue(tx as unknown as typeof t.db, input);
      retried = retry(t.db, failed.id);
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(await retried).toEqual({ ok: false, reason: "already_running" });
  });

  it("applies the limit of image generation, also to parallel retries", async () => {
    const generate = "images.generate";
    await insertJob(generate, { status: "running" });
    await insertJob(generate, { status: "queued" });
    const failed = await Promise.all([insertJob(generate), insertJob(generate)]);
    const res = await Promise.all(failed.map((j) => act("editor", j.id, "retry")));
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 429]);
    const refused = res.find((r) => r.statusCode === 429);
    expect(refused?.json()).toMatchObject({ error: "too_many_generations", limit: 3 });
    const active = await t.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, generate), eq(jobs.status, "queued")));
    expect(active).toHaveLength(2);
  });
});
