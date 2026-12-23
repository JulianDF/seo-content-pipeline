import type { JobStep } from "@scp/shared";
import type { Logger } from "pino";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import {
  complete,
  type FailInput,
  fail,
  HEARTBEAT_INTERVAL_MS,
  heartbeat,
  type JobRow,
  markCancelled,
  release,
  saveSteps,
} from "./queue.js";
import { runInStep } from "./step-context.js";

/** Throw from a handler to fail the job without retrying. Any other error is retryable. */
export class PermanentJobError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "PermanentJobError";
    this.code = code;
  }
}

export type JobContext<P> = {
  job: JobRow;
  payload: P;
  siteId: string;
  db: Db;
  log: Logger;
  /** Aborts on cancel, timeout, worker shutdown or lost lock. Pass it to fetch and SDK calls. */
  signal: AbortSignal;
  /**
   * Throws the pending cancel, timeout, shutdown or lock-lost abort, if there is one. Every
   * `step` calls it first, so a cancelled job does not start its next (possibly paid) step.
   */
  checkpoint(): void;
  /**
   * Runs a named unit of work and records it in `jobs.steps`. Names must be unique within a
   * job. If the step already succeeded in an earlier attempt, its stored result is returned
   * and `fn` is not run again. Results must be JSON serialisable.
   */
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
};

export type JobHandler<P> = (ctx: JobContext<P>) => Promise<unknown>;

export type HandlerDefinition<P> = {
  payloadSchema: z.ZodType<P>;
  handler: JobHandler<P>;
};

type ContextBase = Omit<JobContext<unknown>, "payload">;
type Prepared =
  { ok: true; run: (base: ContextBase) => Promise<unknown> } | { ok: false; message: string };
type RegistryEntry = { prepare: (raw: unknown) => Prepared };

const registry = new Map<string, RegistryEntry>();

export function registerHandler<P>(type: string, def: HandlerDefinition<P>): void {
  if (registry.has(type)) throw new Error(`A handler for job type "${type}" is already registered`);
  registry.set(type, {
    prepare(raw) {
      const parsed = def.payloadSchema.safeParse(raw);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((i) => `${i.path.join(".") || "payload"}: ${i.message}`)
          .join("; ");
        return { ok: false, message };
      }
      const payload = parsed.data;
      return { ok: true, run: (base) => def.handler({ ...base, payload }) };
    },
  });
}

export function hasHandler(type: string): boolean {
  return registry.has(type);
}

export function registeredTypes(): string[] {
  return [...registry.keys()];
}

/** For tests only. */
export function resetHandlers(): void {
  registry.clear();
}

type AbortReason = "cancel" | "timeout" | "shutdown" | "lock_lost";

export type RunDeps = {
  db: Db;
  log: Logger;
  /** The lock owner string the job was claimed with. */
  lockId: string;
  heartbeatIntervalMs?: number;
  /** How long to wait for a handler to stop after it was aborted before giving up on it. */
  abortGraceMs?: number;
  /** Aborts when the worker is shutting down. Running jobs are released back to the queue. */
  shutdownSignal?: AbortSignal;
};

export type RunOutcome =
  "succeeded" | "failed" | "retrying" | "cancelled" | "released" | "lock_lost";

const MAX_TIMER_MS = 2_147_000_000;
const DEFAULT_ABORT_GRACE_MS = 30_000;

function toJson(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    throw new PermanentJobError(
      "A step returned a value that is not JSON serialisable",
      "step_result",
    );
  }
}

/** Largest serialised step result. Bigger or binary outputs belong in storage, referenced by id. */
export const MAX_STEP_RESULT_BYTES = 256 * 1024;

/** Returns where the first non-JSON value sits (for example "$.items[2]"), or null if all is plain JSON. */
function findNonJson(value: unknown, path: string, seen: Set<object>): string | null {
  if (value === null) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return null;
    case "number":
      return Number.isFinite(value) ? null : path;
    case "object":
      break;
    default:
      return path;
  }
  const obj = value as object;
  if (seen.has(obj)) return path;
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        if (!(i in obj) || obj[i] === undefined) return `${path}[${i}]`;
        const bad = findNonJson(obj[i], `${path}[${i}]`, seen);
        if (bad) return bad;
      }
      return null;
    }
    const proto = Object.getPrototypeOf(obj) as unknown;
    if (proto !== Object.prototype && proto !== null) return path;
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue; // dropped by JSON, like a missing key
      const bad = findNonJson(v, `${path}.${k}`, seen);
      if (bad) return bad;
    }
    return null;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Validates and clones a step result for `jobs.steps`. Only plain JSON data is stored: no
 * Uint8Array, Buffer, Date, Map, class instances, functions or undefined array items. A step
 * returning undefined is stored as null. Large or binary outputs must be stored elsewhere
 * (for example in the media folder) and the step should return their id.
 */
