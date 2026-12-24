import type { ExperimentDimension, ExperimentVerdict } from "@scp/shared/performance";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { experiments } from "../../db/schema.js";
import { BOOTSTRAP_RESAMPLES, EXPERIMENT_MIN_GROUP_SIZE } from "./constants.js";
import { type LengthBands, lengthBands } from "./length-bands.js";
import { type ArticleOutcome, getArticleOutcomes } from "./service.js";
import { bootstrapMedianDiff, spread } from "./stats.js";

export type ExperimentRow = typeof experiments.$inferSelect;

export function experimentView(r: ExperimentRow) {
  return {
    id: r.id,
    name: r.name,
    dimension: r.dimension,
    notes: r.notes,
    status: r.status,
    created_at: r.createdAt.toISOString(),
  };
}

export async function createExperiment(
  db: Db,
  siteId: string,
  input: { name: string; dimension: ExperimentDimension; notes?: string },
): Promise<ExperimentRow> {
  const [row] = await db
    .insert(experiments)
    .values({ siteId, name: input.name, dimension: input.dimension, notes: input.notes ?? "" })
    .returning();
  if (!row) throw new Error("experiment insert returned no row");
  return row;
}

export async function listExperiments(db: Db, siteId: string): Promise<ExperimentRow[]> {
  return db
    .select()
    .from(experiments)
    .where(eq(experiments.siteId, siteId))
    .orderBy(desc(experiments.createdAt));
}

export async function getExperiment(
  db: Db,
  siteId: string,
  id: string,
): Promise<ExperimentRow | null> {
  const [row] = await db
    .select()
    .from(experiments)
    .where(and(eq(experiments.siteId, siteId), eq(experiments.id, id)))
    .limit(1);
  return row ?? null;
}

type Spread = { median: number; q1: number; q3: number };
type Diff = { diff: number; low: number; high: number };

export type ExperimentGroup = {
  value: string;
  articles: number;
  low_confidence_articles: number;
  /** Articles that never appeared in Google. They count with zero clicks. */
  never_appeared: number;
  /** Fewer than 8 articles: shown, but left out of the comparison. */
  too_small: boolean;
  clicks: Spread;
  impressions: Spread;
  is_reference: boolean;
  /**
   * Difference of medians against the largest group, with a bootstrap interval at the results'
   * `level`. Null for the largest group and for groups that are too small.
   */
  vs_reference: { clicks: Diff; impressions: Diff } | null;
};

export type ExperimentResults = {
  experiment: ReturnType<typeof experimentView>;
  measure: string;
  /** Confidence level of every interval in percent, adjusted for the number of comparisons. */
  level: number;
  groups: ExperimentGroup[];
  excluded: {
    refresh_articles: number;
    waiting_for_data: number;
    not_tagged: number;
  };
  verdict: ExperimentVerdict;
  reading: string;
};

function groupValue(
  o: ArticleOutcome,
  dimension: string,
  experimentId: string,
  bands: LengthBands,
): string | null {
  const a = o.attributes;
  switch (dimension) {
    case "length_band":
      return bands.byId.get(o.article_id) ?? null;
    case "intent":
      return a.intent;
    case "cluster":
      return a.cluster;
    case "playbook_version":
      return a.playbook_version === null ? null : String(a.playbook_version);
    case "revised":
      return a.revised === null ? null : String(a.revised);
    case "custom":
      return a.experiment[experimentId] ?? null;
    default:
      return null;
  }
}

const MEASURE =
  "Clicks and impressions in days 1 to 28 after a new article's first impression. Articles count once they were online for 60 days. One that never appeared in Google by then counts as zero.";

const round1 = (n: number) => Math.round(n * 10) / 10;

export function summariseGroups(
  experiment: ExperimentRow,
  outcomes: readonly ArticleOutcome[],
  opts: { seed?: number } = {},
): ExperimentResults {
  const excluded = { refresh_articles: 0, waiting_for_data: 0, not_tagged: 0 };
  const byValue = new Map<string, ArticleOutcome[]>();
  // Length bands come from the articles being compared, not from fixed word counts.
  const bands = lengthBands(
    outcomes
      .filter((o) => o.kind === "new" && o.comparable)
      .map((o) => ({ id: o.article_id, words: o.attributes.word_count })),
  );
  for (const o of outcomes) {
    if (o.kind !== "new") {
      excluded.refresh_articles += 1;
      continue;
    }
    if (!o.comparable) {
      excluded.waiting_for_data += 1;
      continue;
    }
    const v = groupValue(o, experiment.dimension, experiment.id, bands);
    if (v === null) {
      excluded.not_tagged += 1;
      continue;
    }
    byValue.set(v, [...(byValue.get(v) ?? []), o]);
  }
  const entries = [...byValue.entries()].sort(
    (a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1),
  );
  const ref = entries[0];
  const seed = opts.seed;
  const tooSmall = (rows: readonly ArticleOutcome[]) => rows.length < EXPERIMENT_MIN_GROUP_SIZE;
  // Every group compared with the largest is one more chance of a false finding, so the 5% risk
  // is divided among them (Bonferroni).
  const comparisons = Math.max(1, entries.filter(([, rows]) => !tooSmall(rows)).length - 1);
  const alpha = 0.05 / comparisons;
  const resamples = Math.min(20_000, Math.max(BOOTSTRAP_RESAMPLES, Math.ceil(20 / alpha)));
  const groups: ExperimentGroup[] = entries.map(([value, rows], idx) => {
    const clicks = rows.map((r) => r.clicks_28);
    const impr = rows.map((r) => r.impressions_28);
    const base = {
      value,
      articles: rows.length,
      low_confidence_articles: rows.filter((r) => r.confidence === "low").length,
      never_appeared: rows.filter((r) => r.never_appeared).length,
      too_small: tooSmall(rows),
      clicks: spread(clicks),
      impressions: spread(impr),
      is_reference: idx === 0,
    };
    if (idx === 0 || !ref || base.too_small) return { ...base, vs_reference: null };
    const refClicks = ref[1].map((r) => r.clicks_28);
    const refImpr = ref[1].map((r) => r.impressions_28);
    const opt = (offset: number) => ({
      resamples,
      alpha,
      ...(seed !== undefined ? { seed: seed + idx * 2 + offset } : {}),
    });
    return {
      ...base,
      vs_reference: {
        clicks: bootstrapMedianDiff(clicks, refClicks, opt(0)),
        impressions: bootstrapMedianDiff(impr, refImpr, opt(1)),
      },
    };
  });

  const level = Math.round((1 - alpha) * 10_000) / 100;
  const { verdict, reading } = judge(groups, experiment.dimension, level);
  return {
    experiment: experimentView(experiment),
    measure: MEASURE,
    level,
    groups,
    excluded,
    verdict,
    reading,
  };
}

