import { and, eq, inArray, lte, sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "../db/client.js";
import { schedules } from "../db/schema.js";
import type { EnqueueInput, JobRow } from "../jobs/queue.js";
import type { AppModule, ScheduleDefinition } from "../modules/types.js";

export const SCHEDULER_TICK_MS = 30_000;
/** Smallest interval a user may set. */
export const MIN_USER_INTERVAL_SECONDS = 3600;
/** Most schedules claimed in one tick. */
const CLAIM_LIMIT = 50;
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
export async function claimDueSchedules(db: Db, siteId: string): Promise<ScheduleRow[]> {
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
    .orderBy(schedules.nextRunAt)
    .limit(CLAIM_LIMIT)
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
  enqueue: (input: EnqueueInput) => Promise<JobRow>;
};

/**
 * Enqueues the job of one schedule. Scheduled and manual runs of a job type share one subject
 * (the site), so a queued or running job of that type is reused instead of starting a second.
 */
export async function enqueueSchedule(
  deps: TickDeps,
  siteId: string,
  row: ScheduleRow,
): Promise<JobRow> {
  const job = await deps.enqueue({
    siteId,
    type: row.jobType,
    payload: row.payload,
    subjectType: "site",
    subjectId: siteId,
    dedupe: true,
    ...(jobTimeouts.has(row.jobType) ? { timeoutSeconds: jobTimeouts.get(row.jobType) } : {}),
  });
  await deps.db
    .update(schedules)
    .set({ lastJobId: job.id, updatedAt: new Date() })
    .where(and(eq(schedules.id, row.id), eq(schedules.siteId, siteId)));
  return job;
}

/** One scheduler pass. Returns the keys that were enqueued. */
export async function tickSchedules(deps: TickDeps, siteId: string): Promise<string[]> {
  const claimed = await claimDueSchedules(deps.db, siteId);
  const done: string[] = [];
  for (const row of claimed) {
    try {
      await enqueueSchedule(deps, siteId, row);
      done.push(row.key);
    } catch (err) {
      deps.log.error(
        { key: row.key, err: err instanceof Error ? err.name : "error" },
        "schedule enqueue failed",
      );
      await deps.db
        .update(schedules)
        .set({ nextRunAt: sql`now() + (${RETRY_AFTER_SECONDS} * interval '1 second')` })
        .where(eq(schedules.id, row.id));
    }
  }
  return done;
}

export type SchedulerHandle = { stop(): void };

/** Runs tickSchedules every `intervalMs` until stopped. A failed tick is logged, not thrown. */
export function startScheduler(
  deps: TickDeps,
  getSiteId: () => Promise<string>,
  intervalMs: number = SCHEDULER_TICK_MS,
): SchedulerHandle {
  let stopped = false;
  let running = false;
  const run = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await tickSchedules(deps, await getSiteId());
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
