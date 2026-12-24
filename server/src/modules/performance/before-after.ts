import type { Confidence } from "@scp/shared/performance";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { searchMetrics } from "../../db/schema.js";
import { addDays, diffDays } from "./dates.js";
import { missingDates } from "./gaps.js";
import { getDataEnd, type Period, type PeriodStats } from "./service.js";
import { changeConfidence } from "./stats.js";

export type BeforeAfter = {
  date: string;
  window_days: number;
  before: Period & PeriodStats;
  after: Period & PeriodStats;
  /**
   * Null when the comparison cannot be trusted: one of the two windows has days with no stored
   * data, because it is not over, starts before the first stored day or has a gap. The notes say
   * why.
   */
  change: {
    clicks_abs: number;
    impressions_abs: number;
    ctr_abs: number;
    position_abs: number | null;
  } | null;
  confidence: Confidence;
  data_end: string | null;
  /** Plain-language warnings: gaps in stored data, or an after window that is not over yet. */
  notes: string[];
};

async function sumPeriod(
  db: Db,
  siteId: string,
  wpPostId: string,
  p: Period,
): Promise<PeriodStats> {
  const [r] = await db
    .select({
      clicks: sql<number>`coalesce(sum(${searchMetrics.clicks}), 0)::float8`,
      impressions: sql<number>`coalesce(sum(${searchMetrics.impressions}), 0)::float8`,
      posImpr: sql<number>`coalesce(sum(${searchMetrics.position} * ${searchMetrics.impressions}), 0)::float8`,
    })
    .from(searchMetrics)
    .where(
      and(
        eq(searchMetrics.siteId, siteId),
        eq(searchMetrics.wpPostId, wpPostId),
        gte(searchMetrics.date, p.start),
        lte(searchMetrics.date, p.end),
      ),
    );
  const clicks = r?.clicks ?? 0;
  const impressions = r?.impressions ?? 0;
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 10_000 : 0,
    position: impressions > 0 ? Math.round(((r?.posImpr ?? 0) / impressions) * 100) / 100 : null,
  };
}

/**
 * Clicks, impressions, CTR and position for the `window` days before a date (not including it)
 * and the `window` days from that date on. For judging a title or description change.
 */
export async function getBeforeAfter(
  db: Db,
  siteId: string,
  wpPostId: string,
  date: string,
  window: number,
): Promise<BeforeAfter> {
  const before: Period = { start: addDays(date, -window), end: addDays(date, -1) };
  const after: Period = { start: date, end: addDays(date, window - 1) };
  const [b, a, dataEnd, missingBefore, missingAfter, first] = await Promise.all([
    sumPeriod(db, siteId, wpPostId, before),
    sumPeriod(db, siteId, wpPostId, after),
    getDataEnd(db, siteId),
    missingDates(db, siteId, before),
    missingDates(db, siteId, after),
    db
      .select({ min: sql<string | null>`min(${searchMetrics.date})::text` })
      .from(searchMetrics)
      .where(eq(searchMetrics.siteId, siteId)),
  ]);
  const notes: string[] = [];
  const firstDate = first[0]?.min ?? null;
  if (!dataEnd) notes.push("No Search Console data is stored yet.");
  if (dataEnd && after.end > dataEnd) {
    notes.push(
      `The after window is not complete: stored data ends on ${dataEnd}, so only ${Math.max(0, Math.round((Date.parse(`${dataEnd}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000) + 1)} of ${window} days can be compared.`,
    );
  }
  // Days outside the stored range have their own notes; what is left is a gap in the range.
  const outside = (days: number) => Math.min(window, Math.max(0, days));
  const early = firstDate ? outside(diffDays(before.start, firstDate)) : window;
  const late = dataEnd ? outside(diffDays(dataEnd, after.end)) : window;
  const gapB = missingBefore - early - (dataEnd ? outside(diffDays(dataEnd, before.end)) : 0);
  const gapA = missingAfter - late - (firstDate ? outside(diffDays(after.start, firstDate)) : 0);
  if (firstDate && early > 0) {
    notes.push(
      `The before window starts before the first stored day (${firstDate}), so ${early} of its ${window} days cannot be compared.`,
    );
  }
  if (gapB > 0) {
    notes.push(
      `No data is stored for ${gapB} day${gapB === 1 ? "" : "s"} of the before window. That can be a sync gap, so the before numbers may be too low.`,
    );
  }
  if (gapA > 0) {
    notes.push(
      `No data is stored for ${gapA} day${gapA === 1 ? "" : "s"} of the after window. That can be a sync gap, so the after numbers may be too low.`,
    );
  }
  // A window with days missing gives numbers that differ for reasons other than the change
  // being judged, so no difference is reported.
  const comparable = missingBefore === 0 && missingAfter === 0;
  return {
    date,
    window_days: window,
    before: { ...before, ...b },
    after: { ...after, ...a },
    change: comparable
      ? {
          clicks_abs: a.clicks - b.clicks,
          impressions_abs: a.impressions - b.impressions,
          ctr_abs: Math.round((a.ctr - b.ctr) * 10_000) / 10_000,
          position_abs:
            a.position !== null && b.position !== null
              ? Math.round((a.position - b.position) * 100) / 100
              : null,
        }
      : null,
    confidence: comparable ? changeConfidence(b, a) : "low",
    data_end: dataEnd,
    notes,
  };
}
