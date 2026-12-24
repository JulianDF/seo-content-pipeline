import type { NotEnforcedItem, ProposedChange, Rule } from "@scp/shared/playbook";
import { z } from "zod";
import { recordEvent } from "../../lib/events.js";
import { getSetting } from "../../settings/store.js";
import { notify } from "../notifications/service.js";
import { BOOTSTRAP_RESAMPLES, EXPERIMENT_MIN_GROUP_SIZE } from "../performance/constants.js";
import {
  describeBand,
  isLengthBand,
  type LengthBand,
  type LengthCuts,
  lengthBands,
} from "../performance/length-bands.js";
import { type ArticleOutcome, getArticleOutcomes } from "../performance/service.js";
import { bootstrapMedianDiff, median } from "../performance/stats.js";
import { createProposal, getActiveRules } from "../playbook/store.js";
import type { AppContext } from "../types.js";
import {
  changeKeyOf,
  listRejectedChanges,
  PERFORMANCE_RUN_EVENT,
  plural,
  rejectionBlock,
  SMALL_SAMPLE,
} from "./common.js";
import { pendingChanges } from "./propose.js";

export const performancePayloadSchema = z.object({}).passthrough();

/** Groups need this many articles with a complete 28-day window. */
export const MIN_GROUP = EXPERIMENT_MIN_GROUP_SIZE;
/** Fixed so the same data gives the same interval. */
const SEED = 20261220;
const PERFORMANCE_RULE_KEY = "length-from-performance";

export const DIMENSIONS = ["length_band", "intent", "playbook_version"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export type GroupStat = {
  value: string;
  n: number;
  median_clicks: number;
  /** Articles that never appeared in Google and count with zero clicks. */
  never_appeared: number;
};
export type Finding = {
  dimension: Dimension;
  /** Confidence level of the interval, in percent, after the Bonferroni adjustment. */
  level: number;
  better: GroupStat;
  worse: GroupStat;
  diff: number;
  low: number;
  high: number;
};

export type Analysis = {
  /** New articles old enough to be compared, those that never appeared in Google included. */
  articles: number;
  groups: Record<Dimension, GroupStat[]>;
  /**
   * Pairs of groups of at least MIN_GROUP articles whose interval excludes zero. Every interval
   * is Bonferroni-adjusted for the number of comparisons made in the run.
   */
  findings: Finding[];
  /** Pairs that were compared but whose interval includes zero. */
  inconclusive: number;
  /** Pairwise comparisons made across all dimensions in this run. */
  comparisons: number;
  /** Groups with at least MIN_GROUP articles, per dimension. */
  eligible: Record<Dimension, string[]>;
  /** Tercile cut points of the analysed articles' word counts; null when too few to split. */
  length_cuts: LengthCuts | null;
};

function dimensionValue(
  o: ArticleOutcome,
  d: Dimension,
  bands: Map<string, LengthBand | null>,
): string | null {
  if (d === "length_band") return bands.get(o.article_id) ?? null;
  const v = o.attributes[d];
  return v === null || v === undefined || v === "" ? null : String(v);
}

/**
 * Compares groups by median clicks in days 1 to 28 after the first impression, using all new
 * articles that are old enough (see `ArticleOutcome.comparable`). Pure, so the thresholds can be tested directly.
 */
export function analyzeOutcomes(outcomes: readonly ArticleOutcome[]): Analysis {
  // Refreshes of old posts have a different history from new articles and are not comparable.
  const usable = outcomes.filter((o) => o.kind === "new" && o.comparable);
  // Length bands are terciles of the word counts of these same articles.
  const bands = lengthBands(
    usable.map((o) => ({ id: o.article_id, words: o.attributes.word_count })),
  );
  const groups = {} as Record<Dimension, GroupStat[]>;
  const eligible = {} as Record<Dimension, string[]>;
  const values = {} as Record<Dimension, Map<string, number[]>>;
  for (const d of DIMENSIONS) {
    const by = new Map<string, number[]>();
    const never = new Map<string, number>();
    for (const o of usable) {
      const v = dimensionValue(o, d, bands.byId);
      if (v === null) continue;
      by.set(v, [...(by.get(v) ?? []), o.clicks_28]);
      if (o.never_appeared) never.set(v, (never.get(v) ?? 0) + 1);
    }
    values[d] = by;
    groups[d] = [...by.entries()]
      .map(([value, xs]) => ({
        value,
        n: xs.length,
        median_clicks: median(xs),
        never_appeared: never.get(value) ?? 0,
      }))
      .sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
    eligible[d] = groups[d].filter((s) => s.n >= MIN_GROUP).map((s) => s.value);
  }
  // Every pair of eligible groups in every dimension is a comparison, so the 5% risk of a
  // false finding is divided among all of them (Bonferroni).
  const comparisons = DIMENSIONS.reduce(
    (n, d) => n + (eligible[d].length * (eligible[d].length - 1)) / 2,
    0,
  );
  const alpha = comparisons > 0 ? 0.05 / comparisons : 0.05;
  // Enough resamples to estimate the tails of a narrow interval.
  const resamples = Math.min(20_000, Math.max(BOOTSTRAP_RESAMPLES, Math.ceil(20 / alpha)));
  const level = Math.round((1 - alpha) * 10_000) / 100;
  const findings: Finding[] = [];
  let inconclusive = 0;
  for (const d of DIMENSIONS) {
    const names = eligible[d];
    const by = values[d];
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const a = by.get(names[i] as string) ?? [];
        const b = by.get(names[j] as string) ?? [];
        const r = bootstrapMedianDiff(a, b, { resamples, seed: SEED, alpha });
        if (r.low > 0 || r.high < 0) {
          const ga = groups[d].find((s) => s.value === names[i]) as GroupStat;
          const gb = groups[d].find((s) => s.value === names[j]) as GroupStat;
          findings.push(
            r.low > 0
              ? {
                  dimension: d,
                  level,
                  better: ga,
                  worse: gb,
                  diff: r.diff,
                  low: r.low,
                  high: r.high,
                }
              : {
                  dimension: d,
                  level,
                  better: gb,
                  worse: ga,
                  diff: -r.diff,
                  low: -r.high,
                  high: -r.low,
                },
          );
        } else {
          inconclusive += 1;
        }
      }
    }
  }
  return {
    articles: usable.length,
    groups,
    findings,
    inconclusive,
    comparisons,
    eligible,
    length_cuts: bands.cuts,
  };
}

