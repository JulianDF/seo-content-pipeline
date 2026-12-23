/** Thresholds of the performance module. Every number that decides something is named here. */

/** Confidence: fewer impressions than this in either period is "low". */
export const CONFIDENCE_LOW_BELOW_IMPRESSIONS = 200;
/** Confidence: at least this many impressions in both periods is "high". */
export const CONFIDENCE_HIGH_FROM_IMPRESSIONS = 1000;

/** A post is declining when clicks fell by at least this share against the previous period... */
export const DECLINE_MIN_RELATIVE_DROP = 0.3;
/** ...and by at least this many clicks. */
export const DECLINE_MIN_CLICKS_LOST = 20;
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

export const PAGE_SIZE = 25;
