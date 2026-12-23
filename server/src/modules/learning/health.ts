import type { RuleHealthRow, RuleHealthStatus } from "@scp/shared/learning";
import type { Rule } from "@scp/shared/playbook";
import { and, desc, eq, gte, isNotNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { articles, playbookRules } from "../../db/schema.js";
import { getInternalState, setInternalState } from "../../lib/internal-state.js";
import { readReport } from "../articles/service.js";
import { getActiveRules } from "../playbook/store.js";
import { MIN_ARTICLES, WINDOW_DAYS, windowStart } from "./common.js";

/**
 * Rule health: how the playbook's rules fare in practice. For each writer rule, over the last
 * 90 days: in how many articles the SEO specialist or the AI editor, whichever reads for that
 * rule, found it applicable, and in how many of those it was met or missed in the end
 * (`editorial_report.rule_assessment`). A rule missed in many different
 * articles may be too broad, in the wrong tier or out of date, so the learning loop proposes
 * revising it (a person decides). Computed in code from stored reports; no model.
 */

/** "Often missed": missed in at least this many different articles... */
export const OFTEN_MISSED_MIN_ARTICLES = MIN_ARTICLES;
/** ...and in at least this share of the articles where the rule applied. */
export const OFTEN_MISSED_MIN_RATE = 0.5;
/** Most articles examined per computation. */
const MAX_ARTICLES = 500;

/** One article's outcome for one rule. */
export type RuleSample = { ruleKey: string; articleId: string; met: boolean };

/** Pure maths of the rule health table, so the thresholds can be tested directly. */
export function summarizeRuleHealth(
  rules: readonly Pick<Rule, "key" | "title" | "tier">[],
  samples: readonly RuleSample[],
): RuleHealthRow[] {
  return rules.map((r) => {
    const mine = samples.filter((s) => s.ruleKey === r.key);
    const assessed = new Set(mine.map((s) => s.articleId)).size;
    const met = new Set(mine.filter((s) => s.met).map((s) => s.articleId)).size;
    const missed = new Set(mine.filter((s) => !s.met).map((s) => s.articleId)).size;
    const rate = assessed === 0 ? null : missed / assessed;
    let status: RuleHealthStatus = "normal";
    if (missed >= OFTEN_MISSED_MIN_ARTICLES && rate !== null && rate >= OFTEN_MISSED_MIN_RATE) {
      status = "often_missed";
    } else if (assessed < OFTEN_MISSED_MIN_ARTICLES) {
      status = "too_few";
    }
    return {
      key: r.key,
      title: r.title,
      tier: r.tier ?? "should",
      assessed,
      met,
      missed,
      missed_rate: rate,
      status,
    };
  });
}

/**
 * Rule health over the last 90 days, from each written article's editorial report. An article
 * counts for a rule only if it was written after the rule's last change, so changing a rule
 * starts its count afresh.
 */
export async function computeRuleHealth(
  db: Db,
  siteId: string,
  now: Date = new Date(),
): Promise<{ rows: RuleHealthRow[]; articles: number; window_days: number }> {
  const rules = await getActiveRules(db, siteId);
  const since = windowStart(now);
  const ruleRows = await db
    .select({
      key: playbookRules.key,
      createdAt: playbookRules.createdAt,
      updatedAt: playbookRules.updatedAt,
    })
    .from(playbookRules)
    .where(eq(playbookRules.siteId, siteId));
  const ruleSince = new Map(
    ruleRows.map((r) => [r.key, Math.max(r.createdAt.getTime(), r.updatedAt.getTime())]),
  );
  const rows = await db
    .select({ id: articles.id, report: articles.editorialReport })
    .from(articles)
    .where(
      and(
        eq(articles.siteId, siteId),
        isNotNull(articles.editorialReport),
        gte(articles.updatedAt, since),
      ),
    )
    .orderBy(desc(articles.updatedAt))
    .limit(MAX_ARTICLES);
  const samples: RuleSample[] = [];
  let counted = 0;
  for (const a of rows) {
    const report = readReport(a.report);
    if (!report || report.final_version_id === null || report.rule_assessment.length === 0)
      continue;
    const writtenAt = Date.parse(report.generated_at);
    counted += 1;
    for (const x of report.rule_assessment) {
      if (x.result === "not_applicable") continue;
      if (!(writtenAt > (ruleSince.get(x.rule_key) ?? 0))) continue;
      samples.push({ ruleKey: x.rule_key, articleId: a.id, met: x.result === "met" });
    }
  }
  return {
    rows: summarizeRuleHealth(
      rules.filter((r) => (r.acted_by ?? "writer") === "writer"),
      samples,
    ),
    articles: counted,
    window_days: WINDOW_DAYS,
  };
}

// ---- Stored result ----

export type RuleHealthResult = Awaited<ReturnType<typeof computeRuleHealth>>;
export type StoredRuleHealth = RuleHealthResult & { computed_at: string };

const storedSchema = z.object({
  computed_at: z.string(),
  rows: z.array(z.custom<RuleHealthRow>()),
  articles: z.number(),
  window_days: z.number(),
});

const KEY = "learning_rule_health";

/** Computes rule health and stores it. Runs in jobs, so the summary page reads a stored result. */
export async function refreshRuleHealth(
  db: Db,
  siteId: string,
  now: Date = new Date(),
): Promise<StoredRuleHealth> {
  const result = await computeRuleHealth(db, siteId, now);
  const stored: StoredRuleHealth = { ...result, computed_at: now.toISOString() };
  await setInternalState(db, siteId, KEY, stored);
  return stored;
}

/** The stored result, or null when no job has computed it yet. Older shapes read as null. */
export async function getStoredRuleHealth(
  db: Db,
  siteId: string,
): Promise<StoredRuleHealth | null> {
  const stored = await getInternalState(db, siteId, KEY, storedSchema);
  if (stored?.rows.some((r) => typeof (r as { assessed?: unknown }).assessed !== "number")) {
    return null;
  }
  return stored;
}
