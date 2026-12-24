import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";

/**
 * Daily clean-up of old finished jobs. Every scheduled run adds a job row, and a row can hold
 * large stored step results.
 *
 * Kept whatever their age: the newest jobs of each type and result (the app reads its last
 * WordPress sync, research run and so on from them), the newest of each type, result and subject
 * (an article shows its last job and can continue it), and jobs that articles or schedules name.
 * `llm_calls` and `events` are never touched, so spending and the audit log stay complete.
 */

/** Finished jobs older than this are deleted. */
export const KEEP_JOBS_DAYS = 90;
/** Failed jobs stay longer: a person may still want to see the error or try again. */
export const KEEP_FAILED_JOBS_DAYS = 180;
/** The newest jobs of each type and result that are always kept. */
export const KEEP_PER_TYPE = 50;
/** Large step results of jobs that succeeded longer ago than this are dropped. */
export const KEEP_STEP_RESULTS_DAYS = 30;
/** Only results above this size are dropped. Only a retry reads them, and a success has none. */
export const LARGE_STEP_RESULT_BYTES = 4_096;
/** Most rows changed in one pass. The rest follows the next day. */
const BATCH = 5_000;

const endedAt = sql`coalesce(finished_at, created_at)`;
const olderThan = (days: number) => sql`${endedAt} < now() - ${days} * interval '1 day'`;

export async function cleanUpJobs(
  db: Db,
  siteId: string,
): Promise<{ deleted: number; trimmed: number }> {
  const deleted = await db.execute(sql`
    delete from jobs where id in (
      select r.id from (
        select id, status, finished_at, created_at,
          row_number() over (
            partition by type, status order by created_at desc, id desc
          ) as of_type,
          row_number() over (
            partition by type, status, subject_type, subject_id order by created_at desc, id desc
          ) as of_subject
        from jobs
        where site_id = ${siteId} and status in ('succeeded', 'cancelled', 'failed')
      ) r
      where r.of_type > ${KEEP_PER_TYPE}
        and r.of_subject > 1
        and (
          (r.status = 'failed' and ${olderThan(KEEP_FAILED_JOBS_DAYS)})
          or (r.status <> 'failed' and ${olderThan(KEEP_JOBS_DAYS)})
        )
        and not exists (select 1 from articles a where a.last_job_id = r.id)
        and not exists (select 1 from schedules s where s.last_job_id = r.id)
      limit ${BATCH}
    )
    -- A retry between the two steps makes the job active again.
    and status in ('succeeded', 'cancelled', 'failed')`);
  const large = sql`octet_length((step -> 'detail')::text) > ${LARGE_STEP_RESULT_BYTES}`;
  const trimmed = await db.execute(sql`
    update jobs set steps = (
      select jsonb_agg(case when ${large} then step - 'detail' else step end order by n)
      from jsonb_array_elements(steps) with ordinality as x(step, n)
    )
    where id in (
      select id from jobs
      where site_id = ${siteId} and status = 'succeeded' and ${olderThan(KEEP_STEP_RESULTS_DAYS)}
        and exists (select 1 from jsonb_array_elements(steps) as step where ${large})
      limit ${BATCH}
    )
    and status = 'succeeded'`);
  return { deleted: deleted.rowCount ?? 0, trimmed: trimmed.rowCount ?? 0 };
}