function toStepJson(stepName: string, value: unknown): unknown {
  if (value === undefined) return null;
  const bad = findNonJson(value, "$", new Set());
  if (bad) {
    throw new PermanentJobError(
      `Step "${stepName}" returned a value that is not plain JSON data (at ${bad}). Store large or binary output elsewhere and return its id.`,
      "step_result",
    );
  }
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, "utf8") > MAX_STEP_RESULT_BYTES) {
    throw new PermanentJobError(
      `Step "${stepName}" returned more than ${MAX_STEP_RESULT_BYTES / 1024} KB. Store large output elsewhere and return its id.`,
      "step_result",
    );
  }
  return JSON.parse(text) as unknown;
}

/** Errors from other layers can opt out of retries with a `retryable === false` property. */
function isMarkedPermanent(err: unknown): boolean {
  return (
    typeof err === "object" && err !== null && (err as { retryable?: unknown }).retryable === false
  );
}

function errorCode(err: unknown): string | undefined {
  if (err instanceof PermanentJobError) return err.code;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(code) ? code : undefined;
}

/** Executes one claimed job to a terminal or requeued state. Never throws for job failures. */
export async function runJob(deps: RunDeps, job: JobRow): Promise<RunOutcome> {
  const { db, lockId } = deps;
  const log = deps.log.child({ jobId: job.id, jobType: job.type });
  const heartbeatMs = deps.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const graceMs = deps.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;

  const failPermanent = async (message: string, code: string): Promise<RunOutcome> => {
    const row = await fail(db, job.id, lockId, { message, code }, { retryable: false });
    if (!row) {
      log.warn("lost the lock before recording a failure");
      return "lock_lost";
    }
    log.error({ code }, message);
    return "failed";
  };

  const entry = registry.get(job.type);
  if (!entry) {
    return failPermanent(`No handler is registered for job type "${job.type}"`, "unknown_job_type");
  }
  const prepared = entry.prepare(job.payload);
  if (!prepared.ok) {
    return failPermanent(`Invalid job payload: ${prepared.message}`, "invalid_payload");
  }

  const controller = new AbortController();
  const state: { reason: AbortReason | null } = { reason: null };
  const abort = (reason: AbortReason) => {
    if (state.reason) return;
    state.reason = reason;
    controller.abort(new Error(`job aborted: ${reason}`));
  };

  const onShutdown = () => abort("shutdown");
  if (deps.shutdownSignal) {
    if (deps.shutdownSignal.aborted) abort("shutdown");
    else deps.shutdownSignal.addEventListener("abort", onShutdown, { once: true });
  }
  if (job.cancelRequested) abort("cancel");

  const timeoutTimer = setTimeout(
    () => abort("timeout"),
    Math.min(job.timeoutSeconds * 1000, MAX_TIMER_MS),
  );
  let heartbeatBusy = false;
  const heartbeatTimer = setInterval(() => {
    if (heartbeatBusy) return;
    heartbeatBusy = true;
    heartbeat(db, job.id, lockId)
      .then((hb) => {
        if (!hb.ok) abort("lock_lost");
        else if (hb.cancelRequested) abort("cancel");
      })
      .catch((err: unknown) => log.warn({ err }, "heartbeat failed"))
      .finally(() => {
        heartbeatBusy = false;
      });
  }, heartbeatMs);

  // Step bookkeeping. Writes are chained so they reach the database in order.
  const steps: JobStep[] = job.steps.map((s) => ({ ...s }));
  const stepOfError = new WeakMap<object, string>();
  let writeChain: Promise<unknown> = Promise.resolve();
  const persist = (currentStep: string | null): Promise<void> => {
    const snapshot = steps.map((s) => ({ ...s }));
    const write = writeChain.then(async () => {
      const ok = await saveSteps(db, job.id, lockId, snapshot, currentStep);
      if (!ok) {
        abort("lock_lost");
        throw new Error("Lost the job lock while saving step progress");
      }
    });
    writeChain = write.catch(() => undefined);
    return write;
  };

  const checkpoint = (): void => {
    if (controller.signal.aborted) throw controller.signal.reason;
  };

  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    checkpoint();
    const existing = steps.find((s) => s.name === name);
    if (existing && existing.status === "succeeded") {
      log.debug({ step: name }, "step already succeeded, reusing stored result");
      return (existing.detail ?? null) as T;
    }
    const entryStep: JobStep = {
      name,
      status: "running",
      started_at: new Date().toISOString(),
      finished_at: null,
    };
    const index = existing ? steps.indexOf(existing) : -1;
    if (index >= 0) steps[index] = entryStep;
    else steps.push(entryStep);
    await persist(name);
    try {
      const value = await runInStep(name, fn);
      entryStep.detail = toStepJson(name, value);
      entryStep.status = "succeeded";
      entryStep.finished_at = new Date().toISOString();
      await persist(name);
      return value;
    } catch (err) {
      entryStep.status = "failed";
      entryStep.finished_at = new Date().toISOString();
      if (typeof err === "object" && err !== null) stepOfError.set(err, name);
      await persist(name).catch(() => undefined);
      throw err;
    }
  };

  const base: ContextBase = {
    job,
    siteId: job.siteId,
    db,
    log,
    signal: controller.signal,
    checkpoint,
    step,
  };

  type Settled = { ok: true; value: unknown } | { ok: false; error: unknown };
  const settled: Promise<Settled> = (async () => prepared.run(base))().then(
    (value): Settled => ({ ok: true, value }),
    (error: unknown): Settled => ({ ok: false, error }),
  );

  let graceTimer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<"gave_up">((resolve) => {
    controller.signal.addEventListener(
      "abort",
      () => {
        graceTimer = setTimeout(() => resolve("gave_up"), graceMs);
      },
      { once: true },
    );
  });

  try {
    const first = await Promise.race([settled, gaveUp]);
    const reason = state.reason;

    if (first !== "gave_up" && first.ok) {
      if (reason === "lock_lost") return "lock_lost";
      await writeChain;
      const ok = await complete(db, job.id, lockId, toJson(first.value));
      if (!ok) {
        log.warn("lost the lock before recording the result");
        return "lock_lost";
      }
      log.info("job succeeded");
      return "succeeded";
    }

    const error = first === "gave_up" ? new Error("handler did not stop after abort") : first.error;
    if (first === "gave_up")
      log.error({ reason }, "handler ignored the abort signal, giving up on it");
    await writeChain;

    if (reason === "lock_lost") {
      log.warn("lost the job lock, discarding this run");
      return "lock_lost";
    }
    if (reason === "cancel") {
      const ok = await markCancelled(db, job.id, lockId);
      log.info("job cancelled");
      return ok ? "cancelled" : "lock_lost";
    }
    if (reason === "shutdown") {
      const ok = await release(db, job.id, lockId);
      log.info("job released back to the queue for shutdown");
      return ok ? "released" : "lock_lost";
    }

    let input: FailInput;
    let retryable: boolean;
    if (first === "gave_up" && reason === "timeout") {
      // The handler may still be running. Requeueing would start a second copy next to it,
      // so only a deliberate manual retry runs this job again.
      return failPermanent(
        `The job exceeded its time limit of ${job.timeoutSeconds} seconds and its handler did not stop when asked. It was not retried automatically because it may still be running.`,
        "handler_unresponsive",
      );
    }
    if (reason === "timeout") {
      input = {
        message: `The job exceeded its time limit of ${job.timeoutSeconds} seconds`,
        code: "timeout",
      };
      retryable = true;
    } else {
      const message = error instanceof Error ? error.message : String(error);
      input = { message: message || "Job failed", code: errorCode(error) };
      retryable = !(error instanceof PermanentJobError) && !isMarkedPermanent(error);
      if (typeof error === "object" && error !== null) {
        const stepName = stepOfError.get(error);
        if (stepName) input.step = stepName;
      }
    }
    const row = await fail(db, job.id, lockId, input, { retryable });
    if (!row) {
      log.warn("lost the lock before recording a failure");
      return "lock_lost";
    }
    if (row.status === "cancelled") {
      log.info("job cancelled");
      return "cancelled";
    }
    const requeued = row.status === "queued";
    log.warn(
      { code: input.code, step: input.step, retryable, attempts: row.attempts },
      "job failed",
    );
    return requeued ? "retrying" : "failed";
  } finally {
    clearTimeout(timeoutTimer);
    clearInterval(heartbeatTimer);
    if (graceTimer) clearTimeout(graceTimer);
    deps.shutdownSignal?.removeEventListener("abort", onShutdown);
  }
}
