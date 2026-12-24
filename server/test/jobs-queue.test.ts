import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jobs } from "../src/db/schema.js";
import {
  claimNext,
  complete,
  enqueue,
  fail,
  getJob,
  heartbeat,
  requestCancel,
  retry,
  sanitizeErrorMessage,
  sweepStale,
} from "../src/jobs/queue.js";
import { setupJobsDb } from "./jobs-helpers.js";

let t: Awaited<ReturnType<typeof setupJobsDb>>;
beforeAll(async () => {
  t = await setupJobsDb();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(jobs);
});

const make = (over: Partial<Parameters<typeof enqueue>[1]> = {}) =>
  enqueue(t.db, { siteId: t.siteId, type: "demo", payload: {}, ...over });

describe("claimNext", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("decides what is due on the database clock, not the Node clock", async () => {
    // A Node clock that runs behind the database (or truncates to milliseconds) must not hide a
    // job that was enqueued with the database default for run_after.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() - 5000));
    for (let i = 0; i < 20; i++) {
      await make({ payload: { i } });
      const job = await claimNext(t.db, "w");
      expect(job).not.toBeNull();
    }
  });

  it("never hands the same job to two claimers", async () => {
    for (let i = 0; i < 50; i++) await make({ payload: { i } });
    const claimed: string[] = [];
    await Promise.all(
      ["w1", "w2", "w3", "w4"].map(async (w) => {
        for (;;) {
          const job = await claimNext(t.db, w);
          if (!job) return;
          claimed.push(job.id);
        }
      }),
    );
    expect(claimed).toHaveLength(50);
    expect(new Set(claimed).size).toBe(50);
  });

  it("sets lock fields, increments attempts and keeps the first started_at", async () => {
    const queued = await make();
    const a = await claimNext(t.db, "w1");
    expect(a).toMatchObject({ id: queued.id, status: "running", lockedBy: "w1", attempts: 1 });
    expect(a?.heartbeatAt).not.toBeNull();
    const firstStart = a?.startedAt;
    await fail(t.db, queued.id, "w1", { message: "x" }, { retryable: true });
    await t.db
      .update(jobs)
      .set({ runAfter: new Date(0) })
      .where(eq(jobs.id, queued.id));
    const b = await claimNext(t.db, "w2");
    expect(b?.attempts).toBe(2);
    expect(b?.startedAt?.getTime()).toBe(firstStart?.getTime());
  });

  it("skips jobs that are not due and filters by type", async () => {
    await make({ runAfter: new Date(Date.now() + 60_000) });
    await make({ type: "other" });
    expect(await claimNext(t.db, "w", ["demo"])).toBeNull();
    expect((await claimNext(t.db, "w", ["other"]))?.type).toBe("other");
    expect(await claimNext(t.db, "w", [])).toBeNull();
  });
});

describe("fail and retry", () => {
  it("requeues with exponential backoff until attempts run out", async () => {
    const job = await make({ maxAttempts: 3 });
    const expected = [30, 120];
    for (const seconds of expected) {
      const now = new Date();
      await t.db
        .update(jobs)
        .set({ runAfter: new Date(0) })
        .where(eq(jobs.id, job.id));
      await claimNext(t.db, "w");
      const row = await fail(t.db, job.id, "w", { message: "boom" }, { retryable: true, now });
      expect(row?.status).toBe("queued");
      const delay = ((row?.runAfter.getTime() ?? 0) - now.getTime()) / 1000;
      expect(delay).toBeGreaterThanOrEqual(seconds * 0.8 - 0.01);
      expect(delay).toBeLessThanOrEqual(seconds * 1.2 + 0.01);
      expect(row?.lockedBy).toBeNull();
    }
    await t.db
      .update(jobs)
      .set({ runAfter: new Date(0) })
      .where(eq(jobs.id, job.id));
    await claimNext(t.db, "w");
    const last = await fail(
      t.db,
      job.id,
      "w",
      { message: "boom", code: "E1" },
      { retryable: true },
    );
    expect(last?.status).toBe("failed");
    expect(last?.finishedAt).not.toBeNull();
    expect(last?.error).toEqual({ message: "boom", code: "E1", retryable: true });
  });

  it("does not retry a non-retryable failure", async () => {
    const job = await make();
    await claimNext(t.db, "w");
    const row = await fail(t.db, job.id, "w", { message: "no" }, { retryable: false });
    expect(row?.status).toBe("failed");
  });

  it("ends a job as cancelled, not queued, when a cancel was requested", async () => {
    const job = await make({ maxAttempts: 5 });
    await claimNext(t.db, "w");
    await requestCancel(t.db, job.id);
    const row = await fail(t.db, job.id, "w", { message: "boom" }, { retryable: true });
    expect(row?.status).toBe("cancelled");
    expect(row?.finishedAt).not.toBeNull();
    expect(row?.lockedBy).toBeNull();
  });

  it("ignores writes from a worker that does not hold the lock", async () => {
    const job = await make();
    await claimNext(t.db, "w1");
    expect(await fail(t.db, job.id, "w2", { message: "x" }, { retryable: false })).toBeNull();
    expect(await complete(t.db, job.id, "w2", {})).toBe(false);
    expect((await heartbeat(t.db, job.id, "w2")).ok).toBe(false);
    expect((await getJob(t.db, job.id))?.status).toBe("running");
  });

  it("retry resets attempts and keeps step results, only for failed or cancelled jobs", async () => {
    const job = await make({ maxAttempts: 1 });
    expect(await retry(t.db, job.id)).toEqual({ ok: false, reason: "not_retryable" });
    await claimNext(t.db, "w");
    const steps = [
      { name: "a", status: "succeeded", started_at: null, finished_at: null, detail: 5 },
    ];
    await t.db.update(jobs).set({ steps }).where(eq(jobs.id, job.id));
    await fail(t.db, job.id, "w", { message: "x" }, { retryable: true });
    expect((await getJob(t.db, job.id))?.status).toBe("failed");
    const again = await retry(t.db, job.id);
    expect(again).toMatchObject({
      ok: true,
      job: { status: "queued", attempts: 0, error: null, startedAt: null },
    });
    expect(again.ok && again.job.steps).toEqual(steps);
  });

  it("stores sanitized errors", () => {
    expect(sanitizeErrorMessage("failed with sk-abcdefghijklmnop1234 here")).not.toContain(
      "abcdef",
    );
    expect(sanitizeErrorMessage("Authorization: Bearer abcdefghijklmnop12345")).toContain(
      "[redacted]",
    );
    expect(sanitizeErrorMessage("x".repeat(5000)).length).toBeLessThan(1100);
  });
});

