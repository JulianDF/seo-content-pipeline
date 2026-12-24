import { and, eq, gte, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { searchMetrics } from "../../db/schema.js";
import { diffDays } from "./dates.js";

type Period = { start: string; end: string };

/**
 * Dates in [start, end] with no stored row for any page of the site, days before the first
 * stored day included. A day missing for the whole site is a day without data, not a day
 * without clicks.
 */
export async function missingDates(db: Db, siteId: string, p: Period): Promise<number> {
  if (p.start > p.end) return 0;
  const [r] = await db
    .select({ n: sql<number>`count(distinct ${searchMetrics.date})::int` })
    .from(searchMetrics)
    .where(
      and(
        eq(searchMetrics.siteId, siteId),
        gte(searchMetrics.date, p.start),
        lte(searchMetrics.date, p.end),
      ),
    );
  return diffDays(p.start, p.end) + 1 - (r?.n ?? 0);
}