const CONFOUNDERS =
  "This is an observational comparison, not an experiment: the groups can differ in the age of the articles (older posts have had longer to settle in search), in topic mix and search demand, and in season, any of which could explain the difference.";

const r1 = (x: number) => Math.round(x * 10) / 10;

const sizeText = (g: GroupStat) =>
  `${plural(g.n, "article")}${g.never_appeared > 0 ? `, ${g.never_appeared} never shown in Google` : ""}`;

function findingText(f: Finding, comparisons: number): string {
  return `Median clicks in days 1 to 28 after the first impression: ${f.dimension} "${f.better.value}" ${r1(f.better.median_clicks)} (${sizeText(f.better)}) against "${f.worse.value}" ${r1(f.worse.median_clicks)} (${sizeText(f.worse)}). Difference of medians ${r1(f.diff)}, ${f.level}% bootstrap interval ${r1(f.low)} to ${r1(f.high)}, widened (Bonferroni) for the ${plural(comparisons, "comparison")} made in this run.`;
}

const THIRD_OF_LENGTH: Record<LengthBand, string> = {
  short: "the shortest third",
  medium: "the middle third",
  long: "the longest third",
};

/** The band an existing length rule names, read from its text. Null when a person rewrote it. */
function bandInRule(rule: Rule): LengthBand | null {
  const bands = Object.keys(THIRD_OF_LENGTH) as LengthBand[];
  return bands.find((b) => rule.body.includes(THIRD_OF_LENGTH[b])) ?? null;
}

/**
 * The item of the playbook's "not enforced" list that calls word counts unsupported, or null.
 * The items are plain text, so the claim is matched by its words.
 */
export function wordCountsNotEnforced(items: readonly NotEnforcedItem[]): string | null {
  return items.find((i) => /word counts?|article length/i.test(i.claim))?.claim ?? null;
}

export type LengthDecision =
  | { change: ProposedChange; summary: string }
  /** Why nothing is proposed. */
  | { change: null; reason: string };

/**
 * Turns the length comparison into at most one proposed change; other dimensions are reported
 * only. A person decides.
 * - A clear winner becomes a neutral statement of what the site's data shows, unless the playbook
 *   lists word counts as not enforced.
 * - An existing rule is changed only when another third wins. A shift of the cut points or the
 *   article count is not a new finding.
 * - An existing rule is proposed for retirement when the groups are large enough to compare and
 *   the difference it rests on is not found any more.
 */
