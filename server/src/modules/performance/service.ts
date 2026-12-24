import type { Confidence } from "@scp/shared/performance";
import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../../config.js";
import {
  createJwtTokenProvider,
  parseServiceAccountKey,
  type ServiceAccountKey,
} from "../../connectors/search-console/auth.js";
import {
  SearchConsoleClient,
  type SearchConsoleClientOptions,
} from "../../connectors/search-console/client.js";
import type { Db } from "../../db/client.js";
import { articles, ideas, jobs, searchMetrics, searchQueries, wpPosts } from "../../db/schema.js";
import { getConnection } from "../../lib/connections.js";
import { getInternalState, setInternalState } from "../../lib/internal-state.js";
import {
  CHANGE_MEDIUM_FROM_ERRORS,
  DECLINE_MIN_CLICKS_LOST,
  DECLINE_MIN_POST_AGE_DAYS,
  DECLINE_MIN_RELATIVE_DROP,
  DECLINE_REJECTED_COOLDOWN_DAYS,
  OUTCOME_MIN_DAYS_LIVE,
  OUTCOME_WINDOW_DAYS,
  OVERLAP_MAX_POSITION,
  SITE_TREND_MIN_CLICKS,
} from "./constants.js";
import { addDays, diffDays, pacificDate, utcDate } from "./dates.js";
import { missingDates } from "./gaps.js";
import { atLeast, changeConfidence, clickDifferenceErrors, confidenceFor } from "./stats.js";
import { normalizeKeyword } from "./urls.js";

export const SYNC_JOB = "performance.sync";
export const PROPOSE_JOB = "performance.propose_refreshes";

// ---- Search Console client ----

type ClientDeps = { db: Db; config: Pick<Config, "appSecret"> };

/**
 * Test seam: options merged into every client this module builds (base URL, token provider,
 * retry delays). It is not settable from the API, because a configurable base URL would let a
 * request carry the bearer token to any host.
 */
type ClientOverrides = Partial<SearchConsoleClientOptions> & {
  /** Replaces the call to Google's token endpoint. */
  tokenFetch?: typeof fetch;
};
let clientOverrides: ClientOverrides | null = null;
export function setSearchConsoleOverrides(o: ClientOverrides | null): void {
  clientOverrides = o;
}

/** The client for the site's stored connection, or null when none is configured. */
export async function getSearchConsoleClient(
  ctx: ClientDeps,
  siteId: string,
): Promise<SearchConsoleClient | null> {
  const conn = await getConnection(ctx, siteId, "search_console");
  if (!conn?.secret) return null;
  const property = conn.config.property;
  if (typeof property !== "string") return null;
  return clientFor(parseServiceAccountKey(conn.secret), property);
}

export function clientFor(key: ServiceAccountKey, property: string): SearchConsoleClient {
  const { tokenFetch, ...overrides } = clientOverrides ?? {};
  return new SearchConsoleClient({
    property,
    clientEmail: key.client_email,
    auth: createJwtTokenProvider(key, tokenFetch ? { fetchImplementation: tokenFetch } : {}),
    ...overrides,
  });
}

// ---- Windows ----

export type Period = { start: string; end: string };

export type PeriodStats = {
  clicks: number;
  impressions: number;
  ctr: number;
  /** Impression-weighted average position, null when there were no impressions. */
  position: number | null;
};

export type PagePerformance = {
  wp_post_id: string;
  wp_id: number;
  url: string;
  title: string;
  published_at: string | null;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  previous: PeriodStats;
  change: {
    clicks_abs: number;
    clicks_rel: number | null;
    impressions_abs: number;
    impressions_rel: number | null;
    /** Current minus previous position. Negative means the post moved up. */
    position_abs: number | null;
  };
  /** Days of the current period on which the page had impressions. */
  days_with_data: number;
  /**
   * How far the change in clicks can be trusted. "low" when chance can explain it, or when a day
   * of either period has no stored data for the whole site: then no change should be shown.
   */
  confidence: Confidence;
  period: { days: number; current: Period; previous: Period };
};

/** The newest date with stored data. Windows end here so that late data does not look like a drop. */
export async function getDataEnd(db: Db, siteId: string): Promise<string | null> {
  const [row] = await db
    .select({ d: sql<string | null>`max(${searchMetrics.date})::text` })
    .from(searchMetrics)
    .where(eq(searchMetrics.siteId, siteId));
  return row?.d ?? null;
}

