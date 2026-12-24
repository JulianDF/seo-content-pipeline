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
  getLosingQueries,
  type LosingQuery,
  PROPOSE_JOB,
} from "./service.js";

export { PROPOSE_JOB };
export const proposePayloadSchema = z.object({}).passthrough();

const LOSING_QUERIES_SHOWN = 5;

/** "from 70 to 10", where a query Google no longer reports has no number. */
const after = (q: LosingQuery) => (q.clicks_after > 0 ? String(q.clicks_after) : "none reported");

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

/** The rationale of a refresh idea, built only from the numbers (no model call). */
export function refreshRationale(p: DecliningPost, losing: readonly LosingQuery[]): string {
  const parts = [
    p.clicks_lost > 0
      ? `Clicks from Google Search fell from ${p.previous.clicks} to ${p.clicks} (down ${pct(p.relative_drop)}) over the last ${p.period.days} days, compared with the ${p.period.days} days before.`
      : `Clicks from Google Search went from ${p.previous.clicks} to ${p.clicks} over the last ${p.period.days} days, compared with the ${p.period.days} days before.`,
  ];
  const site = p.site_trend;
  parts.push(
    site
      ? `The site's other posts together went from ${site.clicks_before} to ${site.clicks_after} clicks in the same time, so this post fell by more than the site did.`
      : "The site's other posts have too few clicks to show whether the whole site fell.",
  );
  if (p.position !== null && p.previous.position !== null) {
    parts.push(`The average position moved from ${p.previous.position} to ${p.position}.`);
  }
  if (losing.length > 0) {
    parts.push(
      `Queries losing the most clicks: ${losing
        .map((q) => `"${q.query}" (${q.clicks_before} to ${after(q)})`)
        .join(", ")}.`,
    );
  }
  parts.push(
    `Confidence is ${p.confidence}: these are Google Search numbers only. A seasonal topic can fall like this without a problem in the article.`,
  );
  return parts.join(" ");
}

/**
 * Creates the refresh idea for one synced post from its stored numbers and raises the
 * `refresh_proposed` notification.
 */
async function proposeRefreshForPost(db: Db, siteId: string, p: DecliningPost): Promise<IdeaView> {
  const losing = await getLosingQueries(db, siteId, p.wp_post_id, LOSING_QUERIES_SHOWN);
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
    source: "performance",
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
