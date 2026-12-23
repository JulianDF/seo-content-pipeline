import { and, eq, gte, isNotNull, lt, ne, notLike, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { connections, jobs, notifications, playbookProposals } from "../../db/schema.js";
import { getInternalState, setInternalState } from "../../lib/internal-state.js";
import { monthSpendUsd, monthTokens } from "../../llm/usage-limit.js";
import { getSetting } from "../../settings/store.js";
import { notify } from "./service.js";

export const WATCH_JOB = "notifications.watch";

/** The look-back is at least this long, and at most this long however long ago the last run was. */
export const WATCH_MIN_LOOKBACK_MS = 3 * 3600_000;
export const WATCH_MAX_LOOKBACK_MS = 48 * 3600_000;
const STATE_KEY = "notifications_watch";
const stateSchema = z.object({ last_success_at: z.string() });

/**
 * Raises notifications for events no module raises itself. Safe to run any number of times:
 * each event is looked up in the in-app rows before a notification is made.
 */
export async function runWatch(
  db: Db,
  siteId: string,
  now: Date = new Date(),
): Promise<{ created: number }> {
  let created = 0;
  // Look back to the last run that finished, so failures from the gap between runs (a worker
  // that was down, a slow queue) are not missed. Never less than 3 hours, never more than 48.
  const state = await getInternalState(db, siteId, STATE_KEY, stateSchema);
  const last = state ? Date.parse(state.last_success_at) : Number.NaN;
  const lookback = Number.isFinite(last)
    ? Math.min(WATCH_MAX_LOOKBACK_MS, Math.max(WATCH_MIN_LOOKBACK_MS, now.getTime() - last))
    : WATCH_MIN_LOOKBACK_MS;
  const since = new Date(now.getTime() - lookback);
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);

  const existing = (kind: string, subjectId: string) =>
    db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.siteId, siteId),
          eq(notifications.channel, "in_app"),
          eq(notifications.kind, kind),
          eq(notifications.subjectId, subjectId),
        ),
      )
      .limit(1);

  // Jobs that failed for good since the look-back start. The notification jobs are skipped, so a broken
  // channel cannot start a loop.
  const failed = await db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.siteId, siteId),
        eq(jobs.status, "failed"),
        gte(jobs.finishedAt, since),
        notLike(jobs.type, "notifications.%"),
      ),
    );
  for (const job of failed) {
    if ((await existing("job_failed", job.id)).length > 0) continue;
    const err = job.error as { message?: unknown } | null;
    await notify(db, {
      siteId,
      kind: "job_failed",
      subjectType: "job",
      subjectId: job.id,
      payload: {
        job_type: job.type,
        error: typeof err?.message === "string" ? err.message : "",
      },
    });
    created += 1;
  }

  const proposals = await db
    .select()
    .from(playbookProposals)
    .where(
      and(
        eq(playbookProposals.siteId, siteId),
        eq(playbookProposals.status, "pending"),
        lt(playbookProposals.createdAt, dayAgo),
      ),
    );
  for (const p of proposals) {
    if ((await existing("playbook_proposal_pending", p.id)).length > 0) continue;
    await notify(db, {
      siteId,
      kind: "playbook_proposal_pending",
      subjectType: "playbook_proposal",
      subjectId: p.id,
      payload: { summary: p.summary, reminder: true },
    });
    created += 1;
  }

  // Connections that failed a check since the look-back start. Notification channels are skipped.
  const bad = await db
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.siteId, siteId),
        eq(connections.status, "error"),
        isNotNull(connections.lastCheckedAt),
        gte(connections.lastCheckedAt, since),
        ne(connections.kind, "smtp"),
        ne(connections.kind, "webhook"),
      ),
    );
  for (const c of bad) {
    const seen = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.siteId, siteId),
          eq(notifications.channel, "in_app"),
          eq(notifications.kind, "connection_error"),
          eq(notifications.subjectId, c.id),
          gte(notifications.createdAt, c.lastCheckedAt ?? since),
        ),
      )
      .limit(1);
    if (seen.length > 0) continue;
    await notify(db, {
      siteId,
      kind: "connection_error",
      subjectType: "connection",
      subjectId: c.id,
      payload: { connection: c.kind.replace("_", " "), error: c.lastError ?? "" },
    });
    created += 1;
  }

  const limits = await getSetting(db, siteId, "usage_limit");
  const month = now.toISOString().slice(0, 7);
  const checks: { kind: "usd" | "tokens"; limit: number | null; used: () => Promise<number> }[] = [
    { kind: "usd", limit: limits.monthly_usd, used: () => monthSpendUsd(db, siteId, now) },
    {
      kind: "tokens",
      limit: limits.monthly_tokens ?? null,
      used: () => monthTokens(db, siteId, now),
    },
  ];
  for (const c of checks) {
    if (c.limit === null) continue;
    const used = await c.used();
    if (used < c.limit) continue;
    const [seen] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.siteId, siteId),
          eq(notifications.channel, "in_app"),
          eq(notifications.kind, "usage_limit_reached"),
          sql`${notifications.payload}->>'month' = ${month}`,
          // Notices written before the token limit existed have no `limit_kind`: they are money.
          sql`coalesce(${notifications.payload}->>'limit_kind', 'usd') = ${c.kind}`,
        ),
      )
      .limit(1);
    if (seen) continue;
    await notify(db, {
      siteId,
      kind: "usage_limit_reached",
      payload:
        c.kind === "usd"
          ? { month, spent_usd: used, limit_usd: c.limit }
          : { month, limit_kind: "tokens", tokens_used: used, limit_tokens: c.limit },
    });
    created += 1;
  }
  await setInternalState(db, siteId, STATE_KEY, { last_success_at: now.toISOString() });
  return { created };
}
