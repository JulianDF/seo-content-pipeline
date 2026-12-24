import type { JobStep } from "@scp/shared";
import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { jobs } from "../db/schema.js";

export type JobRow = typeof jobs.$inferSelect;

/** Shape stored in `jobs.error`. Never contains stack traces or secrets. */
export type JobError = {
  message: string;
  code?: string;
  step?: string;
  retryable: boolean;
};

export const HEARTBEAT_INTERVAL_MS = 10_000;
/** A running job whose heartbeat is older than this many intervals is treated as crashed. */
export const STALE_HEARTBEAT_INTERVALS = 3;

const MAX_ERROR_MESSAGE = 1000;

/** Strips things that look like credentials and caps the length. */
export function sanitizeErrorMessage(message: string): string {
  const cleaned = message
    .replace(/\b(sk|pk|rk|key)-[A-Za-z0-9_-]{12,}/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]")
    .replace(/(api[_-]?key|token|secret|password)(["'\s:=]+)[^\s"',;]{6,}/gi, "$1$2[redacted]");
  return cleaned.length > MAX_ERROR_MESSAGE ? `${cleaned.slice(0, MAX_ERROR_MESSAGE)}...` : cleaned;
}

export type EnqueueInput = {
  siteId: string;
  type: string;
  payload: Record<string, unknown>;
  subjectType?: string;
  subjectId?: string;
  createdBy?: string;
  maxAttempts?: number;
  timeoutSeconds?: number;
  runAfter?: Date;
  /**
   * When true and a queued or running job of the same type and subject already exists,
   * that job is returned and nothing is inserted. Requires subjectType and subjectId.
   */
  dedupe?: boolean;
};

type JobTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type JobSubject = { siteId: string; type: string; subjectType: string; subjectId: string };

/**
 * Holds the lock of one job type and subject until the transaction ends, so no two callers can
 * both see "no active job" and start one each.
 */
async function lockSubject(tx: JobTx, s: JobSubject): Promise<void> {
  const key = `${s.siteId}|${s.type}|${s.subjectType}|${s.subjectId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

const activeOfSubject = (s: JobSubject) =>
  and(
    eq(jobs.siteId, s.siteId),
    eq(jobs.type, s.type),
    eq(jobs.subjectType, s.subjectType),
    eq(jobs.subjectId, s.subjectId),
    inArray(jobs.status, ["queued", "running"]),
  );

export async function enqueue(db: Db, input: EnqueueInput): Promise<JobRow> {
  const { maxAttempts, timeoutSeconds } = input;
  if (maxAttempts !== undefined && (!Number.isInteger(maxAttempts) || maxAttempts < 1)) {
    throw new Error("maxAttempts must be an integer of at least 1");
  }
  if (timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1)) {
    throw new Error("timeoutSeconds must be an integer of at least 1");
  }
  if (input.dedupe && (!input.subjectType || !input.subjectId)) {
    throw new Error("dedupe requires subjectType and subjectId");
  }

  return db.transaction(async (tx) => {
    if (input.dedupe && input.subjectType && input.subjectId) {
      const subject = {
        siteId: input.siteId,
        type: input.type,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
      };
      await lockSubject(tx, subject);
      const [existing] = await tx.select().from(jobs).where(activeOfSubject(subject)).limit(1);
      if (existing) return existing;
    }
    const [row] = await tx
      .insert(jobs)
      .values({
        siteId: input.siteId,
        type: input.type,
        payload: input.payload,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        createdBy: input.createdBy,
        maxAttempts: input.maxAttempts,
        timeoutSeconds: input.timeoutSeconds,
        runAfter: input.runAfter,
      })
      .returning();
    if (!row) throw new Error("job insert returned no row");
    return row;
  });
}

/** Active jobs of a type. Holds a lock, so two callers cannot both start the last allowed one. */
async function activeOfType(
  tx: JobTx,
  siteId: string,
  type: string,
  exceptId?: string,
): Promise<number> {
  await lockSubject(tx, { siteId, type, subjectType: "", subjectId: "" });
  const [active] = await tx
    .select({ n: count() })
    .from(jobs)
    .where(
      and(
        eq(jobs.siteId, siteId),
        eq(jobs.type, type),
        inArray(jobs.status, ["queued", "running"]),
        exceptId ? ne(jobs.id, exceptId) : undefined,
      ),
    );
  return active?.n ?? 0;
}

/** Enqueues unless `maxActive` jobs of the type are queued or running. Then it returns null. */
export async function enqueueLimited(
  db: Db,
  input: EnqueueInput,
  maxActive: number,
): Promise<JobRow | null> {
  return db.transaction(async (tx) => {
    if ((await activeOfType(tx, input.siteId, input.type)) >= maxActive) return null;
    return enqueue(tx as unknown as Db, input);
  });
}

export async function getJob(db: Db, jobId: string): Promise<JobRow | null> {
  const [row] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  return row ?? null;
}

/**
 * Atomically claims the oldest due queued job. `FOR UPDATE SKIP LOCKED` means concurrent
 * claimers never receive the same job. `types` undefined means any type.
 *
 * `run_after` defaults to the database clock (`now()` at insert), so "due" is decided on the
 * database clock too unless a caller passes `now`. Comparing it with the Node clock lost jobs
 * for a moment: Node timestamps have millisecond precision (a job inserted a few hundred
 * microseconds ago looked like it was due in the future) and any skew between the two hosts
 * showed up as queued jobs that were never claimed.
 */
export async function claimNext(
  db: Db,
  workerId: string,
  types?: readonly string[],
  now?: Date,
): Promise<JobRow | null> {
  if (types && types.length === 0) return null;
  const stamp = now ?? new Date();
  const due = now ? sql`${now}::timestamptz` : sql`clock_timestamp()`;
  const typeFilter =
    types === undefined
      ? sql``
      : sql`and type in (${sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        )})`;
  const res = await db.execute<{ id: string }>(sql`
    update jobs set
      status = 'running',
      locked_by = ${workerId},
      locked_at = ${stamp}::timestamptz,
      heartbeat_at = ${stamp}::timestamptz,
      started_at = coalesce(started_at, ${stamp}::timestamptz),
      attempts = attempts + 1
    where id = (
      select id from jobs
      where status = 'queued' and run_after <= ${due} ${typeFilter}
      order by created_at asc, id asc
      limit 1
      for update skip locked
    )
    returning id
  `);
  const id = res.rows[0]?.id;
  if (!id) return null;
  return getJob(db, id);
}

const ownedBy = (jobId: string, workerId: string) =>
  and(eq(jobs.id, jobId), eq(jobs.lockedBy, workerId), eq(jobs.status, "running"));

/** Returns ok false when this worker no longer holds the lock. */
export async function heartbeat(
  db: Db,
  jobId: string,
  workerId: string,
  now: Date = new Date(),
): Promise<{ ok: boolean; cancelRequested: boolean }> {
  const rows = await db
    .update(jobs)
    .set({ heartbeatAt: now })
    .where(ownedBy(jobId, workerId))
    .returning({ cancelRequested: jobs.cancelRequested });
  const row = rows[0];
  return row
    ? { ok: true, cancelRequested: row.cancelRequested }
    : { ok: false, cancelRequested: false };
}

/** Persists the step list. Returns false when the lock was lost. */
export async function saveSteps(
  db: Db,
  jobId: string,
  workerId: string,
  steps: JobStep[],
  currentStep: string | null,
): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({ steps, currentStep })
    .where(ownedBy(jobId, workerId))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

export async function complete(
  db: Db,
  jobId: string,
  workerId: string,
  result: unknown,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({
      status: "succeeded",
      result: result ?? null,
      error: null,
      currentStep: null,
      finishedAt: now,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
    })
    .where(ownedBy(jobId, workerId))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

export type FailInput = { message: string; code?: string; step?: string };

/**
 * Records a failure. A retryable failure with attempts left goes back to queued with
 * exponential backoff (30s, 2m, 8m, ... capped at 1h, plus or minus 20% jitter).
 * A job with a pending cancel request ends as cancelled instead of being requeued.
 * Returns the updated row, or null when the lock was lost.
 */
export async function fail(
  db: Db,
  jobId: string,
  workerId: string,
  error: FailInput,
  opts: { retryable: boolean; now?: Date },
): Promise<JobRow | null> {
  const now = opts.now ?? new Date();
  const record: JobError = {
    message: sanitizeErrorMessage(error.message),
    ...(error.code ? { code: error.code } : {}),
    ...(error.step ? { step: error.step } : {}),
    retryable: opts.retryable,
  };
  const willRetry = sql`(${opts.retryable}::boolean and ${jobs.attempts} < ${jobs.maxAttempts})`;
  const backoff = sql`${now}::timestamptz + make_interval(secs => least(3600, 30 * power(4, greatest(${jobs.attempts} - 1, 0)) * (0.8 + random() * 0.4)))`;
  const rows = await db
    .update(jobs)
    .set({
      status: sql`case when ${jobs.cancelRequested} then 'cancelled' when ${willRetry} then 'queued' else 'failed' end`,
      error: record,
      runAfter: sql`case when ${jobs.cancelRequested} then ${jobs.runAfter} when ${willRetry} then ${backoff} else ${jobs.runAfter} end`,
      finishedAt: sql`case when ${jobs.cancelRequested} or not ${willRetry} then ${now}::timestamptz else null end`,
      currentStep: null,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
    })
    .where(ownedBy(jobId, workerId))
    .returning();
  return rows[0] ?? null;
}

/** Ends a running job as cancelled. Returns false when the lock was lost. */
export async function markCancelled(
  db: Db,
  jobId: string,
  workerId: string,
  now?: Date,
): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({
      status: "cancelled",
      currentStep: null,
      finishedAt: now,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
    })
    .where(ownedBy(jobId, workerId))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

/** Gives a running job back to the queue without consuming an attempt (graceful shutdown). */
export async function release(
  db: Db,
  jobId: string,
  workerId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({
      status: "queued",
      attempts: sql`greatest(${jobs.attempts} - 1, 0)`,
      // The database clock, like claimNext: a Node clock that runs ahead must not park the job.
      runAfter: now ?? sql`clock_timestamp()`,
      currentStep: null,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
    })
    .where(ownedBy(jobId, workerId))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

/**
 * A queued job becomes cancelled at once. A running job gets cancel_requested = true and
 * its worker finishes the cancellation. Returns null for jobs that are already finished.
 */
export async function requestCancel(
  db: Db,
  jobId: string,
  now: Date = new Date(),
): Promise<JobRow | null> {
  const rows = await db
    .update(jobs)
    .set({
      status: sql`case when ${jobs.status} = 'queued' then 'cancelled' else ${jobs.status} end`,
      cancelRequested: sql`case when ${jobs.status} = 'running' then true else ${jobs.cancelRequested} end`,
      finishedAt: sql`case when ${jobs.status} = 'queued' then ${now}::timestamptz else ${jobs.finishedAt} end`,
    })
    .where(and(eq(jobs.id, jobId), inArray(jobs.status, ["queued", "running"])))
    .returning();
  return rows[0] ?? null;
}

export type RetryResult =
  | { ok: true; job: JobRow }
  | { ok: false; reason: "not_retryable" | "already_running" | "too_many_active" };

/**
 * Re-queues a failed or cancelled job. Attempts reset, succeeded step results are kept. Refused
 * while another job of the same type and subject is queued or running, under the same lock as
 * `enqueue` with `dedupe`. No job type runs in parallel for one subject on purpose.
 *
 * `maxActive` is for a type without a subject whose start route limits the number of queued and
 * running jobs of the site.
 */
export async function retry(
  db: Db,
  jobId: string,
  opts: { maxActive?: number; now?: Date } = {},
): Promise<RetryResult> {
  return db.transaction(async (tx): Promise<RetryResult> => {
    const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (!job) return { ok: false, reason: "not_retryable" };
    const { siteId, type, subjectType, subjectId } = job;
    if (subjectType && subjectId) {
      const subject = { siteId, type, subjectType, subjectId };
      await lockSubject(tx, subject);
      const [other] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(activeOfSubject(subject), ne(jobs.id, jobId)))
        .limit(1);
      if (other) return { ok: false, reason: "already_running" };
    }
    if (opts.maxActive !== undefined) {
      if ((await activeOfType(tx, siteId, type, jobId)) >= opts.maxActive) {
        return { ok: false, reason: "too_many_active" };
      }
    }
    const [row] = await tx
      .update(jobs)
      .set({
        status: "queued",
        attempts: 0,
        cancelRequested: false,
        error: null,
        currentStep: null,
        // Set again when it is claimed: a job cancelled before that did not run.
        startedAt: null,
        runAfter: opts.now ?? sql`clock_timestamp()`,
        finishedAt: null,
        lockedBy: null,
        lockedAt: null,
        heartbeatAt: null,
      })
      .where(and(eq(jobs.id, jobId), inArray(jobs.status, ["failed", "cancelled"])))
      .returning();
    return row ? { ok: true, job: row } : { ok: false, reason: "not_retryable" };
  });
}

export type SweptJob = { id: string; status: "queued" | "failed" | "cancelled" };

/**
 * Handles running jobs whose worker stopped heartbeating. They are requeued when attempts
 * remain, ended as cancelled when a cancel was pending, and otherwise failed with
 * code "worker_lost".
 */
export async function sweepStale(
  db: Db,
  now: Date = new Date(),
  opts: { heartbeatIntervalMs?: number } = {},
): Promise<SweptJob[]> {
  const interval = opts.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const threshold = new Date(now.getTime() - STALE_HEARTBEAT_INTERVALS * interval);
  const lost: JobError = {
    message: "The worker running this job stopped responding.",
    code: "worker_lost",
    retryable: true,
  };
  const res = await db.execute<SweptJob>(sql`
    update jobs set
      status = case
        when cancel_requested then 'cancelled'
        when attempts < max_attempts then 'queued'
        else 'failed' end,
      error = case when cancel_requested then error else ${JSON.stringify(lost)}::jsonb end,
      finished_at = case
        when cancel_requested or attempts >= max_attempts then ${now}::timestamptz
        else null end,
      run_after = case
        when not cancel_requested and attempts < max_attempts then ${now}::timestamptz
        else run_after end,
      current_step = null,
      locked_by = null,
      locked_at = null,
      heartbeat_at = null
    where status = 'running'
      and coalesce(heartbeat_at, locked_at, started_at) < ${threshold}::timestamptz
    returning id, status
  `);
  return res.rows;
}

export async function listJobs(
  db: Db,
  filter: {
    siteId: string;
    subjectType?: string;
    subjectId?: string;
    status?: JobRow["status"];
    limit: number;
  },
): Promise<JobRow[]> {
  const conditions = [eq(jobs.siteId, filter.siteId)];
  if (filter.subjectType) conditions.push(eq(jobs.subjectType, filter.subjectType));
  if (filter.subjectId) conditions.push(eq(jobs.subjectId, filter.subjectId));
  if (filter.status) conditions.push(eq(jobs.status, filter.status));
  return db
    .select()
    .from(jobs)
    .where(and(...conditions))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(filter.limit);
}