export function lengthChange(
  analysis: Analysis,
  rules: readonly Rule[],
  notEnforced: readonly NotEnforcedItem[],
): LengthDecision {
  const none = (reason: string) => ({ change: null, reason });
  const cuts = analysis.length_cuts;
  const eligible = analysis.eligible.length_band;
  if (!cuts || eligible.length < 2) {
    return none("There are not enough articles of different lengths to compare.");
  }
  const length = analysis.findings.filter((f) => f.dimension === "length_band");
  // The winning band must beat every other band that was compared (all eligible bands), with
  // the adjusted interval, and lose to none.
  const winner = length.find((f) =>
    eligible
      .filter((v) => v !== f.better.value)
      .every((v) => length.some((g) => g.better.value === f.better.value && g.worse.value === v)),
  );
  const band = winner && isLengthBand(winner.better.value) ? winner.better.value : null;
  const existing = rules.find((r) => r.key === PERFORMANCE_RULE_KEY);
  const unsupported = wordCountsNotEnforced(notEnforced);
  const evidence = {
    kind: "performance",
    metric: "clicks_28",
    analysis_articles: analysis.articles,
    comparisons: analysis.comparisons,
    length_cuts: cuts,
    groups: analysis.groups.length_band,
    findings: length,
  };
  const groupsText = analysis.groups.length_band
    .map((g) => `"${g.value}" ${r1(g.median_clicks)} (${sizeText(g)})`)
    .join(", ");
  const ruleBand = existing ? bandInRule(existing) : null;
  const gone = !band || (ruleBand !== null && ruleBand !== band);

  if (existing && gone && (!band || unsupported)) {
    return {
      change: {
        action: "retire",
        key: existing.key,
        rationale: `This rule rests on a difference in clicks between articles of different length. The latest comparison of ${plural(analysis.articles, "article")} no longer finds that one length does better than every other. Median clicks in days 1 to 28 after the first impression: ${groupsText}.`,
        evidence,
      },
      summary: "The site's data no longer supports the rule about article length.",
    };
  }
  if (!winner || !band) {
    return none("No length did better than every other length it was compared with.");
  }
  if (existing && !gone) {
    return none("The playbook already has a rule with this finding about length.");
  }
  if (unsupported) {
    return none(
      `The playbook lists "${unsupported}" under what is not enforced, so no rule about article length is proposed.`,
    );
  }
  const words = describeBand(band, cuts);
  const small = Math.min(winner.better.n, winner.worse.n) < SMALL_SAMPLE;
  const rationale = `${length
    .filter((f) => f.better.value === band)
    .map((f) => findingText(f, analysis.comparisons))
    .join(
      " ",
    )} ${CONFOUNDERS}${small ? " The groups are small, so treat this as a lead, not a proven effect." : ""} ${plural(analysis.comparisons, "comparison")} were made in this run across all dimensions, so each interval is widened to the ${winner.level}% level. Comparisons with intervals that include zero are not reported as findings (${analysis.inconclusive} such comparisons). The length bands are thirds of this site's own articles: short is under ${cuts.medium_from.toLocaleString("en-US")} words, long is ${cuts.long_from.toLocaleString("en-US")} words or more.`;
  const body = `On this site, articles of ${words} (${THIRD_OF_LENGTH[band]} by length) had a higher median number of clicks in days 1 to 28 after their first impression than the other articles, across ${plural(analysis.articles, "article")}. This is a correlation from the site's own data, not a controlled test.`;
  const why =
    "Measured on this site's own search performance data (observational, not an experiment).";
  const summary = findingText(winner, analysis.comparisons);
  if (existing) {
    return {
      change: {
        action: "modify",
        key: existing.key,
        // Length is decided in the brief, so the planner acts on it, not the writer.
        set: { body, why, set_aside_when: "", acted_by: "planner" },
        rationale,
        evidence,
      },
      summary,
    };
  }
  return {
    change: {
      action: "add",
      rule: {
        key: PERFORMANCE_RULE_KEY,
        title: `Article length and clicks on this site`,
        body,
        why,
        applies_to: "Planning the length of an article.",
        set_aside_when: "",
        evidence_level: "site_data",
        category: "depth",
        acted_by: "planner",
      },
      rationale,
      evidence,
    },
    summary,
  };
}

