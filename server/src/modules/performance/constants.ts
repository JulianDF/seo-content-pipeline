/** Thresholds of the performance module. Every number that decides something is named here. */

/** Data volume: fewer impressions than this in either period is "low". */
export const CONFIDENCE_LOW_BELOW_IMPRESSIONS = 200;
/** Data volume: at least this many impressions in both periods is "high". */
export const CONFIDENCE_HIGH_FROM_IMPRESSIONS = 1000;
/**
 * A change in clicks counts as real when it is this many standard errors from zero. Counts vary
 * by about the square root of their size, so the standard error of a difference is
 * sqrt(before + after).
 */
export const CHANGE_MEDIUM_FROM_ERRORS = 2;
export const CHANGE_HIGH_FROM_ERRORS = 3;
/** Or when there are so many clicks that the change is known to within this share either way. */
export const CHANGE_MEDIUM_MARGIN = 0.1;
export const CHANGE_HIGH_MARGIN = 0.05;

/** A post is declining when clicks fell by at least this share against the previous period... */
export const DECLINE_MIN_RELATIVE_DROP = 0.3;
/** ...and by at least this many clicks. */
export const DECLINE_MIN_CLICKS_LOST = 20;
/** The site's other posts need this many clicks in the previous period to show a site trend. */
export const SITE_TREND_MIN_CLICKS = 100;
/** Posts younger than this many days are not judged. */
export const DECLINE_MIN_POST_AGE_DAYS = 90;
/** A refresh idea rejected within this many days keeps its post out of the proposals. */
export const DECLINE_REJECTED_COOLDOWN_DAYS = 90;
/** The most refresh ideas one weekly run creates. */
export const MAX_REFRESH_PROPOSALS_PER_RUN = 5;

/** Normal sync: re-pull this many days, because recent Search Console data is revised. */
export const SYNC_RECENT_DAYS = 5;
/** After an outage, a normal run starts this many days before the newest stored day. */
export const SYNC_OVERLAP_DAYS = 2;
/** First sync: months of history to pull. */
export const BACKFILL_MONTHS = 16;
/** First sync: days per batch (one job step each). */
export const BACKFILL_BATCH_DAYS = 30;
/** Queries stored per page and period. */
export const TOP_QUERIES_PER_PAGE = 50;
/** Pages whose queries are fetched in one job step. */
export const QUERY_PAGES_PER_STEP = 40;
/** Length of the query windows (current and previous). */
export const QUERY_WINDOW_DAYS = 28;

/** A query overlaps an existing post when that post ranks at this average position or better. */
export const OVERLAP_MAX_POSITION = 20;

/** Experiments: fewer articles than this in any group means "not enough data". */
export const EXPERIMENT_MIN_GROUP_SIZE = 8;
export const BOOTSTRAP_RESAMPLES = 1000;
/** Outcome windows after the first impression: days 1 to 28 and 29 to 56. */
export const OUTCOME_WINDOW_DAYS = 28;
/**
 * Articles are compared only after this many days online with stored data. By then an article
 * that never appeared in Google counts with zero clicks instead of being left out. The same age
 * applies to all, otherwise young articles would count only when they did well early.
 */
export const OUTCOME_MIN_DAYS_LIVE = 60;

export const PAGE_SIZE = 25;
