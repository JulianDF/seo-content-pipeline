import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { type PageDayRow, SearchConsoleError } from "../../connectors/search-console/client.js";
import type { Db } from "../../db/client.js";
import { searchMetrics, searchQueries, wpPosts } from "../../db/schema.js";
import type { JobContext } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import type { AppContext } from "../types.js";
import {
  BACKFILL_BATCH_DAYS,
  BACKFILL_MONTHS,
  QUERY_WINDOW_DAYS,
  SYNC_OVERLAP_DAYS,
  SYNC_RECENT_DAYS,
  TOP_QUERIES_PER_PAGE,
} from "./constants.js";
import { addDays, splitRange, subtractMonths, utcDate } from "./dates.js";
import {
  getDataEnd,
  getSearchConsoleClient,
  hasQueryWindow,
  SYNC_JOB,
  setQueryWindow,
  windowsEndingAt,
} from "./service.js";
import {
  formerAddresses,
  getDataProperty,
  propertyChanged,
  setDataProperty,
  switchDataProperty,
  writeForProperty,
} from "./stored-data.js";
import { buildPostIndex, matchPostId, type PostIndex } from "./urls.js";

export { SYNC_JOB };
export const syncPayloadSchema = z.object({ full: z.boolean().optional() });
type SyncPayload = z.infer<typeof syncPayloadSchema>;

const INSERT_CHUNK = 1000;

type QueryRow = {
  page: string;
  query: string;
  clicks: number;
  impressions: number;
  position: number;
};
const byClicks = (a: QueryRow, b: QueryRow) =>
  b.clicks - a.clicks ||
  b.impressions - a.impressions ||
  (a.query < b.query ? -1 : a.query > b.query ? 1 : 0);

/** Posts by every address they have or had. A current address wins over a former one. */
async function loadPostIndex(db: Db, siteId: string): Promise<PostIndex> {
  const posts = await db
    .select({ id: wpPosts.id, url: wpPosts.url })
    .from(wpPosts)
    .where(eq(wpPosts.siteId, siteId));
  return new Map([...(await formerAddresses(db, siteId)), ...buildPostIndex(posts)]);
}

/**
 * Upserts one batch of (page, date) rows. A row pulled again overwrites the stored numbers and
 * keeps its post, so a full sync after an address change does not cut off the post's history.
 */
async function upsertMetrics(
  db: Db,
  siteId: string,
  property: string,
  rows: readonly PageDayRow[],
  index: PostIndex,
): Promise<{ rows: number; matched: number }> {
  let matched = 0;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const values = rows.slice(i, i + INSERT_CHUNK).map((r) => {
      const wpPostId = matchPostId(index, r.page);
      if (wpPostId) matched += 1;
      return {
        siteId,
        pageUrl: r.page,
        wpPostId,
        date: r.date,
        clicks: Math.round(r.clicks),
        impressions: Math.round(r.impressions),
        ctr: r.ctr,
        position: r.position,
      };
    });
    await writeForProperty(db, siteId, property, (tx) =>
      tx
        .insert(searchMetrics)
        .values(values)
        .onConflictDoUpdate({
          target: [searchMetrics.siteId, searchMetrics.pageUrl, searchMetrics.date],
          set: {
            wpPostId: sql`coalesce(${searchMetrics.wpPostId}, excluded.wp_post_id)`,
            clicks: sql`excluded.clicks`,
            impressions: sql`excluded.impressions`,
            ctr: sql`excluded.ctr`,
            position: sql`excluded.position`,
          },
        }),
    );
  }
  return { rows: rows.length, matched };
}

/** Links stored rows to posts that were synced after the rows were pulled. */
async function relinkUnmatched(db: Db, siteId: string, index: PostIndex): Promise<number> {
  const pages = await db
    .selectDistinct({ url: searchMetrics.pageUrl })
    .from(searchMetrics)
    .where(and(eq(searchMetrics.siteId, siteId), isNull(searchMetrics.wpPostId)));
  let linked = 0;
  for (const p of pages) {
    const id = matchPostId(index, p.url);
    if (!id) continue;
    await db
      .update(searchMetrics)
      .set({ wpPostId: id })
      .where(
        and(
          eq(searchMetrics.siteId, siteId),
          eq(searchMetrics.pageUrl, p.url),
          isNull(searchMetrics.wpPostId),
        ),
      );
    linked += 1;
  }
  return linked;
}

