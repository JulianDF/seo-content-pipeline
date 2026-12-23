import type { IdeaEvidence, IdeaView } from "@scp/shared/ideas";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import type { JobContext } from "../../jobs/runner.js";
import { describeConnection } from "../../lib/connections.js";
import { recordEvent } from "../../lib/events.js";
import { emptyEvidence, insertRefreshIdea } from "../ideas/service.js";
import { notify } from "../notifications/service.js";
import type { AppContext } from "../types.js";
import { MAX_REFRESH_PROPOSALS_PER_RUN } from "./constants.js";
import {
  type DecliningPost,
  decliningDataGaps,
  findDecliningPosts,
  getRankingQueries,
  PROPOSE_JOB,
} from "./service.js";

export { PROPOSE_JOB };
export const proposePayloadSchema = z.object({}).passthrough();

const LOSING_QUERIES_SHOWN = 5;

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

/** The rationale of a refresh idea, built only from the numbers (no model call). */
export function refreshRationale(
  p: DecliningPost,
  losing: readonly { query: string; clicks_before: number; clicks_after: number }[],
): string {
  const parts = [
    p.clicks_lost > 0
      ? `Clicks from Google Search fell from ${p.previous.clicks} to ${p.clicks} (down ${pct(p.relative_drop)}) over the last ${p.period.days} days, compared with the ${p.period.days} days before.`
      : `Clicks from Google Search went from ${p.previous.clicks} to ${p.clicks} over the last ${p.period.days} days, compared with the ${p.period.days} days before.`,
  ];
  if (p.position !== null && p.previous.position !== null) {
    parts.push(`The average position moved from ${p.previous.position} to ${p.position}.`);
  }
  if (losing.length > 0) {
    parts.push(
      `Queries losing the most clicks: ${losing
        .map((q) => `"${q.query}" (${q.clicks_before} to ${q.clicks_after})`)
        .join(", ")}.`,
    );
  }
  parts.push(
    `Confidence is ${p.confidence}: these are Google Search numbers only, and small numbers are noisy.`,
  );
  return parts.join(" ");
}

export type ProposeRefreshOptions = { source?: string; actorUserId?: string };

/**
 * Creates the refresh idea for one synced post from its stored numbers and raises the
 * `refresh_proposed` notification. Shared by the scheduled job and the manual route.
 */
export async function proposeRefreshForPost(
  db: Db,
  siteId: string,
  p: DecliningPost,
  opts: ProposeRefreshOptions = {},
): Promise<IdeaView> {
  const queries = await getRankingQueries(db, siteId, p.wp_post_id, { limit: 200 });
  const losing = queries
    .filter((q) => q.previous_clicks > q.clicks)
    .sort((a, b) => b.previous_clicks - b.clicks - (a.previous_clicks - a.clicks))
    .slice(0, LOSING_QUERIES_SHOWN)
    .map((q) => ({ query: q.query, clicks_before: q.previous_clicks, clicks_after: q.clicks }));
  const evidence: IdeaEvidence = {
    ...emptyEvidence(refreshRationale(p, losing)),
    performance: {
      period_days: p.period.days,
      clicks_before: p.previous.clicks,
      clicks_after: p.clicks,
      impressions_before: p.previous.impressions,
      impressions_after: p.impressions,
      position_before: p.previous.position,
      position_after: p.position,
      confidence: p.confidence,
      losing_queries: losing,
    },
  };
  const idea = await insertRefreshIdea(db, siteId, {
    wpPostId: p.wp_post_id,
    title: `Update: ${p.title}`,
    angle:
      "Check what now ranks above this post for the queries that lost clicks, then update its facts, structure and title to match what searchers want.",
    targetKeyword: losing[0]?.query ?? "",
    evidence,
    score: Math.round((0.5 + 0.5 * Math.min(1, p.clicks_lost / 200)) * 1000) / 1000,
    source: opts.source ?? "performance",
    ...(opts.actorUserId ? { actorUserId: opts.actorUserId } : {}),
  });
  await notify(db, {
    siteId,
    kind: "refresh_proposed",
    subjectType: "idea",
    subjectId: idea.id,
    payload: { title: p.title, wp_post_id: p.wp_post_id },
  });
  return idea;
}

export async function runProposeRefreshes(
  _ctx: AppContext,
  job: JobContext<z.infer<typeof proposePayloadSchema>>,
): Promise<Record<string, unknown>> {
  const { siteId, db } = job;
  if (!(await describeConnection({ db }, siteId, "search_console"))) {
    return { skipped: "not_connected" };
  }
  // Days missing for the whole site are a sync gap, not a drop in clicks: judge nothing.
  const gaps = await decliningDataGaps(db, siteId);
  if (gaps && (gaps.current_missing > 0 || gaps.previous_missing > 0)) {
    return {
      skipped: "data_gaps",
      current_window_missing_days: gaps.current_missing,
      previous_window_missing_days: gaps.previous_missing,
    };
  }
  const declining = await findDecliningPosts(db, siteId);
  const chosen = declining.slice(0, MAX_REFRESH_PROPOSALS_PER_RUN);
  const ideaIds: string[] = [];
  for (const p of chosen) {
    const id = await job.step(
      `idea:${p.wp_post_id}`,
      async () => (await proposeRefreshForPost(db, siteId, p)).id,
    );
    ideaIds.push(id);
  }
  await recordEvent(db, {
    siteId,
    type: "performance.refreshes_proposed",
    data: { declining: declining.length, created: ideaIds.length },
  });
  return {
    declining_found: declining.length,
    created: ideaIds.length,
    not_proposed_this_run: declining.length - chosen.length,
    idea_ids: ideaIds,
  };
}
