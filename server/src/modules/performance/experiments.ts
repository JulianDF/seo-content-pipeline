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
  clicks: Spread;
  impressions: Spread;
  is_reference: boolean;
  /** Difference of medians against the largest group, with a 95% bootstrap interval. */
  vs_reference: { clicks: Diff; impressions: Diff } | null;
};

export type ExperimentResults = {
  experiment: ReturnType<typeof experimentView>;
  measure: string;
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

const MEASURE = "Clicks and impressions in days 1 to 28 after a new article's first impression.";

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
      .filter((o) => o.kind === "new" && o.window_28_complete)
      .map((o) => ({ id: o.article_id, words: o.attributes.word_count })),
  );
  for (const o of outcomes) {
    if (o.kind !== "new") {
      excluded.refresh_articles += 1;
      continue;
    }
    if (!o.window_28_complete) {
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
  const groups: ExperimentGroup[] = entries.map(([value, rows], idx) => {
    const clicks = rows.map((r) => r.clicks_28);
    const impr = rows.map((r) => r.impressions_28);
    const base = {
      value,
      articles: rows.length,
      low_confidence_articles: rows.filter((r) => r.confidence === "low").length,
      clicks: spread(clicks),
      impressions: spread(impr),
      is_reference: idx === 0,
    };
    if (idx === 0 || !ref) return { ...base, vs_reference: null };
    const refClicks = ref[1].map((r) => r.clicks_28);
    const refImpr = ref[1].map((r) => r.impressions_28);
    const opt = (offset: number) => ({
      resamples: BOOTSTRAP_RESAMPLES,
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

  const { verdict, reading } = judge(groups, ref?.[0] ?? null);
  return {
    experiment: experimentView(experiment),
    measure: MEASURE,
    groups,
    excluded,
    verdict,
    reading,
  };
}

function judge(
  groups: readonly ExperimentGroup[],
  refValue: string | null,
): { verdict: ExperimentVerdict; reading: string } {
  const none = (reading: string) => ({ verdict: "not_enough_data" as const, reading });
  if (groups.length < 2 || refValue === null) {
    return none(
      "Not enough data: at least two groups with articles that have 28 days of data are needed.",
    );
  }
  const smallest = groups.reduce((m, g) => (g.articles < m.articles ? g : m));
  if (smallest.articles < EXPERIMENT_MIN_GROUP_SIZE) {
    return none(
      `Not enough data: the group "${smallest.value}" has ${smallest.articles} article${smallest.articles === 1 ? "" : "s"}, and at least ${EXPERIMENT_MIN_GROUP_SIZE} per group are needed before this tool reports a difference.`,
    );
  }
  const compared = groups.filter((g) => g.vs_reference);
  const spans = compared.filter((g) => {
    const c = g.vs_reference?.clicks;
    return c !== undefined && c.low <= 0 && c.high >= 0;
  });
  if (spans.length > 0) {
    return none(
      `Not enough data: the difference in clicks between "${spans[0]?.value}" and "${refValue}" is within what chance alone can produce at these sample sizes.`,
    );
  }
  const higher = compared.filter((g) => (g.vs_reference?.clicks.diff ?? 0) > 0);
  const lower = compared.filter((g) => (g.vs_reference?.clicks.diff ?? 0) < 0);
  if (higher.length > 0 && lower.length > 0) {
    return none(
      "Not enough data to name one direction: some groups are above and some below the largest group.",
    );
  }
  const g = compared[0] as ExperimentGroup;
  const d = g.vs_reference?.clicks as Diff;
  const dir: ExperimentVerdict = higher.length > 0 ? "likely_higher" : "likely_lower";
  return {
    verdict: dir,
    reading: `${compared.length === 1 ? `"${g.value}"` : "The other groups"} likely get${compared.length === 1 ? "s" : ""} ${dir === "likely_higher" ? "more" : "fewer"} clicks in the first 28 days than "${refValue}" (median difference ${round1(d.diff)} clicks, 95% interval ${round1(d.low)} to ${round1(d.high)}). This shows a difference between the groups, not that the tested choice caused it.`,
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
