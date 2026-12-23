import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jobs } from "../src/db/schema.js";
import { claimNext, enqueue, getJob, requestCancel, retry } from "../src/jobs/queue.js";
import { PermanentJobError, registerHandler, resetHandlers, runJob } from "../src/jobs/runner.js";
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

const deps = (over: Record<string, unknown> = {}) => ({
  db: t.db,
  log: silentLog,
  lockId: "w#1",
  heartbeatIntervalMs: 20,
  abortGraceMs: 200,
  ...over,
});

async function enqueueAndClaim(
  type: string,
  payload: Record<string, unknown> = {},
  maxAttempts = 3,
) {
  const queued = await enqueue(t.db, { siteId: t.siteId, type, payload, maxAttempts });
  await t.db
    .update(jobs)
    .set({ runAfter: new Date(0) })
    .where(eq(jobs.id, queued.id));
  const job = await claimNext(t.db, "w#1");
  if (!job) throw new Error("expected a claimable job");
  return job;
}

describe("runJob", () => {
  it("runs a handler, records steps and stores the result", async () => {
    registerHandler("demo", {
      payloadSchema: z.object({ n: z.number() }),
      handler: async (ctx) => {
        const a = await ctx.step("double", async () => ctx.payload.n * 2);
        await ctx.step("noop", async () => undefined);
        return { a };
      },
    });
    const job = await enqueueAndClaim("demo", { n: 4 });
    expect(await runJob(deps(), job)).toBe("succeeded");
    const row = await getJob(t.db, job.id);
    expect(row).toMatchObject({ status: "succeeded", result: { a: 8 }, currentStep: null });
    expect(row?.steps.map((s) => [s.name, s.status, s.detail])).toEqual([
      ["double", "succeeded", 8],
      ["noop", "succeeded", null],
    ]);
  });

  it("fails permanently on an unknown type", async () => {
    const job = await enqueueAndClaim("nope");
    expect(await runJob(deps(), job)).toBe("failed");
    expect((await getJob(t.db, job.id))?.error).toMatchObject({
      code: "unknown_job_type",
      retryable: false,
    });
  });

  it("fails permanently on an invalid payload without calling the handler", async () => {
    let calls = 0;
    registerHandler("demo", {
      payloadSchema: z.object({ n: z.number() }),
      handler: async () => {
        calls++;
      },
    });
    const job = await enqueueAndClaim("demo", { n: "secret-text" });
    expect(await runJob(deps(), job)).toBe("failed");
    const row = await getJob(t.db, job.id);
    expect(calls).toBe(0);
    expect(row?.status).toBe("failed");
    expect(row?.error).toMatchObject({ code: "invalid_payload" });
    expect(JSON.stringify(row?.error)).not.toContain("secret-text");
  });

  it("does not retry a PermanentJobError but retries other errors", async () => {
    registerHandler("perm", {
      payloadSchema: z.object({}),
      handler: async () => {
        throw new PermanentJobError("bad input", "bad_input");
      },
    });
    registerHandler("flaky", {
      payloadSchema: z.object({}),
      handler: async (ctx) => {
        await ctx.step("call", async () => {
          throw new Error("network down");
        });
      },
    });
    const perm = await enqueueAndClaim("perm");
    expect(await runJob(deps(), perm)).toBe("failed");
    expect((await getJob(t.db, perm.id))?.error).toMatchObject({
      code: "bad_input",
      retryable: false,
    });

    const flaky = await enqueueAndClaim("flaky");
    expect(await runJob(deps(), flaky)).toBe("retrying");
    const row = await getJob(t.db, flaky.id);
    expect(row?.status).toBe("queued");
    expect(row?.error).toMatchObject({ message: "network down", step: "call", retryable: true });
    expect(row?.steps[0]?.status).toBe("failed");
    expect(JSON.stringify(row?.error)).not.toContain("at ");
  });

  it("does not run a succeeded step again when the job is retried", async () => {
    let expensive = 0;
    let second = 0;
    registerHandler("demo", {
      payloadSchema: z.object({}),
      handler: async (ctx) => {
        const v = await ctx.step("expensive", async () => {
          expensive++;
          return { text: "paid result" };
        });
        await ctx.step("second", async () => {
          second++;
          if (second === 1) throw new Error("transient");
          return v.text;
        });
        return v;
      },
    });
    const job = await enqueueAndClaim("demo", {}, 1);
    expect(await runJob(deps(), job)).toBe("failed");
    expect((await getJob(t.db, job.id))?.status).toBe("failed");
    await retry(t.db, job.id);
    const again = await claimNext(t.db, "w#1");
    if (!again) throw new Error("expected job");
    expect(await runJob(deps(), again)).toBe("succeeded");
    expect(expensive).toBe(1);
    expect(second).toBe(2);
    expect((await getJob(t.db, job.id))?.result).toEqual({ text: "paid result" });
  });

  it("aborts a running job when cancel is requested", async () => {
    let sawAbort = false;
    registerHandler("slow", {
      payloadSchema: z.object({}),
      handler: async (ctx) => {
        await ctx.step(
          "wait",
          () =>
            new Promise((_, reject) => {
              ctx.signal.addEventListener("abort", () => {
                sawAbort = true;
                reject(new Error("aborted"));
              });
            }),
        );
      },
    });
    const job = await enqueueAndClaim("slow");
    const run = runJob(deps(), job);
    await until(async () => (await getJob(t.db, job.id))?.currentStep === "wait");
    await requestCancel(t.db, job.id);
    expect(await run).toBe("cancelled");
    expect(sawAbort).toBe(true);
    expect(await getJob(t.db, job.id)).toMatchObject({ status: "cancelled", lockedBy: null });
  });

  it("stops before the next step after a cancel, even if the handler ignores the signal", async () => {
    let secondRan = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    registerHandler("two-steps", {
      payloadSchema: z.object({}),
      handler: async (ctx) => {
        await ctx.step("first", () => gate);
        await ctx.step("second", async () => {
          secondRan = true;
        });
      },
    });
    const job = await enqueueAndClaim("two-steps");
    const run = runJob(deps(), job);
    await until(async () => (await getJob(t.db, job.id))?.currentStep === "first");
    await requestCancel(t.db, job.id);
    await new Promise((r) => setTimeout(r, 100));
    release();
    expect(await run).toBe("cancelled");
    expect(secondRan).toBe(false);
  });

  it("checkpoint throws once an abort is pending", async () => {
    let threw = false;
    registerHandler("cp", {
      payloadSchema: z.object({}),
      handler: async (ctx) => {
        ctx.checkpoint();
        await new Promise((r) => setTimeout(r, 150));
        try {
          ctx.checkpoint();
        } catch {
          threw = true;
          throw new Error("stopped");
        }
      },
    });
    const job = await enqueueAndClaim("cp");
    const run = runJob(deps(), job);
    await until(async () => (await getJob(t.db, job.id)) !== undefined);
    await requestCancel(t.db, job.id);
    expect(await run).toBe("cancelled");
    expect(threw).toBe(true);
  });

  it("does not retry an error that carries retryable === false", async () => {
    registerHandler("marked", {
      payloadSchema: z.object({}),
      handler: async () => {
        throw Object.assign(new Error("limit reached"), { retryable: false });
      },
    });
    const job = await enqueueAndClaim("marked", {}, 3);
    expect(await runJob(deps(), job)).toBe("failed");
  });

  it("fails with a retryable timeout code when the time limit passes", async () => {
    registerHandler("slow", {
      payloadSchema: z.object({}),
      handler: async (ctx) =>
        new Promise((_, reject) =>
          ctx.signal.addEventListener("abort", () => reject(new Error("x"))),
        ),
    });
    const job = await enqueueAndClaim("slow");
    await t.db.update(jobs).set({ timeoutSeconds: 0 }).where(eq(jobs.id, job.id));
    const fresh = await getJob(t.db, job.id);
    if (!fresh) throw new Error("missing");
    expect(await runJob(deps(), fresh)).toBe("retrying");
    expect((await getJob(t.db, job.id))?.error).toMatchObject({ code: "timeout", retryable: true });
  });

  it("gives up on a handler that ignores the abort signal", async () => {
    registerHandler("stubborn", {
      payloadSchema: z.object({}),
      handler: () => new Promise(() => undefined),
    });
    const job = await enqueueAndClaim("stubborn");
    await t.db.update(jobs).set({ timeoutSeconds: 0 }).where(eq(jobs.id, job.id));
    const fresh = await getJob(t.db, job.id);
    if (!fresh) throw new Error("missing");
    // Not requeued: the abandoned handler may still be running, so a retry could run twice.
    expect(await runJob(deps({ abortGraceMs: 50 }), fresh)).toBe("failed");
    expect(await getJob(t.db, job.id)).toMatchObject({
      status: "failed",
      error: { code: "handler_unresponsive", retryable: false },
    });
  });

  it("ends as cancelled, not retrying, when the handler fails after a cancel request", async () => {
    registerHandler("late", {
      payloadSchema: z.object({}),
      handler: async (ctx) => {
        await requestCancel(t.db, ctx.job.id);
        throw new Error("boom");
      },
    });
    const job = await enqueueAndClaim("late");
    expect(await runJob(deps(), job)).toBe("cancelled");
    expect((await getJob(t.db, job.id))?.status).toBe("cancelled");
  });

  describe("step results", () => {
    class Thing {
      x = 1;
    }
    const bad: [string, () => unknown][] = [
      ["Uint8Array", () => new Uint8Array([1, 2])],
      ["Buffer", () => Buffer.from("x")],
      ["Date", () => new Date()],
      ["Map", () => new Map([["a", 1]])],
      ["class instance", () => ({ nested: new Thing() })],
      ["undefined in array", () => [1, undefined, 3]],
      ["function", () => ({ f: () => 1 })],
      ["NaN", () => ({ n: Number.NaN })],
      ["too large", () => "x".repeat(300 * 1024)],
    ];
    it.each(bad)("rejects %s with a permanent error naming the step", async (_name, make) => {
      registerHandler("shape", {
        payloadSchema: z.object({}),
        handler: (ctx) => ctx.step("render-output", async () => make()),
      });
      const job = await enqueueAndClaim("shape");
      expect(await runJob(deps(), job)).toBe("failed");
      const row = await getJob(t.db, job.id);
      expect(row?.error).toMatchObject({
        code: "step_result",
        step: "render-output",
        retryable: false,
      });
      expect(JSON.stringify(row?.error)).toContain("render-output");
    });

    it("stores plain nested JSON and undefined as null", async () => {
      registerHandler("shape", {
        payloadSchema: z.object({}),
        handler: async (ctx) => {
          await ctx.step("a", async () => ({
            list: [1, "two", null, { ok: true }],
            skip: undefined,
          }));
          await ctx.step("b", async () => undefined);
        },
      });
      const job = await enqueueAndClaim("shape");
      expect(await runJob(deps(), job)).toBe("succeeded");
      const row = await getJob(t.db, job.id);
      expect(row?.steps.map((s) => s.detail)).toEqual([
        { list: [1, "two", null, { ok: true }] },
        null,
      ]);
    });
  });

  it("discards the run when the lock was lost", async () => {
    registerHandler("demo", {
      payloadSchema: z.object({}),
      handler: async (ctx) => {
        await ctx.step("a", async () => {
          await t.db
            .update(jobs)
            .set({ status: "queued", lockedBy: null })
            .where(eq(jobs.id, ctx.job.id));
        });
        return "done";
      },
    });
    const job = await enqueueAndClaim("demo");
    expect(await runJob(deps(), job)).toBe("lock_lost");
    expect((await getJob(t.db, job.id))?.status).toBe("queued");
  });
});