/** Why some choices rarely fill two groups. */
const WHY_SMALL: Record<string, string> = {
  playbook_version:
    " Every accepted playbook change starts a new version, so each version has few articles. This comparison needs two versions that were each used for at least 8 articles.",
  cluster:
    " A topic group fills up only when many articles are written about it. This comparison needs two such groups.",
};

const names = (gs: readonly ExperimentGroup[]) => gs.map((g) => `"${g.value}"`).join(", ");

/**
 * Groups that are too small are named and left out; they do not stop the others from being
 * compared. A direction is given only for groups whose interval excludes zero.
 */
function judge(
  groups: readonly ExperimentGroup[],
  dimension: string,
  level: number,
): { verdict: ExperimentVerdict; reading: string } {
  const none = (reading: string) => ({ verdict: "not_enough_data" as const, reading });
  if (groups.length < 2) {
    return none(
      "Not enough data: at least two groups with articles that are old enough to be compared are needed.",
    );
  }
  const reference = groups.find((g) => g.is_reference && !g.too_small);
  const compared = groups.filter((g) => g.vs_reference !== null);
  if (!reference || compared.length === 0) {
    const next = groups.filter((g) => g.too_small)[0] as ExperimentGroup;
    return none(
      `Not enough data: the group "${next.value}" has ${next.articles} article${next.articles === 1 ? "" : "s"}, and at least ${EXPERIMENT_MIN_GROUP_SIZE} in each of two groups are needed before this tool reports a difference.${WHY_SMALL[dimension] ?? ""}`,
    );
  }
  const small = groups.length - compared.length - 1;
  const leftOut =
    small > 0
      ? ` ${small} group${small === 1 ? " has" : "s have"} fewer than ${EXPERIMENT_MIN_GROUP_SIZE} articles and ${small === 1 ? "is" : "are"} not compared.`
      : "";
  const clicksOf = (g: ExperimentGroup) => g.vs_reference?.clicks as Diff;
  const higher = compared.filter((g) => clicksOf(g).low > 0);
  const lower = compared.filter((g) => clicksOf(g).high < 0);
  const unclear = compared.filter((g) => !higher.includes(g) && !lower.includes(g));
  if (unclear.length === compared.length) {
    return none(
      `Not enough data: the difference in clicks between ${names(unclear)} and "${reference.value}" is within what chance alone can produce at these sample sizes.${leftOut}`,
    );
  }
  const numbers = (g: ExperimentGroup) => {
    const d = clicksOf(g);
    return `"${g.value}": median difference ${round1(d.diff)} clicks, ${level}% interval ${round1(d.low)} to ${round1(d.high)}`;
  };
  const say = (gs: readonly ExperimentGroup[], word: string) =>
    gs.length === 0
      ? []
      : [
          `${names(gs)} likely get${gs.length === 1 ? "s" : ""} ${word} clicks in the first 28 days than "${reference.value}" (${gs.map(numbers).join("; ")}).`,
        ];
  const parts = [...say(higher, "more"), ...say(lower, "fewer")];
  if (unclear.length > 0) {
    parts.push(`For ${names(unclear)} the difference is within what chance alone can produce.`);
  }
  const verdict: ExperimentVerdict =
    higher.length === 0 ? "likely_lower" : lower.length === 0 ? "likely_higher" : "mixed";
  return {
    verdict,
    reading: `${parts.join(" ")}${leftOut} This shows a difference between the groups, not that the tested choice caused it.`,
  };
}

export async function getExperimentResults(
  db: Db,
  siteId: string,
  experiment: ExperimentRow,
  opts: { seed?: number } = {},
): Promise<ExperimentResults> {
  return summariseGroups(experiment, await getArticleOutcomes(db, siteId), opts);
}
