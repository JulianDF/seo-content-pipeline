import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jobs } from "../src/db/schema.js";
import { enqueue, getJob, requestCancel } from "../src/jobs/queue.js";
import { registerHandler, resetHandlers } from "../src/jobs/runner.js";
import { createWorker } from "../src/jobs/worker.js";
import { setupJobsDb, silentLog, until } from "./jobs-helpers.js";

let t: Awaited<ReturnType<typeof setupJobsDb>>;
beforeAll(async () => {
  t = await setupJobsDb();
});
afterAll(async () => {
  await t.cleanup();
});
afterEach(async () => {
  resetHandlers();
  await t.db.delete(jobs);
});

/** A promise the test resolves by hand, so no step depends on how long anything takes. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => {
    open = r;
  });
  return { opened, open };
}

const newWorker = (over: Partial<Parameters<typeof createWorker>[0]> = {}) =>
  createWorker({
    db: t.db,
    workerId: "test-worker",
    concurrency: 2,
    pollMs: 20,
    log: silentLog,
    heartbeatIntervalMs: 20,
    sweepIntervalMs: 50,
    shutdownGraceMs: 150,
    abortGraceMs: 200,
    ...over,
  });

describe("worker", () => {
  it("processes jobs with bounded concurrency", async () => {
    let active = 0;
    let peak = 0;
    // Every handler waits until the test opens the gate, so the first two are certainly running
    // at the same time however slowly the machine claims jobs.
    const g = gate();
    registerHandler("demo", {
      payloadSchema: z.object({}),
      handler: async () => {
        active++;
        peak = Math.max(peak, active);
        await g.opened;
        active--;
      },
    });
    for (let i = 0; i < 6; i++)
      await enqueue(t.db, { siteId: t.siteId, type: "demo", payload: {} });
    const w = newWorker();
    await w.start();
    await until(async () => active === 2);
    expect(w.running).toBe(2);
    g.open();
    await until(async () =>
      (await t.db.select().from(jobs)).every((j) => j.status === "succeeded"),
    );
    await w.stop();
    expect(peak).toBe(2);
  });

  it("picks up a job that crashed on a dead worker, via the start-up sweep", async () => {
    registerHandler("demo", { payloadSchema: z.object({}), handler: async () => "ok" });
    const job = await enqueue(t.db, { siteId: t.siteId, type: "demo", payload: {} });
    await t.db
      .update(jobs)
      .set({
        status: "running",
        attempts: 1,
        lockedBy: "dead#1",
        lockedAt: new Date(Date.now() - 600_000),
        heartbeatAt: new Date(Date.now() - 600_000),
      })
      .where((await import("drizzle-orm")).eq(jobs.id, job.id));
    const w = newWorker();
    await w.start();
    await until(async () => (await getJob(t.db, job.id))?.status === "succeeded");
    await w.stop();
  });

  it("claims only job types it has a handler for", async () => {
    registerHandler("known", { payloadSchema: z.object({}), handler: async () => "ok" });
    // The unregistered job is older, so a claim that ignored the type filter would take it first.
    const other = await enqueue(t.db, { siteId: t.siteId, type: "unregistered", payload: {} });
    const known = await enqueue(t.db, { siteId: t.siteId, type: "known", payload: {} });
    const w = newWorker();
    await w.start();
    await until(async () => (await getJob(t.db, known.id))?.status === "succeeded");
    await w.stop();
    expect(await getJob(t.db, other.id)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("claims nothing when no handlers are registered", async () => {
    const job = await enqueue(t.db, { siteId: t.siteId, type: "anything", payload: {} });
    const w = newWorker();
    // start() begins the first claim round before it returns, and stop() waits for that round to
    // end, so at least one full claim attempt has run when stop() resolves.
    await w.start();
    await w.stop();
    expect(await getJob(t.db, job.id)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("cancels a running job through the heartbeat", async () => {
    registerHandler("slow", {
      payloadSchema: z.object({}),
      handler: (ctx) =>
        new Promise((_, reject) =>
          ctx.signal.addEventListener("abort", () => reject(new Error("a"))),
        ),
    });
    const job = await enqueue(t.db, { siteId: t.siteId, type: "slow", payload: {} });
    const w = newWorker();
    await w.start();
    await until(async () => (await getJob(t.db, job.id))?.status === "running");
    await requestCancel(t.db, job.id);
    await until(async () => (await getJob(t.db, job.id))?.status === "cancelled");
    await w.stop();
  });

  it("stop() waits for jobs that finish within the grace period", async () => {
    const g = gate();
    let started = false;
    registerHandler("demo", {
      payloadSchema: z.object({}),
      handler: async () => {
        started = true;
        await g.opened;
        return "done";
      },
    });
    const job = await enqueue(t.db, { siteId: t.siteId, type: "demo", payload: {} });
    // A grace period far longer than the job needs: the job finishes when the gate opens, and the
    // result write must not race a short timer on a busy machine.
    const w = newWorker({ shutdownGraceMs: 60_000 });
    await w.start();
    await until(async () => started);
    const stopped = w.stop();
    g.open();
    await stopped;
    expect((await getJob(t.db, job.id))?.status).toBe("succeeded");
  });

  it("stop() releases a long running job without consuming an attempt", async () => {
    registerHandler("slow", {
      payloadSchema: z.object({}),
      handler: (ctx) =>
        new Promise((_, reject) =>
          ctx.signal.addEventListener("abort", () => reject(new Error("a"))),
        ),
    });
    const job = await enqueue(t.db, { siteId: t.siteId, type: "slow", payload: {} });
    const w = newWorker();
    await w.start();
    await until(async () => (await getJob(t.db, job.id))?.status === "running");
    await w.stop();
    const row = await getJob(t.db, job.id);
    expect(row).toMatchObject({ status: "queued", attempts: 0, lockedBy: null });
    expect(w.running).toBe(0);
  });
});