export function windowsEndingAt(end: string, days: number): { current: Period; previous: Period } {
  return {
    current: { start: addDays(end, -(days - 1)), end },
    previous: { start: addDays(end, -(2 * days - 1)), end: addDays(end, -days) },
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const rel = (cur: number, prev: number): number | null =>
  prev > 0 ? Math.round(((cur - prev) / prev) * 10_000) / 10_000 : null;
const ctrOf = (clicks: number, impressions: number) =>
  impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 10_000 : 0;

export type PagePerformanceOptions = {
  days?: 28 | 90;
  postIds?: string[];
  /** End the windows here instead of at the newest stored date. */
  asOf?: string;
};

export async function getPagePerformance(
  db: Db,
  siteId: string,
  opts: PagePerformanceOptions = {},
): Promise<PagePerformance[]> {
  const days = opts.days ?? 28;
  const end = opts.asOf ?? (await getDataEnd(db, siteId));
  if (!end) return [];
  if (opts.postIds && opts.postIds.length === 0) return [];
  const { current, previous } = windowsEndingAt(end, days);

  const inCur = sql`(${searchMetrics.date} >= ${current.start}::date and ${searchMetrics.date} <= ${current.end}::date)`;
  const inPrev = sql`(${searchMetrics.date} >= ${previous.start}::date and ${searchMetrics.date} <= ${previous.end}::date)`;
  const sumOf = (
    cond: typeof inCur,
    col: typeof searchMetrics.clicks | typeof searchMetrics.impressions,
  ) => sql<number>`coalesce(sum(case when ${cond} then ${col} else 0 end), 0)::float8`;
  const weighted = (cond: typeof inCur) =>
    sql<number>`coalesce(sum(case when ${cond} then ${searchMetrics.position} * ${searchMetrics.impressions} else 0 end), 0)::float8`;

  const agg = await db
    .select({
      id: searchMetrics.wpPostId,
      curClicks: sumOf(inCur, searchMetrics.clicks),
      curImpr: sumOf(inCur, searchMetrics.impressions),
      curPos: weighted(inCur),
      prevClicks: sumOf(inPrev, searchMetrics.clicks),
      prevImpr: sumOf(inPrev, searchMetrics.impressions),
      prevPos: weighted(inPrev),
      daysWithData: sql<number>`count(distinct case when ${inCur} and ${searchMetrics.impressions} > 0 then ${searchMetrics.date} end)::int`,
    })
    .from(searchMetrics)
    .where(
      and(
        eq(searchMetrics.siteId, siteId),
        isNotNull(searchMetrics.wpPostId),
        gte(searchMetrics.date, previous.start),
        lte(searchMetrics.date, current.end),
        opts.postIds ? inArray(searchMetrics.wpPostId, opts.postIds) : undefined,
      ),
    )
    .groupBy(searchMetrics.wpPostId);
  const byPost = new Map(agg.map((a) => [a.id as string, a]));
  const covered =
    (await missingDates(db, siteId, { start: previous.start, end: current.end })) === 0;

  const posts = await db
    .select()
    .from(wpPosts)
    .where(
      and(
        eq(wpPosts.siteId, siteId),
        eq(wpPosts.status, "publish"),
        opts.postIds ? inArray(wpPosts.id, opts.postIds) : undefined,
      ),
    );

  return posts.map((p): PagePerformance => {
    const a = byPost.get(p.id);
    const cur: PeriodStats = {
      clicks: a?.curClicks ?? 0,
      impressions: a?.curImpr ?? 0,
      ctr: ctrOf(a?.curClicks ?? 0, a?.curImpr ?? 0),
      position: a && a.curImpr > 0 ? r2(a.curPos / a.curImpr) : null,
    };
    const prev: PeriodStats = {
      clicks: a?.prevClicks ?? 0,
      impressions: a?.prevImpr ?? 0,
      ctr: ctrOf(a?.prevClicks ?? 0, a?.prevImpr ?? 0),
      position: a && a.prevImpr > 0 ? r2(a.prevPos / a.prevImpr) : null,
    };
    return {
      wp_post_id: p.id,
      wp_id: p.wpId,
      url: p.url,
      title: p.title,
      published_at: p.publishedAt?.toISOString() ?? null,
      ...cur,
      previous: prev,
      change: {
        clicks_abs: cur.clicks - prev.clicks,
        clicks_rel: rel(cur.clicks, prev.clicks),
        impressions_abs: cur.impressions - prev.impressions,
        impressions_rel: rel(cur.impressions, prev.impressions),
        position_abs:
          cur.position !== null && prev.position !== null ? r2(cur.position - prev.position) : null,
      },
      days_with_data: a?.daysWithData ?? 0,
      confidence: covered ? changeConfidence(prev, cur) : "low",
      period: { days, current, previous },
    };
  });
}

// ---- Ranking queries ----

export type RankingQuery = {
  query: string;
  clicks: number;
  impressions: number;
  /** Impression-weighted average position. */
  position: number;
  previous_clicks: number;
  previous_impressions: number;
};

type IndexEntry = RankingQuery & {
  wpPostId: string;
  postTitle: string;
  postUrl: string;
};

export type RankingIndex = {
  /** Current and previous query windows, null when no query data is stored. */
  periods: { current: Period; previous: Period | null } | null;
  byKeyword: Map<string, IndexEntry[]>;
  byPost: Map<string, IndexEntry[]>;
};

export const EMPTY_RANKING_INDEX: RankingIndex = {
  periods: null,
  byKeyword: new Map(),
  byPost: new Map(),
};

const periodSchema = z.object({ start: z.string(), end: z.string() });
const queryWindowSchema = z.object({
  current: periodSchema.nullable(),
  previous: periodSchema.nullable(),
});
const QUERY_WINDOW_KEY = "performance_query_window";

/**
 * Marks which query windows are complete. The sync writes new rows first and moves the marker
 * only when every window was written, so a failed run never leaves a half-filled window current.
 */
export async function setQueryWindow(
  db: Db,
  siteId: string,
  w: { current: Period | null; previous: Period | null },
): Promise<void> {
  await setInternalState(db, siteId, QUERY_WINDOW_KEY, w);
}

/** True when the marker exists (the sync has run since it was introduced). */
export async function hasQueryWindow(db: Db, siteId: string): Promise<boolean> {
  return (await getInternalState(db, siteId, QUERY_WINDOW_KEY, queryWindowSchema)) !== null;
}

/**
 * The current and previous query windows. With the sync's marker, those are the complete
 * windows. Without a marker (data written before the marker existed) the two newest stored
 * windows are used.
 */
export async function getQueryPeriods(
  db: Db,
  siteId: string,
): Promise<{ current: Period; previous: Period | null } | null> {
  const marker = await getInternalState(db, siteId, QUERY_WINDOW_KEY, queryWindowSchema);
  if (marker) {
    if (!marker.current) return null;
    return { current: marker.current, previous: marker.previous };
  }
  const rows = await db
    .selectDistinct({ start: searchQueries.periodStart, end: searchQueries.periodEnd })
    .from(searchQueries)
    .where(eq(searchQueries.siteId, siteId))
    .orderBy(desc(searchQueries.periodEnd))
    .limit(2);
  const cur = rows[0];
  if (!cur) return null;
  const prev = rows[1];
  return {
    current: { start: cur.start, end: cur.end },
    previous:
      prev && prev.end === addDays(cur.start, -1) ? { start: prev.start, end: prev.end } : null,
  };
}

/**
 * Loads what posts rank for in the current query window. Costs one small query when no data is
 * stored. Posts are joined through the page addresses the metrics sync already matched.
 */
export async function loadRankingIndex(
  db: Db,
  siteId: string,
  opts: { postId?: string } = {},
): Promise<RankingIndex> {
  const periods = await getQueryPeriods(db, siteId);
  if (!periods) return EMPTY_RANKING_INDEX;
  const pages = await db
    .select({
      url: searchMetrics.pageUrl,
      postId: searchMetrics.wpPostId,
      title: wpPosts.title,
      postUrl: wpPosts.url,
    })
    .from(searchMetrics)
    .innerJoin(wpPosts, eq(wpPosts.id, searchMetrics.wpPostId))
    .where(
      and(
        eq(searchMetrics.siteId, siteId),
        isNotNull(searchMetrics.wpPostId),
        opts.postId ? eq(searchMetrics.wpPostId, opts.postId) : undefined,
      ),
    )
    // An address that moved to another post belongs to the post it was linked to last.
    .groupBy(searchMetrics.pageUrl, searchMetrics.wpPostId, wpPosts.title, wpPosts.url)
    .orderBy(sql`max(${searchMetrics.date})`);
  const pageToPost = new Map(pages.map((p) => [p.url, p]));
  if (pageToPost.size === 0) return { ...EMPTY_RANKING_INDEX, periods };

  const ends = [periods.current.end, ...(periods.previous ? [periods.previous.end] : [])];
  const rows = await db
    .select()
    .from(searchQueries)
    .where(and(eq(searchQueries.siteId, siteId), inArray(searchQueries.periodEnd, ends)));

  type Acc = {
    post: { postId: string; title: string; postUrl: string };
    query: string;
    clicks: number;
    impressions: number;
    posImpr: number;
    pClicks: number;
    pImpr: number;
  };
  const acc = new Map<string, Acc>();
  for (const r of rows) {
    const page = pageToPost.get(r.pageUrl);
    if (!page?.postId) continue;
    const norm = normalizeKeyword(r.query);
    if (norm === "") continue;
    const k = `${page.postId}\u0000${norm}`;
    const a = acc.get(k) ?? {
      post: { postId: page.postId, title: page.title, postUrl: page.postUrl },
      query: r.query,
      clicks: 0,
      impressions: 0,
      posImpr: 0,
      pClicks: 0,
      pImpr: 0,
    };
    if (r.periodEnd === periods.current.end) {
      a.clicks += r.clicks;
      a.impressions += r.impressions;
      a.posImpr += r.position * r.impressions;
    } else {
      a.pClicks += r.clicks;
      a.pImpr += r.impressions;
    }
    acc.set(k, a);
  }
  const byKeyword = new Map<string, IndexEntry[]>();
  const byPost = new Map<string, IndexEntry[]>();
  for (const [k, a] of acc) {
    if (a.impressions === 0 && a.pImpr === 0) continue;
    const entry: IndexEntry = {
      wpPostId: a.post.postId,
      postTitle: a.post.title,
      postUrl: a.post.postUrl,
      query: a.query,
      clicks: a.clicks,
      impressions: a.impressions,
      position: a.impressions > 0 ? r2(a.posImpr / a.impressions) : 0,
      previous_clicks: a.pClicks,
      previous_impressions: a.pImpr,
    };
    const norm = k.slice(k.indexOf("\u0000") + 1);
    byKeyword.set(norm, [...(byKeyword.get(norm) ?? []), entry]);
    byPost.set(entry.wpPostId, [...(byPost.get(entry.wpPostId) ?? []), entry]);
  }
  return { periods, byKeyword, byPost };
}

export type LosingQuery = { query: string; clicks_before: number; clicks_after: number };

/**
 * The queries of one post that lost the most clicks against the previous window, those that no
 * longer appear at all included.
 */
export async function getLosingQueries(
  db: Db,
  siteId: string,
  wpPostId: string,
  limit: number,
): Promise<LosingQuery[]> {
  const index = await loadRankingIndex(db, siteId, { postId: wpPostId });
  const lost = (e: IndexEntry) => e.previous_clicks - e.clicks;
  return (index.byPost.get(wpPostId) ?? [])
    .filter((e) => lost(e) > 0)
    .sort((a, b) => lost(b) - lost(a) || (a.query < b.query ? -1 : 1))
    .slice(0, limit)
    .map((e) => ({
      query: e.query,
      clicks_before: e.previous_clicks,
      clicks_after: e.clicks,
    }));
}

/** Top queries of one post in the current window, most clicks first. */
export async function getRankingQueries(
  db: Db,
  siteId: string,
  wpPostId: string,
  opts: { limit?: number } = {},
): Promise<RankingQuery[]> {
  const index = await loadRankingIndex(db, siteId, { postId: wpPostId });
  return (index.byPost.get(wpPostId) ?? [])
    .filter((e) => e.impressions > 0)
    .sort(
      (a, b) =>
        b.clicks - a.clicks || b.impressions - a.impressions || (a.query < b.query ? -1 : 1),
    )
    .slice(0, opts.limit ?? 20)
    .map(({ query, clicks, impressions, position, previous_clicks, previous_impressions }) => ({
      query,
      clicks,
      impressions,
      position,
      previous_clicks,
      previous_impressions,
    }));
}

export type RankingOverlap = {
  wp_post_id: string;
  post_title: string;
  post_url: string;
  query: string;
  position: number;
  clicks: number;
  impressions: number;
};

/**
 * The existing post that already ranks for a keyword: a query that matches the keyword (Unicode
 * normalised) with impressions and an average position of 20 or better in the current window.
 * The best position wins. Null when there is no data or no match.
 */
export function findRankingOverlap(index: RankingIndex, keyword: string): RankingOverlap | null {
  const norm = normalizeKeyword(keyword);
  if (norm === "") return null;
  const hits = (index.byKeyword.get(norm) ?? []).filter(
    (e) => e.impressions > 0 && e.position > 0 && e.position <= OVERLAP_MAX_POSITION,
  );
  hits.sort((a, b) => a.position - b.position || b.impressions - a.impressions);
  const best = hits[0];
  return best
    ? {
        wp_post_id: best.wpPostId,
        post_title: best.postTitle,
        post_url: best.postUrl,
        query: best.query,
        position: best.position,
        clicks: best.clicks,
        impressions: best.impressions,
      }
    : null;
}

// ---- Article outcomes ----

export type OutcomeAttributes = {
  cluster: string | null;
  /**
   * Words of the post in WordPress, not of the first draft. Its band is derived from all
   * articles analysed together. Null when the post has no readable text.
   */
  word_count: number | null;
  intent: string | null;
  playbook_version: number | string | null;
  revised: boolean | null;
  sources_verified: number | null;
  experiment: Record<string, string>;
};

export type ArticleOutcome = {
  article_id: string;
  kind: "new" | "refresh";
  wp_post_id: string;
  title: string;
  attributes: OutcomeAttributes;
  target_keyword: string;
  pushed_at: string;
  days_since_push: number;
  /** First date on or after the push with impressions. Day 1 of both windows. */
  first_impression_date: string | null;
  /** Days 1 to 28 after the first impression (the first date is day 1). */
  clicks_28: number;
  impressions_28: number;
  /** Days 29 to 56. */
  clicks_29_56: number;
  impressions_29_56: number;
  /** False while stored data does not yet reach the end of the window. */
  window_28_complete: boolean;
  window_29_56_complete: boolean;
  /** Online for 60 days with stored data and never shown in Google. Its zeros are results. */
  never_appeared: boolean;
  /**
   * Whether the article may be compared with others: online long enough, and either its first 28
   * days are complete or it never appeared.
   */
  comparable: boolean;
  /** Average position for the target keyword in the current query window, if it appears. */
  keyword_position: number | null;
  confidence: Confidence;
};

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function outcomeAttributes(
  raw: Record<string, unknown>,
  publishedWords: number,
): OutcomeAttributes {
  const exp: Record<string, string> = {};
  const e = raw.experiment;
  if (typeof e === "object" && e !== null && !Array.isArray(e)) {
    for (const [k, v] of Object.entries(e)) if (typeof v === "string" && v !== "") exp[k] = v;
  }
  const pv = raw.playbook_version;
  return {
    cluster: str(raw.cluster_name) ?? str(raw.cluster_id),
    word_count: publishedWords > 0 ? publishedWords : null,
    intent: str(raw.intent),
    playbook_version: typeof pv === "number" || typeof pv === "string" ? pv : null,
    revised: typeof raw.revised === "boolean" ? raw.revised : null,
    sources_verified: numOrNull(raw.sources_verified),
    experiment: exp,
  };
}

export async function getArticleOutcomes(
  db: Db,
  siteId: string,
  opts: { now?: Date } = {},
): Promise<ArticleOutcome[]> {
  const now = opts.now ?? new Date();
  const pushed = await db
    .select({
      id: articles.id,
      kind: articles.kind,
      title: articles.title,
      attributes: articles.attributes,
      targetKeyword: articles.targetKeyword,
      pushedAt: articles.pushedAt,
      postId: wpPosts.id,
      postStatus: wpPosts.status,
      publishedAt: wpPosts.publishedAt,
      publishedWords: wpPosts.wordCount,
    })
    .from(articles)
    .innerJoin(
      wpPosts,
      and(eq(wpPosts.siteId, articles.siteId), eq(wpPosts.wpId, articles.wpPostId)),
    )
    .where(
      and(eq(articles.siteId, siteId), isNotNull(articles.pushedAt), isNotNull(articles.wpPostId)),
    );
  if (pushed.length === 0) return [];
  const dataEnd = await getDataEnd(db, siteId);
  // Search Console dates are Pacific, so the push date is the Pacific calendar date.
  const earliest = pushed.map((a) => pacificDate(a.pushedAt as Date)).sort()[0] as string;
  const postIds = [...new Set(pushed.map((p) => p.postId))];
  const metricRows = await db
    .select({
      postId: searchMetrics.wpPostId,
      date: sql<string>`${searchMetrics.date}::text`,
      clicks: searchMetrics.clicks,
      impressions: searchMetrics.impressions,
    })
    .from(searchMetrics)
    .where(
      and(
        eq(searchMetrics.siteId, siteId),
        inArray(searchMetrics.wpPostId, postIds),
        gte(searchMetrics.date, earliest),
      ),
    );
  const perPost = new Map<string, Map<string, { clicks: number; impressions: number }>>();
  for (const r of metricRows) {
    if (!r.postId) continue;
    const days = perPost.get(r.postId) ?? new Map();
    const d = days.get(r.date) ?? { clicks: 0, impressions: 0 };
    d.clicks += r.clicks;
    d.impressions += r.impressions;
    days.set(r.date, d);
    perPost.set(r.postId, days);
  }
  const rankings = await loadRankingIndex(db, siteId);
  const storedDays = (
    await db
      .selectDistinct({ date: sql<string>`${searchMetrics.date}::text` })
      .from(searchMetrics)
      .where(and(eq(searchMetrics.siteId, siteId), gte(searchMetrics.date, earliest)))
  ).map((r) => r.date);

  return pushed.map((a): ArticleOutcome => {
    const pushedAt = a.pushedAt as Date;
    const pushDate = pacificDate(pushedAt);
    const days =
      perPost.get(a.postId) ?? new Map<string, { clicks: number; impressions: number }>();
    const first =
      [...days.entries()]
        .filter(([d, v]) => d >= pushDate && v.impressions > 0)
        .map(([d]) => d)
        .sort()[0] ?? null;
    let c1 = 0;
    let i1 = 0;
    let c2 = 0;
    let i2 = 0;
    if (first) {
      const w1End = addDays(first, OUTCOME_WINDOW_DAYS - 1);
      const w2End = addDays(first, 2 * OUTCOME_WINDOW_DAYS - 1);
      for (const [d, v] of days) {
        if (d >= first && d <= w1End) {
          c1 += v.clicks;
          i1 += v.impressions;
        } else if (d > w1End && d <= w2End) {
          c2 += v.clicks;
          i2 += v.impressions;
        }
      }
    }
    const w1Complete =
      first !== null && dataEnd !== null && dataEnd >= addDays(first, OUTCOME_WINDOW_DAYS - 1);
    const w2Complete =
      first !== null && dataEnd !== null && dataEnd >= addDays(first, 2 * OUTCOME_WINDOW_DAYS - 1);
    // A push makes a draft, which a person publishes later.
    const publishDate = a.publishedAt ? pacificDate(a.publishedAt) : pushDate;
    // biome-ignore lint/complexity/useMathMinMax: ISO dates, not numbers
    const liveFrom = publishDate > pushDate ? publishDate : pushDate;
    const daysLive = storedDays.filter((d) => d >= liveFrom).length;
    const oldEnough = daysLive >= OUTCOME_MIN_DAYS_LIVE;
    const neverAppeared = oldEnough && first === null && a.postStatus === "publish";
    const kw = normalizeKeyword(a.targetKeyword);
    const kwEntry = kw
      ? (rankings.byKeyword.get(kw) ?? []).find((e) => e.wpPostId === a.postId && e.impressions > 0)
      : undefined;
    return {
      article_id: a.id,
      kind: a.kind,
      wp_post_id: a.postId,
      title: a.title,
      attributes: outcomeAttributes(a.attributes, a.publishedWords),
      target_keyword: a.targetKeyword,
      pushed_at: pushedAt.toISOString(),
      days_since_push: Math.max(0, diffDays(pushDate, pacificDate(now))),
      first_impression_date: first,
      clicks_28: c1,
      impressions_28: i1,
      clicks_29_56: c2,
      impressions_29_56: i2,
      window_28_complete: w1Complete,
      window_29_56_complete: w2Complete,
      never_appeared: neverAppeared,
      comparable: oldEnough && (w1Complete || neverAppeared),
      keyword_position: kwEntry ? kwEntry.position : null,
      confidence: confidenceFor(w2Complete ? [i1, i2] : [i1]),
    };
  });
}

// ---- Declining posts ----

/** Clicks of the site's other posts in the two periods, or null when too few to show a trend. */
export type SiteTrend = { clicks_before: number; clicks_after: number } | null;

export type DecliningPost = PagePerformance & {
  clicks_lost: number;
  /** Share of the previous clicks that was lost, for example 0.45. */
  relative_drop: number;
  site_trend: SiteTrend;
};

/**
 * Posts that lost clicks beyond what the rest of the site lost. `perf` must hold all posts of
 * the site. A post counts when its clicks fell by at least 30% and 20 clicks against its own
 * previous period, and also against what it would have had if it had followed the site's other
 * posts. A growing site does not raise that expectation: a steady post is not declining. When the
 * other posts have too few clicks to show a trend, `site_trend` is null and only the post's own
 * change counts.
 */
export function selectDeclining(
  perf: readonly PagePerformance[],
  minConfidence: Confidence = "medium",
): DecliningPost[] {
  const total = (f: (p: PagePerformance) => number) => perf.reduce((n, p) => n + f(p), 0);
  const allBefore = total((p) => p.previous.clicks);
  const allAfter = total((p) => p.clicks);
  const fell = (from: number, to: number) =>
    from - to >= DECLINE_MIN_CLICKS_LOST && (from - to) / from >= DECLINE_MIN_RELATIVE_DROP;
  return perf.flatMap((p) => {
    const before = p.previous.clicks;
    if (!atLeast(p.confidence, minConfidence) || !fell(before, p.clicks)) return [];
    const others = { clicks_before: allBefore - before, clicks_after: allAfter - p.clicks };
    const trend = others.clicks_before >= SITE_TREND_MIN_CLICKS ? others : null;
    const expected = trend
      ? before * Math.min(1, trend.clicks_after / trend.clicks_before)
      : before;
    if (!fell(expected, p.clicks)) return [];
    if (clickDifferenceErrors(expected, p.clicks) < CHANGE_MEDIUM_FROM_ERRORS) return [];
    return [
      {
        ...p,
        clicks_lost: before - p.clicks,
        relative_drop: Math.round(((before - p.clicks) / before) * 10_000) / 10_000,
        site_trend: trend,
      },
    ];
  });
}

export type DecliningOptions = {
  asOf?: string;
  now?: Date;
  minConfidence?: Confidence;
};

/** Article states in which a refresh is still being worked on (the writer's open drafts). */
const OPEN_ARTICLE_STATUSES = ["queued", "working", "outline_review", "review", "failed"] as const;

/**
 * Posts that must not get a new refresh idea right now:
 * - an open refresh idea, or an accepted one that has no article yet;
 * - a refresh article that is still open (queued, working, in review or failed);
 * - a refresh article pushed or archived less than 90 days ago (cooldown from `pushed_at`, or
 *   from the archive time);
 * - a refresh idea rejected less than 90 days ago.
 * An accepted idea stops blocking as soon as its article is finished and the cooldown is over.
 */
export async function refreshBlockedPosts(
  db: Db,
  siteId: string,
  postIds: readonly string[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const blocked = new Set<string>();
  if (postIds.length === 0) return blocked;
  const ids = [...postIds];
  const cooldownStart = new Date(now.getTime() - DECLINE_REJECTED_COOLDOWN_DAYS * 86_400_000);
  const refreshIdeas = await db
    .select({
      id: ideas.id,
      postId: ideas.refreshPostId,
      status: ideas.status,
      decidedAt: ideas.decidedAt,
    })
    .from(ideas)
    .where(
      and(eq(ideas.siteId, siteId), eq(ideas.kind, "refresh"), inArray(ideas.refreshPostId, ids)),
    );
  const refreshArticles = await db
    .select({
      ideaId: articles.ideaId,
      postId: articles.refreshPostId,
      status: articles.status,
      pushedAt: articles.pushedAt,
      updatedAt: articles.updatedAt,
    })
    .from(articles)
    .where(
      and(
        eq(articles.siteId, siteId),
        eq(articles.kind, "refresh"),
        inArray(articles.refreshPostId, ids),
      ),
    );
  const withArticle = new Set(refreshArticles.map((a) => a.ideaId).filter((x) => x !== null));
  for (const i of refreshIdeas) {
    if (!i.postId) continue;
    if (i.status === "open") blocked.add(i.postId);
    if (i.status === "accepted" && !withArticle.has(i.id)) blocked.add(i.postId);
    if (i.status === "rejected" && i.decidedAt && i.decidedAt >= cooldownStart) {
      blocked.add(i.postId);
    }
  }
  for (const a of refreshArticles) {
    if (!a.postId) continue;
    if ((OPEN_ARTICLE_STATUSES as readonly string[]).includes(a.status)) {
      blocked.add(a.postId);
    } else if (a.status === "pushed" || a.status === "archived") {
      const since = a.status === "pushed" ? (a.pushedAt ?? a.updatedAt) : a.updatedAt;
      if (since >= cooldownStart) blocked.add(a.postId);
    }
  }
  return blocked;
}

export type DecliningGaps = { current_missing: number; previous_missing: number };

/**
 * Days with no stored data for the whole site inside the two windows decline detection compares.
 * Null when nothing is stored. A gap makes a drop look bigger than it is, so nothing is judged.
 */
export async function decliningDataGaps(
  db: Db,
  siteId: string,
  opts: { asOf?: string; days?: number } = {},
): Promise<DecliningGaps | null> {
  const end = opts.asOf ?? (await getDataEnd(db, siteId));
  if (!end) return null;
  const { current, previous } = windowsEndingAt(end, opts.days ?? 28);
  return {
    current_missing: await missingDates(db, siteId, current),
    previous_missing: await missingDates(db, siteId, previous),
  };
}

/**
 * Posts whose clicks in the last 28 days fell against the 28 days before, and by more than the
 * rest of the site (see `selectDeclining`), with at least medium confidence. Left out: posts younger than 90 days,
 * posts blocked by an open idea, an open refresh article or a recent decision (see
 * `refreshBlockedPosts`), and everything when either window has days with no stored data.
 */
export async function findDecliningPosts(
  db: Db,
  siteId: string,
  opts: DecliningOptions = {},
): Promise<DecliningPost[]> {
  const now = opts.now ?? new Date();
  const gaps = await decliningDataGaps(db, siteId, opts.asOf ? { asOf: opts.asOf } : {});
  if (gaps && (gaps.current_missing > 0 || gaps.previous_missing > 0)) return [];
  const perf = await getPagePerformance(db, siteId, {
    days: 28,
    ...(opts.asOf ? { asOf: opts.asOf } : {}),
  });
  const candidates = selectDeclining(perf, opts.minConfidence).filter((p) => {
    if (!p.published_at) return false;
    return diffDays(utcDate(new Date(p.published_at)), utcDate(now)) >= DECLINE_MIN_POST_AGE_DAYS;
  });
  if (candidates.length === 0) return [];
  const blocked = await refreshBlockedPosts(
    db,
    siteId,
    candidates.map((c) => c.wp_post_id),
    now,
  );

  return candidates
    .filter((c) => !blocked.has(c.wp_post_id))
    .sort((a, b) => b.clicks_lost - a.clicks_lost || (a.wp_post_id < b.wp_post_id ? -1 : 1));
}

// ---- Sync status ----

/** Finish time of the newest sync that ran (not skipped). */
export async function getLastSyncAt(db: Db, siteId: string): Promise<string | null> {
  const rows = await db
    .select({ at: jobs.finishedAt, result: jobs.result })
    .from(jobs)
    .where(and(eq(jobs.siteId, siteId), eq(jobs.type, SYNC_JOB), eq(jobs.status, "succeeded")))
    .orderBy(desc(jobs.finishedAt))
    .limit(10);
  for (const r of rows) {
    const res = r.result as { skipped?: unknown } | null;
    if (r.at && !res?.skipped) return r.at.toISOString();
  }
  return null;
}
