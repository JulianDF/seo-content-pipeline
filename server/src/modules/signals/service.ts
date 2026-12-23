import {
  type ClusterEvidence,
  type ClusterTerm,
  clusterEvidenceSchema,
  clusterTermSchema,
} from "@scp/shared/signals";
import { and, count, desc, eq, inArray, max, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { jobs, settings, signalRows, signalSources, topicClusters } from "../../db/schema.js";
import { roleUsable } from "../../lib/roles.js";
import type { AppContext } from "../types.js";

export const REBUILD_JOB = "signals.rebuild";

export type ClusterRow = {
  id: string;
  name: string;
  summary: string;
  score: number;
  terms: ClusterTerm[];
  evidence: ClusterEvidence;
  runId: string | null;
  generatedAt: Date;
};

const termsSchema = z.array(clusterTermSchema);

/** Active topic clusters of the site, highest score first. */
export async function getActiveClusters(db: Db, siteId: string): Promise<ClusterRow[]> {
  const rows = await db
    .select()
    .from(topicClusters)
    .where(and(eq(topicClusters.siteId, siteId), eq(topicClusters.status, "active")))
    .orderBy(desc(topicClusters.score), topicClusters.name);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    summary: r.summary,
    score: r.score,
    terms: termsSchema.parse(r.terms),
    evidence: clusterEvidenceSchema.parse(r.evidence),
    runId: r.runId,
    generatedAt: r.generatedAt,
  }));
}

export type AudienceContext = {
  websites: string[];
  accounts: string[];
  pages: { url: string; title?: string }[];
};

const CONTEXT_LIMIT = 20;

/** Websites, accounts and pages the audience uses, top 20 each by source weight x row weight. */
export async function getAudienceContext(db: Db, siteId: string): Promise<AudienceContext> {
  const rows = await db
    .select({
      term: signalRows.term,
      kind: signalRows.kind,
      url: signalRows.url,
      score: sql<number>`${signalRows.weight} * ${signalSources.weight}`.as("score"),
    })
    .from(signalRows)
    .innerJoin(signalSources, eq(signalRows.sourceId, signalSources.id))
    .where(
      and(eq(signalRows.siteId, siteId), inArray(signalRows.kind, ["website", "account", "page"])),
    )
    .orderBy(desc(sql`score`), signalRows.term);
  const out: AudienceContext = { websites: [], accounts: [], pages: [] };
  const seen = new Set<string>();
  for (const r of rows) {
    const key = `${r.kind}:${(r.url ?? r.term).toLocaleLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (r.kind === "website" && out.websites.length < CONTEXT_LIMIT) out.websites.push(r.term);
    else if (r.kind === "account" && out.accounts.length < CONTEXT_LIMIT) out.accounts.push(r.term);
    else if (r.kind === "page" && out.pages.length < CONTEXT_LIMIT) {
      out.pages.push(r.url ? { url: r.url, title: r.term } : { url: r.term });
    }
  }
  return out;
}

export type SignalsStatus = {
  sources: number;
  rows: number;
  clusters: number;
  lastRebuildAt: Date | null;
};

export async function signalsStatus(db: Db, siteId: string): Promise<SignalsStatus> {
  const [s] = await db
    .select({ n: count() })
    .from(signalSources)
    .where(eq(signalSources.siteId, siteId));
  const [r] = await db.select({ n: count() }).from(signalRows).where(eq(signalRows.siteId, siteId));
  const [c] = await db
    .select({ n: count() })
    .from(topicClusters)
    .where(and(eq(topicClusters.siteId, siteId), eq(topicClusters.status, "active")));
  const [last] = await db
    .select({ at: max(jobs.finishedAt) })
    .from(jobs)
    .where(and(eq(jobs.siteId, siteId), eq(jobs.type, REBUILD_JOB), eq(jobs.status, "succeeded")));
  return {
    sources: s?.n ?? 0,
    rows: r?.n ?? 0,
    clusters: c?.n ?? 0,
    lastRebuildAt: last?.at ?? null,
  };
}

/** Settings row that says the sources changed after the running or queued rebuild read them. */
const DIRTY_KEY = "signals.dirty";

export async function markSignalsDirty(db: Db, siteId: string): Promise<void> {
  const now = new Date();
  await db
    .insert(settings)
    .values({ siteId, key: DIRTY_KEY, value: { at: now.toISOString() }, updatedAt: now })
    .onConflictDoUpdate({
      target: [settings.siteId, settings.key],
      set: { value: { at: now.toISOString() }, updatedAt: now },
    });
}

/** Clears the marker. A rebuild calls this before it reads the sources. */
export async function clearSignalsDirty(db: Db, siteId: string): Promise<void> {
  await db.delete(settings).where(and(eq(settings.siteId, siteId), eq(settings.key, DIRTY_KEY)));
}

export async function isSignalsDirty(db: Db, siteId: string): Promise<boolean> {
  const [row] = await db
    .select({ key: settings.key })
    .from(settings)
    .where(and(eq(settings.siteId, siteId), eq(settings.key, DIRTY_KEY)))
    .limit(1);
  return row !== undefined;
}

/**
 * After a rebuild: if sources changed while it ran, queues one more rebuild. The finished job
 * is still "running" at this point, so the check looks for a queued one instead of using dedupe.
 */
export async function enqueueFollowUpRebuild(
  ctx: Pick<AppContext, "db" | "enqueue">,
  siteId: string,
): Promise<string | null> {
  if (!(await isSignalsDirty(ctx.db, siteId))) return null;
  const [queued] = await ctx.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.siteId, siteId), eq(jobs.type, REBUILD_JOB), eq(jobs.status, "queued")))
    .limit(1);
  if (queued) return queued.id;
  const job = await ctx.enqueue({
    siteId,
    type: REBUILD_JOB,
    payload: {},
    subjectType: "site",
    subjectId: siteId,
  });
  return job.id;
}

/**
 * Queues a clustering rebuild unless one is already queued or running. Returns null without
 * queuing when the `fast` model role cannot run (the status route reports that).
 */
export async function requestRebuild(
  ctx: Pick<AppContext, "db" | "config" | "adapters" | "enqueue">,
  siteId: string,
  actorUserId?: string,
): Promise<{ jobId: string } | null> {
  if (!(await roleUsable(ctx, siteId, "fast"))) return null;
  // Set before enqueueing: if a rebuild is already running the enqueue is de-duplicated, and
  // the marker makes that rebuild queue a follow-up when it finishes.
  await markSignalsDirty(ctx.db, siteId);
  const job = await ctx.enqueue({
    siteId,
    type: REBUILD_JOB,
    payload: {},
    subjectType: "site",
    subjectId: siteId,
    dedupe: true,
    ...(actorUserId ? { createdBy: actorUserId } : {}),
  });
  return { jobId: job.id };
}
