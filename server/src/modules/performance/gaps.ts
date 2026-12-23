import { and, eq, gte, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { searchMetrics } from "../../db/schema.js";
import { diffDays } from "./dates.js";

type Period = { start: string; end: string };

/**
 * Dates in [start, end] with no stored row for any page of the site, counted only inside the
 * stored range (days before the first sync are not a gap). A day missing for the whole site is
 * a sync gap, not a day without clicks.
 */
export async function missingDates(db: Db, siteId: string, p: Period): Promise<number> {
  const [range] = await db
    .select({
      min: sql<string | null>`min(${searchMetrics.date})::text`,
      max: sql<string | null>`max(${searchMetrics.date})::text`,
    })
    .from(searchMetrics)
    .where(eq(searchMetrics.siteId, siteId));
  if (!range?.min || !range.max) return 0;
  const start = [p.start, range.min].sort()[1] as string;
  const end = [p.end, range.max].sort()[0] as string;
  if (start > end) return 0;
  const [r] = await db
    .select({ n: sql<number>`count(distinct ${searchMetrics.date})::int` })
    .from(searchMetrics)
    .where(
      and(
        eq(searchMetrics.siteId, siteId),
        gte(searchMetrics.date, start),
        lte(searchMetrics.date, end),
      ),
    );
  return diffDays(start, end) + 1 - (r?.n ?? 0);
}
