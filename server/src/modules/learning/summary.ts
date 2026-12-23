import {
  type LearningSummary,
  type LoopStatus,
  OBSERVATION_CATEGORIES,
  type ObservationCategory,
} from "@scp/shared/learning";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { ideas, jobs, playbookProposals, styleProposals } from "../../db/schema.js";
import {
  COLLECT_JOB,
  listObservationEvents,
  MIN_ARTICLES,
  MIN_IDEA_REJECTIONS,
  OBSERVE_JOB,
  PERFORMANCE_JOB,
  PROPOSE_JOB,
  plural,
  WINDOW_DAYS,
  windowStart,
} from "./common.js";
import { getStoredRuleHealth, OFTEN_MISSED_MIN_ARTICLES, refreshRuleHealth } from "./health.js";
import { listNotes } from "./notes.js";

export type PerformanceStatus = { enough_data: boolean; message: string };

/** Everything the learning page shows, in one call. */
export async function getLearningSummary(
  db: Db,
  siteId: string,
  opts: { now?: Date; performance?: PerformanceStatus } = {},
): Promise<LearningSummary> {
  const now = opts.now ?? new Date();
  const since = windowStart(now);
  const stored = await listObservationEvents(db, siteId, { since });

  const byCat = new Map<ObservationCategory, { count: number; articles: Set<string> }>();
  for (const s of stored) {
    for (const o of s.data.observations) {
      const e = byCat.get(o.category) ?? { count: 0, articles: new Set<string>() };
      e.count += 1;
      e.articles.add(s.articleId);
      byCat.set(o.category, e);
    }
  }
  const articlesSeen = new Set(stored.map((s) => s.articleId));
  const withContent = new Set(
    stored.filter((s) => s.data.observations.length > 0).map((s) => s.articleId),
  );

  const proposals = await db
    .select({ source: playbookProposals.source, status: playbookProposals.status })
    .from(playbookProposals)
    .where(
      and(
        eq(playbookProposals.siteId, siteId),
        inArray(playbookProposals.source, ["editorial", "performance"]),
      ),
    );
  const proposalCounts = (["editorial", "performance"] as const).map((source) => {
    const mine = proposals.filter((p) => p.source === source);
    return {
      source,
      created: mine.length,
      applied: mine.filter((p) => p.status === "applied").length,
      declined: mine.filter((p) => p.status === "declined").length,
      pending: mine.filter((p) => p.status === "pending").length,
    };
  });

  // Stored by the weekly and daily jobs. Computed here only once, when no job has run yet.
  const health =
    (await getStoredRuleHealth(db, siteId)) ?? (await refreshRuleHealth(db, siteId, now));

  const lastRuns: LearningSummary["last_runs"] = [];
  for (const type of [COLLECT_JOB, OBSERVE_JOB, PROPOSE_JOB, PERFORMANCE_JOB]) {
    const [j] = await db
      .select({ finishedAt: jobs.finishedAt, status: jobs.status })
      .from(jobs)
      .where(and(eq(jobs.siteId, siteId), eq(jobs.type, type)))
      .orderBy(desc(jobs.createdAt))
      .limit(1);
    lastRuns.push({
      job_type: type,
      finished_at: j?.finishedAt?.toISOString() ?? null,
      status: j?.status ?? null,
    });
  }

  const decisions = await db
    .select({ status: ideas.status })
    .from(ideas)
    .where(
      and(
        eq(ideas.siteId, siteId),
        inArray(ideas.status, ["accepted", "rejected"]),
        gte(ideas.decidedAt, since),
      ),
    );
  const rejections = decisions.filter((d) => d.status === "rejected").length;

  const maxSelected = Math.max(0, ...health.rows.map((r) => r.assessed));
  const loops: LoopStatus[] = [
    {
      loop: "style",
      enough_data: withContent.size >= MIN_ARTICLES,
      message:
        withContent.size >= MIN_ARTICLES
          ? `Enough to look for patterns: editor changes observed in ${plural(withContent.size, "article")} in the last ${WINDOW_DAYS} days (${plural(articlesSeen.size, "article")} looked at in all). A pattern still needs ${MIN_ARTICLES} different articles before a style guide change is proposed.`
          : `Not enough data yet: editor changes observed in ${plural(withContent.size, "article")} in the last ${WINDOW_DAYS} days; a pattern needs at least ${MIN_ARTICLES}.`,
    },
    {
      loop: "ideas",
      enough_data: rejections >= MIN_IDEA_REJECTIONS,
      message:
        rejections >= MIN_IDEA_REJECTIONS
          ? `Enough to look for patterns: ${plural(rejections, "rejected idea")} of ${plural(decisions.length, "decision")} in the last ${WINDOW_DAYS} days. A pattern still needs ${MIN_IDEA_REJECTIONS} rejections.`
          : `Not enough data yet: ${plural(rejections, "rejected idea")} in the last ${WINDOW_DAYS} days; an idea pattern needs at least ${MIN_IDEA_REJECTIONS}.`,
    },
    {
      loop: "rule_health",
      enough_data: maxSelected >= OFTEN_MISSED_MIN_ARTICLES,
      message:
        maxSelected >= OFTEN_MISSED_MIN_ARTICLES
          ? `Enough for rule health on some rules: up to ${plural(maxSelected, "article")} per rule in the last ${WINDOW_DAYS} days.`
          : `Not enough data yet: ${plural(health.articles, "written article")} in the last ${WINDOW_DAYS} days. Calling a rule "often missed" needs it to be missed in at least ${OFTEN_MISSED_MIN_ARTICLES} articles.`,
    },
    {
      loop: "performance",
      enough_data: opts.performance?.enough_data ?? false,
      message: opts.performance?.message ?? "Performance status was not computed.",
    },
  ];

  return {
    window_days: WINDOW_DAYS,
    observations: {
      articles: articlesSeen.size,
      observed: stored.filter((s) => s.data.outcome === "observed").length,
      accepted_as_written: stored.filter((s) => s.data.outcome === "accepted_as_written").length,
      archived_untouched: stored.filter((s) => s.data.outcome === "archived_untouched").length,
      by_category: OBSERVATION_CATEGORIES.filter((c) => byCat.has(c)).map((c) => ({
        category: c,
        count: byCat.get(c)?.count ?? 0,
        articles: byCat.get(c)?.articles.size ?? 0,
      })),
    },
    proposals: proposalCounts,
    style_proposals: await styleProposalCounts(db, siteId, since),
    rule_health: health.rows,
    rule_health_computed_at: health.computed_at,
    last_runs: lastRuns,
    idea_guidance: await listNotes(db, siteId),
    loops,
  };
}

async function styleProposalCounts(db: Db, siteId: string, since: Date) {
  const rows = await db
    .select({ status: styleProposals.status })
    .from(styleProposals)
    .where(and(eq(styleProposals.siteId, siteId), gte(styleProposals.createdAt, since)));
  return {
    created: rows.length,
    approved: rows.filter((r) => r.status === "approved").length,
    declined: rows.filter((r) => r.status === "declined").length,
    pending: rows.filter((r) => r.status === "pending").length,
  };
}