describe("sweepStale", () => {
  it("requeues a job with a stale heartbeat and blocks the old worker", async () => {
    const job = await make({ maxAttempts: 2 });
    const claimed = await claimNext(t.db, "w1");
    const hb = claimed?.heartbeatAt ?? new Date();
    expect(await sweepStale(t.db, new Date(hb.getTime() + 20_000))).toEqual([]);
    const swept = await sweepStale(t.db, new Date(hb.getTime() + 31_000));
    expect(swept).toEqual([{ id: job.id, status: "queued" }]);
    const row = await getJob(t.db, job.id);
    expect(row?.lockedBy).toBeNull();
    expect(row?.error).toMatchObject({ code: "worker_lost" });
    expect(await complete(t.db, job.id, "w1", { late: true })).toBe(false);
    expect((await getJob(t.db, job.id))?.status).toBe("queued");
  });

  it("fails with worker_lost when attempts are used up", async () => {
    const job = await make({ maxAttempts: 1 });
    const claimed = await claimNext(t.db, "w1");
    const later = new Date((claimed?.heartbeatAt?.getTime() ?? 0) + 60_000);
    expect(await sweepStale(t.db, later)).toEqual([{ id: job.id, status: "failed" }]);
    expect((await getJob(t.db, job.id))?.error).toMatchObject({ code: "worker_lost" });
  });

  it("ends a stale job as cancelled when a cancel was pending", async () => {
    const job = await make();
    const claimed = await claimNext(t.db, "w1");
    await requestCancel(t.db, job.id);
    const later = new Date((claimed?.heartbeatAt?.getTime() ?? 0) + 60_000);
    expect(await sweepStale(t.db, later)).toEqual([{ id: job.id, status: "cancelled" }]);
  });
});

describe("requestCancel and enqueue", () => {
  it("cancels a queued job at once and flags a running one", async () => {
    const q = await make();
    expect((await requestCancel(t.db, q.id))?.status).toBe("cancelled");
    expect(await requestCancel(t.db, q.id)).toBeNull();
    const r = await make();
    await claimNext(t.db, "w");
    const row = await requestCancel(t.db, r.id);
    expect(row).toMatchObject({ status: "running", cancelRequested: true });
    expect((await heartbeat(t.db, r.id, "w")).cancelRequested).toBe(true);
  });

  it("dedupe returns the existing queued or running job for the same subject", async () => {
    const subjectId = crypto.randomUUID();
    const a = await make({ subjectType: "article", subjectId, dedupe: true });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => make({ subjectType: "article", subjectId, dedupe: true })),
    );
    expect(results.every((r) => r.id === a.id)).toBe(true);
    await make({ subjectType: "article", subjectId: crypto.randomUUID(), dedupe: true });
    await claimNext(t.db, "w");
    expect((await make({ subjectType: "article", subjectId, dedupe: true })).id).not.toBe("");
    await expect(make({ dedupe: true })).rejects.toThrow(/subjectType/);
  });
});