/** Whether the performance loop has groups large enough to compare, for the summary. */
export async function performanceStatus(
  ctx: Pick<AppContext, "db">,
  siteId: string,
): Promise<{ enough_data: boolean; message: string }> {
  const analysis = analyzeOutcomes(await getArticleOutcomes(ctx.db, siteId));
  const eligible = DIMENSIONS.filter(
    (d) => analysis.groups[d].filter((g) => g.n >= MIN_GROUP).length >= 2,
  );
  if (eligible.length > 0) {
    return {
      enough_data: true,
      message: `Enough to compare ${eligible.join(", ")}: ${plural(analysis.articles, "article")} old enough to compare. A difference is only reported when its interval, widened for the number of comparisons, excludes zero.`,
    };
  }
  return {
    enough_data: false,
    message: `Not enough data yet: ${plural(analysis.articles, "article")} old enough to compare. Comparing two groups needs at least ${MIN_GROUP} articles in each.`,
  };
}

/** The monthly `learning.performance` job. */
export async function runPerformance(
  ctx: AppContext,
  job: {
    siteId: string;
    jobId: string;
    step: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
    now?: Date;
  },
): Promise<Record<string, unknown>> {
  const { db } = ctx;
  const { siteId, jobId } = job;
  const finish = async (data: Record<string, unknown>) => {
    await recordEvent(db, {
      siteId,
      type: PERFORMANCE_RUN_EVENT,
      subjectType: "job",
      subjectId: jobId,
      data: { ok: true, ...data },
    });
    return data;
  };
  const outcomes = await getArticleOutcomes(db, siteId, job.now ? { now: job.now } : {});
  if (outcomes.every((o) => o.first_impression_date === null && !o.never_appeared)) {
    return finish({
      proposal_id: null,
      skipped: "no_performance_data",
      reason:
        "There is no search performance data for pushed articles yet. Connect Search Console and sync it first.",
    });
  }
  const analysis = analyzeOutcomes(outcomes);
  const sizes = Object.fromEntries(
    DIMENSIONS.map((d) => [d, analysis.groups[d].map((g) => `${g.value} ${g.n}`)]),
  );
  const comparable = DIMENSIONS.some(
    (d) => analysis.groups[d].filter((g) => g.n >= MIN_GROUP).length >= 2,
  );
  if (!comparable) {
    return finish({
      proposal_id: null,
      reason: `Not enough data yet: ${plural(analysis.articles, "article")} old enough to compare; comparing two groups needs at least ${MIN_GROUP} articles in each.`,
      group_sizes: sizes,
    });
  }
  const rules = await getActiveRules(db, siteId);
  const proposed = lengthChange(
    analysis,
    rules,
    await getSetting(db, siteId, "playbook_not_enforced"),
  );
  const reported = analysis.findings.map((f) => findingText(f, analysis.comparisons));
  if (proposed.change === null) {
    return finish({
      proposal_id: null,
      reason:
        reported.length === 0
          ? `Groups were compared (${analysis.inconclusive}), but no difference has an interval (widened for ${plural(analysis.comparisons, "comparison")}) that excludes zero.`
          : `Differences were found, but none leads to a change of the playbook. ${proposed.reason} The differences are listed here for a person to read.`,
      findings: reported,
      group_sizes: sizes,
    });
  }
  const { change } = proposed;
  const key = changeKeyOf(change);
  const skippedRejected = rejectionBlock(
    key,
    change.action,
    change.evidence,
    await listRejectedChanges(db, siteId, job.now ?? new Date()),
  );
  if (skippedRejected) {
    return finish({
      proposal_id: null,
      reason: `Not proposed again: ${skippedRejected}.`,
      skipped_rejected: [{ key, action: change.action, reason: skippedRejected }],
      findings: reported,
    });
  }
  if ((await pendingChanges(db, siteId)).some((c) => c.key === key)) {
    return finish({
      proposal_id: null,
      reason: `A change to rule "${key}" is already waiting for review.`,
      findings: reported,
    });
  }
  const proposalId = await job.step("create_proposal", async () => {
    const p = await createProposal(db, siteId, {
      source: "performance",
      summary: `Search performance: ${proposed.summary}`.slice(0, 4000),
      jobId,
      changes: [change],
    });
    await notify(db, {
      siteId,
      kind: "playbook_proposal_pending",
      subjectType: "playbook_proposal",
      subjectId: p.id,
      payload: { summary: p.summary, source: p.source },
    });
    return p.id;
  });
  return finish({ proposal_id: proposalId, findings: reported, group_sizes: sizes });
}
