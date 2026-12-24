import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "../db/client.js";
import { schedules } from "../db/schema.js";
import { enqueue, type JobRow } from "../jobs/queue.js";
import { cleanUpJobs } from "../jobs/retention.js";
import type { AppModule, ScheduleDefinition } from "../modules/types.js";

export const SCHEDULER_TICK_MS = 30_000;
/** Smallest interval a user may set. */
export const MIN_USER_INTERVAL_SECONDS = 3600;
/** Most schedules started in one tick. */
const CLAIM_LIMIT = 50;
/** How often old finished jobs are cleaned up. Also done when the worker starts. */
const CLEAN_UP_EVERY_MS = 24 * 60 * 60 * 1000;
/** If enqueueing fails, the schedule is tried again after this many seconds. */
const RETRY_AFTER_SECONDS = 60;

export type ScheduleRow = typeof schedules.$inferSelect;

/** Time limits declared by schedule definitions, by job type. Filled by syncSchedules. */
const jobTimeouts = new Map<string, number>();

/**
 * Creates missing schedules and updates the job type and payload of existing ones. A user's
 * edited interval and enabled flag are never overwritten. A new schedule first runs one
 * interval after it was created.
 */
export async function syncSchedules(
  db: Db,
  siteId: string,
  modules: readonly Pick<AppModule, "schedules">[],
): Promise<void> {
  const defs: ScheduleDefinition[] = modules.flatMap((m) => m.schedules ?? []);
  for (const d of defs) {
    if (d.timeoutSeconds !== undefined) jobTimeouts.set(d.jobType, d.timeoutSeconds);
    await db
      .insert(schedules)
      .values({
        siteId,
        key: d.key,
        jobType: d.jobType,
        payload: d.payload ?? {},
        intervalSeconds: d.intervalSeconds,
        enabled: d.enabledByDefault,
        nextRunAt: sql`now() + (${d.intervalSeconds}::int * interval '1 second')`,
      })
      .onConflictDoUpdate({
        target: [schedules.siteId, schedules.key],
        set: { jobType: d.jobType, payload: d.payload ?? {}, updatedAt: new Date() },
      });
  }
}

/** Atomically claims due, enabled schedules and moves their next run forward. */
export async function claimDueSchedules(
  db: Db,
  siteId: string,
  limit: number = CLAIM_LIMIT,
): Promise<ScheduleRow[]> {
  const due = db
    .select({ id: schedules.id })
    .from(schedules)
    .where(
      and(
        eq(schedules.siteId, siteId),
        eq(schedules.enabled, true),
        lte(schedules.nextRunAt, sql`now()`),
      ),
    )
    .orderBy(asc(schedules.nextRunAt), asc(schedules.id))
    .limit(limit)
    .for("update", { skipLocked: true });
  return db
    .update(schedules)
    .set({
      nextRunAt: sql`now() + (${schedules.intervalSeconds} * interval '1 second')`,
      lastRunAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(inArray(schedules.id, due))
    .returning();
}

export type TickDeps = {
  db: Db;
  log: Logger;
};

/**
 * Enqueues the job of one schedule. Scheduled and manual runs of a job type share one subject
 * (the site), so a queued or running job of that type is reused instead of starting a second.
 */
export async function enqueueSchedule(db: Db, siteId: string, row: ScheduleRow): Promise<JobRow> {
  const job = await enqueue(db, {
    siteId,
    type: row.jobType,
    payload: row.payload,
    subjectType: "site",
    subjectId: siteId,
    dedupe: true,
    ...(jobTimeouts.has(row.jobType) ? { timeoutSeconds: jobTimeouts.get(row.jobType) } : {}),
  });
  await db
    .update(schedules)
    .set({ lastJobId: job.id, updatedAt: new Date() })
    .where(and(eq(schedules.id, row.id), eq(schedules.siteId, siteId)));
  return job;
}

/**
 * One scheduler pass. Returns the keys that were enqueued. Each schedule moves forward and gets
 * its job in one transaction, so a crash in between cannot skip a run.
 */
export async function tickSchedules(deps: TickDeps, siteId: string): Promise<string[]> {
  const done: string[] = [];
  for (let n = 0; n < CLAIM_LIMIT; n++) {
    let claimed: ScheduleRow | undefined;
    try {
      await deps.db.transaction(async (tx) => {
        const exec = tx as unknown as Db;
        [claimed] = await claimDueSchedules(exec, siteId, 1);
        if (claimed) await enqueueSchedule(exec, siteId, claimed);
      });
      if (!claimed) break;
      done.push(claimed.key);
    } catch (err) {
      // Without a schedule the claim itself failed: the next tick tries again.
      if (!claimed) throw err;
      deps.log.error(
        { key: claimed.key, err: err instanceof Error ? err.name : "error" },
        "schedule enqueue failed",
      );
      await deps.db
        .update(schedules)
        .set({ nextRunAt: sql`now() + (${RETRY_AFTER_SECONDS} * interval '1 second')` })
        .where(and(eq(schedules.id, claimed.id), eq(schedules.siteId, siteId)));
    }
  }
  return done;
}

export type SchedulerHandle = { stop(): void };

/** Runs tickSchedules every `intervalMs`, and the job clean-up daily, until stopped. A failed tick is logged, not thrown. */
export function startScheduler(
  deps: TickDeps,
  getSiteId: () => Promise<string>,
  intervalMs: number = SCHEDULER_TICK_MS,
): SchedulerHandle {
  let stopped = false;
  let running = false;
  let cleanedAt = Number.NEGATIVE_INFINITY;
  const run = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const siteId = await getSiteId();
      await tickSchedules(deps, siteId);
      if (Date.now() - cleanedAt >= CLEAN_UP_EVERY_MS) {
        // Set first: a clean-up that fails is tried again the next day, not every tick.
        cleanedAt = Date.now();
        deps.log.info(await cleanUpJobs(deps.db, siteId), "old jobs cleaned up");
      }
    } catch (err) {
      deps.log.error({ err: err instanceof Error ? err.name : "error" }, "scheduler tick failed");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  void run();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