export async function runSync(
  ctx: AppContext,
  job: JobContext<SyncPayload>,
): Promise<Record<string, unknown>> {
  const { siteId, db } = job;
  const client = await getSearchConsoleClient(ctx, siteId);
  if (!client) return { skipped: "not_connected" };
  const { property } = client;

  // Rows of another property are removed only once the new one can be read, and then all of its
  // history is pulled, because nothing is stored any more.
  const planned = job.job.steps?.find((s) => s.name === "plan")?.detail as
    | { property?: string }
    | undefined;
  if (planned?.property !== undefined && planned.property !== property) throw propertyChanged();
  const stored = await getDataProperty(db, siteId, property);
  if (stored !== null && stored !== property) {
    const test = await client.testConnection();
    if (!test.ok) throw new SearchConsoleError(test.code, test.error);
    await switchDataProperty(db, siteId, property);
  } else {
    await setDataProperty(db, siteId, property);
  }

  const plan = await job.step("plan", async () => {
    const newest = await getDataEnd(db, siteId);
    const full = job.payload.full === true || newest === null;
    const today = utcDate(new Date());
    const backfillStart = subtractMonths(today, BACKFILL_MONTHS);
    // A normal run re-pulls the last few days (recent data is revised). After an outage it
    // starts a little before the newest stored day, so the days that were missed are filled in,
    // but never further back than the first-sync history.
    const recent = addDays(today, -SYNC_RECENT_DAYS);
    const afterGap = newest ? addDays(newest, -SYNC_OVERLAP_DAYS) : recent;
    // ISO dates compare as strings; Math.min does not apply.
    // biome-ignore lint/complexity/useMathMinMax: strings, not numbers
    const incrementalStart = afterGap < recent ? afterGap : recent;
    const start = full || incrementalStart < backfillStart ? backfillStart : incrementalStart;
    return { full, today, start, property };
  });

  const index = await loadPostIndex(db, siteId);
  const batches = splitRange(plan.start, plan.today, BACKFILL_BATCH_DAYS);
  let rows = 0;
  let matched = 0;
  for (const b of batches) {
    const r = await job.step(`pages:${b.start}..${b.end}`, async () => {
      let total = 0;
      let hit = 0;
      for await (const batch of client.iteratePages(
        { startDate: b.start, endDate: b.end },
        job.signal,
      )) {
        const u = await upsertMetrics(db, siteId, property, batch, index);
        total += u.rows;
        hit += u.matched;
      }
      return { rows: total, matched: hit };
    });
    rows += r.rows;
    matched += r.matched;
  }

  const relinked = await job.step("relink", async () => ({
    pages: await relinkUnmatched(db, siteId, index),
  }));

  const periods = await job.step("periods", async () => {
    const end = await getDataEnd(db, siteId);
    if (!end) return null;
    const w = windowsEndingAt(end, QUERY_WINDOW_DAYS);
    return { current: w.current, previous: w.previous };
  });

  let queryRows = 0;
  if (periods) {
    // Until a sync finishes, no window is marked complete (rows from a first run that fails
    // part-way must not be read as a current window).
    if (!(await hasQueryWindow(db, siteId))) {
      const [anyQueries] = await db
        .select({ id: searchQueries.id })
        .from(searchQueries)
        .where(eq(searchQueries.siteId, siteId))
        .limit(1);
      if (!anyQueries) await setQueryWindow(db, siteId, { current: null, previous: null });
    }
    for (const [label, period] of [
      ["current", periods.current],
      ["previous", periods.previous],
    ] as const) {
      // One property-wide query per period, paged. Pages that are not posts are dropped and
      // the best queries of each post are kept, so nothing depends on the number of posts.
      const n = await job.step(`queries:${label}`, async () => {
        const top = new Map<string, QueryRow[]>();
        for await (const batch of client.iteratePageQueries(
          { startDate: period.start, endDate: period.end },
          job.signal,
        )) {
          for (const r of batch) {
            if (r.impressions <= 0 && r.clicks <= 0) continue;
            const postId = matchPostId(index, r.page);
            if (!postId) continue;
            const list = top.get(postId) ?? [];
            list.push(r);
            if (list.length > TOP_QUERIES_PER_PAGE * 2) {
              list.sort(byClicks);
              list.length = TOP_QUERIES_PER_PAGE;
            }
            top.set(postId, list);
          }
        }
        const keep: QueryRow[] = [];
        for (const list of top.values()) {
          list.sort(byClicks);
          keep.push(...list.slice(0, TOP_QUERIES_PER_PAGE));
        }
        await writeForProperty(db, siteId, property, async (tx) => {
          await tx
            .delete(searchQueries)
            .where(
              and(
                eq(searchQueries.siteId, siteId),
                eq(searchQueries.periodStart, period.start),
                eq(searchQueries.periodEnd, period.end),
              ),
            );
          for (let k = 0; k < keep.length; k += INSERT_CHUNK) {
            await tx
              .insert(searchQueries)
              .values(
                keep.slice(k, k + INSERT_CHUNK).map((r) => ({
                  siteId,
                  pageUrl: r.page,
                  query: r.query,
                  periodStart: period.start,
                  periodEnd: period.end,
                  clicks: Math.round(r.clicks),
                  impressions: Math.round(r.impressions),
                  position: r.position,
                })),
              )
              .onConflictDoUpdate({
                target: [
                  searchQueries.siteId,
                  searchQueries.pageUrl,
                  searchQueries.query,
                  searchQueries.periodStart,
                  searchQueries.periodEnd,
                ],
                set: {
                  clicks: sql`excluded.clicks`,
                  impressions: sql`excluded.impressions`,
                  position: sql`excluded.position`,
                },
              });
          }
        });
        return keep.length;
      });
      queryRows += n;
    }
    // Both windows are complete: only now do they become the current ones. Older windows (and
    // rows left by an earlier failed run) are not read by anything, so they are removed.
    await job.step("switch-window", async () => {
      await setQueryWindow(db, siteId, { current: periods.current, previous: periods.previous });
      await db.execute(sql`
        delete from search_queries
        where site_id = ${siteId}
          and not (period_start = ${periods.current.start}::date and period_end = ${periods.current.end}::date)
          and not (period_start = ${periods.previous.start}::date and period_end = ${periods.previous.end}::date)
      `);
      return { done: true };
    });
  }

  await recordEvent(db, {
    siteId,
    type: "performance.synced",
    data: { full: plan.full, rows, matched, query_rows: queryRows },
  });
  return {
    full: plan.full,
    start: plan.start,
    end: plan.today,
    batches: batches.length,
    rows,
    matched_to_posts: matched,
    relinked_pages: relinked.pages,
    query_rows: queryRows,
    finished_at: new Date().toISOString(),
  };
}
