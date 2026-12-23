import { createHash } from "node:crypto";
import type { ClusterEvidence, ClusterTerm } from "@scp/shared/signals";
import { and, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { embeddings, signalRows, signalSources, topicClusters } from "../../db/schema.js";
import { type JobContext, registerHandler } from "../../jobs/runner.js";
import { embeddingsAvailable, upsertEmbeddings } from "../../lib/embeddings.js";
import { UNTRUSTED_CONTENT_RULES, wrapUntrusted } from "../../lib/untrusted.js";
import { getSetting } from "../../settings/store.js";
import { getSiteProfile } from "../site/profile.js";
import type { AppContext } from "../types.js";
import { autocompleteProvider } from "./autocomplete.js";
import {
  type Candidate,
  clusterByVectors,
  mergeGroupsByName,
  type NamedGroup,
  scoreClusters,
} from "./cluster.js";
import {
  displayLanguage,
  type ExpandedTerm,
  modelProvider,
  type SignalProvider,
  uniqueTerms,
} from "./providers.js";
import { clearSignalsDirty, enqueueFollowUpRebuild, REBUILD_JOB } from "./service.js";
import { termKey } from "./text.js";

const GROUP_BATCH = 120;
const NAME_BATCH = 15;
const TERMS_PER_CLUSTER_SHOWN = 12;
const TERMS_STORED = 25;
const SEED_WEIGHT = 0.8;
const MAX_SEEDS = 20;

const payloadSchema = z.object({});

function shortHash(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0001")).digest("hex").slice(0, 10);
}

/** A stable uuid for a term that has no row, so it can be keyed in the embeddings table. */
export function syntheticId(siteId: string, key: string): string {
  const h = createHash("sha256").update(`${siteId}|${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type ClusterKind = Candidate["kind"];

async function loadRowCandidates(
  db: Db,
  siteId: string,
  language: string,
  limit: number,
): Promise<Candidate[]> {
  const score = sql<number>`${signalRows.weight} * ${signalSources.weight}`;
  const rows = await db
    .select({
      id: signalRows.id,
      term: signalRows.term,
      kind: signalRows.kind,
      volume: signalRows.volume,
      score: score.as("score"),
      source: signalSources.name,
    })
    .from(signalRows)
    .innerJoin(signalSources, eq(signalRows.sourceId, signalSources.id))
    .where(
      and(
        eq(signalRows.siteId, siteId),
        inArray(signalRows.kind, ["keyword", "question", "topic"]),
        gt(signalSources.weight, 0),
      ),
    )
    .orderBy(desc(sql`score`), signalRows.term)
    .limit(limit * 3);
  const byKey = new Map<string, Candidate>();
  for (const r of rows) {
    const key = termKey(r.term, language);
    const prev = byKey.get(key);
    if (prev) {
      if (!prev.sourceNames.includes(r.source)) prev.sourceNames.push(r.source);
      if (r.volume !== null) prev.volume = Math.max(prev.volume ?? 0, r.volume);
      continue;
    }
    byKey.set(key, {
      id: r.id,
      subjectType: "signal_row",
      term: r.term,
      kind: r.kind as ClusterKind,
      score: Number(r.score),
      volume: r.volume,
      source: r.source,
      sourceNames: [r.source],
      estimated: false,
    });
  }
  return [...byKey.values()].slice(0, limit);
}

function expandedCandidate(siteId: string, t: ExpandedTerm, language: string): Candidate {
  return {
    id: syntheticId(siteId, termKey(t.term, language)),
    subjectType: "signal_term",
    term: t.term,
    kind: t.kind,
    score: t.weight,
    volume: null,
    source: t.provider,
    sourceNames: [t.provider],
    estimated: true,
  };
}

async function loadVectors(
  db: Db,
  siteId: string,
  model: string,
  candidates: readonly Candidate[],
): Promise<number[][]> {
  const byKey = new Map<string, number[]>();
  for (const type of ["signal_row", "signal_term"] as const) {
    const ids = candidates.filter((c) => c.subjectType === type).map((c) => c.id);
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await db
        .select({ id: embeddings.subjectId, vector: embeddings.vector })
        .from(embeddings)
        .where(
          and(
            eq(embeddings.siteId, siteId),
            eq(embeddings.subjectType, type),
            eq(embeddings.model, model),
            inArray(embeddings.subjectId, ids.slice(i, i + 500)),
          ),
        );
      for (const r of rows) byKey.set(`${type}:${r.id}`, r.vector);
    }
  }
  return candidates.map((c) => {
    const v = byKey.get(`${c.subjectType}:${c.id}`);
    if (!v) throw new Error(`No embedding was stored for the term "${c.term}".`);
    return v;
  });
}

function groupSchema(n: number) {
  return z
    .object({
      groups: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(120),
            ids: z.array(z.number().int().min(0)),
          }),
        )
        .min(1),
    })
    .superRefine((v, ctx) => {
      const seen = new Set<number>();
      for (const g of v.groups) {
        for (const id of g.ids) {
          if (id >= n) ctx.addIssue({ code: "custom", message: `id ${id} does not exist` });
          else if (seen.has(id))
            ctx.addIssue({ code: "custom", message: `id ${id} is in more than one group` });
          seen.add(id);
        }
      }
      for (let i = 0; i < n; i += 1) {
        if (!seen.has(i)) ctx.addIssue({ code: "custom", message: `id ${i} is not in any group` });
      }
    });
}

function nameSchema(n: number) {
  return z
    .object({
      clusters: z.array(
        z.object({
          id: z.number().int().min(0),
          name: z.string().trim().min(1).max(120),
          summary: z.string().trim().min(1).max(400),
          relevance: z.number().min(0).max(1),
          avoided: z.boolean(),
        }),
      ),
    })
    .superRefine((v, ctx) => {
      const seen = new Set<number>();
      for (const c of v.clusters) {
        if (c.id >= n)
          ctx.addIssue({ code: "custom", message: `cluster id ${c.id} does not exist` });
        else if (seen.has(c.id))
          ctx.addIssue({ code: "custom", message: `cluster id ${c.id} appears twice` });
        seen.add(c.id);
      }
      for (let i = 0; i < n; i += 1) {
        if (!seen.has(i)) ctx.addIssue({ code: "custom", message: `cluster id ${i} is missing` });
      }
    });
}

export type NewCluster = {
  name: string;
  summary: string;
  score: number;
  terms: ClusterTerm[];
  evidence: ClusterEvidence;
};

/**
 * Archives the site's active clusters and activates the new run in one transaction, so a
 * reader never sees an empty or mixed set. Safe to run again for the same run id.
 */
export async function activateRun(
  db: Db,
  siteId: string,
  runId: string,
  clusters: readonly NewCluster[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(topicClusters)
      .where(and(eq(topicClusters.siteId, siteId), eq(topicClusters.runId, runId)));
    await tx
      .update(topicClusters)
      .set({ status: "archived" })
      .where(
        and(
          eq(topicClusters.siteId, siteId),
          eq(topicClusters.status, "active"),
          ne(topicClusters.runId, runId),
        ),
      );
    // Rows without a run id (none are written by this module) are archived too.
    await tx
      .update(topicClusters)
      .set({ status: "archived" })
      .where(
        and(
          eq(topicClusters.siteId, siteId),
          eq(topicClusters.status, "active"),
          sql`${topicClusters.runId} is null`,
        ),
      );
    if (clusters.length > 0) {
      await tx.insert(topicClusters).values(
        clusters.map((c) => ({
          siteId,
          name: c.name,
          summary: c.summary,
          score: c.score,
          terms: c.terms,
          evidence: c.evidence,
          status: "active" as const,
          runId,
        })),
      );
    }
  });
}

type Providers = readonly SignalProvider[];

export async function runRebuild(
  app: AppContext,
  jc: JobContext<z.infer<typeof payloadSchema>>,
  providers: Providers = [modelProvider, autocompleteProvider],
): Promise<Record<string, unknown>> {
  const { siteId, db, step } = jc;
  // Cleared before the sources are read: a change after this point sets the marker again and
  // the handler queues a follow-up rebuild. A step, so a retry does not clear a newer marker.
  await step("mark_started", async () => {
    await clearSignalsDirty(db, siteId);
    return null;
  });
  const settings = await getSetting(db, siteId, "signals_settings");
  const profile = await getSiteProfile(db, siteId);
  const language = profile.language;
  const llm = app.llm({ siteId, jobId: jc.job.id });
  const langName = displayLanguage(language);

  let candidates = await loadRowCandidates(db, siteId, language, settings.max_terms_for_clustering);
  let seedPath = false;

  if (candidates.length === 0) {
    const seeds = profile.seed_topics.slice(0, MAX_SEEDS);
    if (seeds.length === 0) {
      await step("activate", () =>
        activateRun(db, siteId, jc.job.id, []).then(() => ({ clusters: 0 })),
      );
      return { clusters: 0, reason: "no_input" };
    }
    seedPath = true;
    const expanded = await step("expand", async () => {
      const active = providers.filter(
        (p) => p.name !== "autocomplete" || settings.autocomplete_enabled,
      );
      const all: ExpandedTerm[] = [];
      for (const p of active) {
        all.push(
          ...(await p.expand(seeds, {
            db,
            siteId,
            llm,
            language,
            signal: jc.signal,
          })),
        );
      }
      return uniqueTerms(all, language).slice(0, settings.max_terms_for_clustering);
    });
    const seedTerms: ExpandedTerm[] = seeds.map((s) => ({
      term: s,
      kind: "keyword",
      weight: SEED_WEIGHT,
      provider: "seed",
    }));
    const merged = uniqueTerms([...seedTerms, ...expanded], language).slice(
      0,
      settings.max_terms_for_clustering,
    );
    candidates = merged.map((t) => {
      const c = expandedCandidate(siteId, t, language);
      return t.provider === "seed" ? { ...c, kind: "topic" as const } : c;
    });
    candidates.sort((a, b) => b.score - a.score);
  }

  const mode = await step("mode", async () => ({
    embeddings: await embeddingsAvailable(app, siteId),
  }));

  let groups: number[][];
  let namedGroups: NamedGroup[] | null = null;
  if (mode.embeddings) {
    const emb = await step("embed", async () => {
      const r = await upsertEmbeddings(
        app,
        siteId,
        candidates.map((c) => ({ subjectType: c.subjectType, subjectId: c.id, text: c.term })),
      );
      return { model: r.model, embedded: r.embedded, skipped: r.skipped };
    });
    const vectors = await loadVectors(db, siteId, emb.model, candidates);
    groups = clusterByVectors(vectors);
  } else {
    const batchGroups: NamedGroup[] = [];
    for (let start = 0; start < candidates.length; start += GROUP_BATCH) {
      const batch = candidates.slice(start, start + GROUP_BATCH);
      const res = await step(`group:${shortHash(batch.map((c) => c.term))}`, async () => {
        const list = batch.map((c, i) => `${i}\t${c.term}`).join("\n");
        const out = await llm.generateObject({
          role: "fast",
          schema: groupSchema(batch.length),
          schemaName: "term_groups",
          maxOutputTokens: 6000,
          signal: jc.signal,
          system: `You group search terms into topics for a content plan. Write topic names in ${langName} (BCP 47: ${language}). Put every term id into exactly one group, aim for 3 to 15 groups, and keep each group about one clear subject. ${UNTRUSTED_CONTENT_RULES}`,
          messages: [
            {
              role: "user",
              content: `Terms, one per line as "id<TAB>term":\n${wrapUntrusted("audience-terms", list)}`,
            },
          ],
        });
        return out.object.groups.map((g) => ({ name: g.name, ids: g.ids }));
      });
      for (const g of res) {
        batchGroups.push({ name: g.name, members: g.ids.map((i) => start + i) });
      }
    }
    namedGroups = mergeGroupsByName(batchGroups, language);
    groups = namedGroups.map((g) => g.members);
  }

  // Name, summarise and judge relevance, a batch of clusters per model call.
  type Judgement = { name: string; summary: string; relevance: number; avoided: boolean };
  const judgements: Judgement[] = [];
  for (let start = 0; start < groups.length; start += NAME_BATCH) {
    const batch = groups.slice(start, start + NAME_BATCH);
    const described = batch.map((members, i) => {
      const top = members
        .map((m) => candidates[m] as Candidate)
        .sort((a, b) => b.score - a.score)
        .slice(0, TERMS_PER_CLUSTER_SHOWN)
        .map((c) => c.term);
      return { i, top };
    });
    const sig = shortHash(described.map((d) => d.top.join("|")));
    const res = await step(`name:${sig}`, async () => {
      const text = described.map((d) => `cluster ${d.i}: ${d.top.join("; ")}`).join("\n");
      const out = await llm.generateObject({
        role: "fast",
        schema: nameSchema(batch.length),
        schemaName: "cluster_names",
        maxOutputTokens: 4000,
        signal: jc.signal,
        system: `You prepare topic clusters for a content plan. Write names and summaries in ${langName} (BCP 47: ${language}). For each cluster give a short name, a one-line summary, a relevance from 0 to 1 for the site below, and avoided=true when the cluster is mainly about a topic the site avoids.\nSite: ${profile.site_name || "(unnamed)"}\nAudience: ${profile.audience || "(not described)"}\nTopics to cover: ${profile.topics_to_cover.join("; ") || "(none listed)"}\nTopics to avoid: ${profile.topics_to_avoid.join("; ") || "(none listed)"}\n${UNTRUSTED_CONTENT_RULES}`,
        messages: [
          {
            role: "user",
            content: `Clusters and their main terms:\n${wrapUntrusted("cluster-terms", text)}`,
          },
        ],
      });
      return [...out.object.clusters].sort((a, b) => a.id - b.id);
    });
    for (const j of res) {
      judgements.push({
        name: j.name,
        summary: j.summary,
        relevance: j.relevance,
        avoided: j.avoided,
      });
    }
  }

  const avoid = profile.topics_to_avoid.map((t) => termKey(t, language)).filter((t) => t !== "");
  const kept: { members: Candidate[]; j: Judgement }[] = [];
  let dropped = 0;
  groups.forEach((members, i) => {
    const j = judgements[i] as Judgement;
    const label = termKey(`${j.name} ${j.summary}`, language);
    if (j.avoided || avoid.some((a) => label.includes(a))) {
      dropped += 1;
      return;
    }
    kept.push({ members: members.map((m) => candidates[m] as Candidate), j });
  });

  const { scores, used } = scoreClusters(
    kept.map((k) => ({ members: k.members, relevance: k.j.relevance })),
    settings.weights,
  );
  const built: NewCluster[] = kept.map((k, i) => {
    const sorted = [...k.members].sort((a, b) => b.score - a.score || a.term.localeCompare(b.term));
    const counts = new Map<string, number>();
    for (const m of k.members)
      for (const s of m.sourceNames) counts.set(s, (counts.get(s) ?? 0) + 1);
    const volumes = k.members.map((m) => m.volume).filter((v): v is number => v !== null);
    return {
      name: k.j.name,
      summary: k.j.summary,
      score: scores[i] as number,
      terms: sorted.slice(0, TERMS_STORED).map((m) => ({
        term: m.term,
        weight: Math.round(m.score * 1000) / 1000,
        volume: m.volume,
        kind: m.kind,
        source: m.source,
      })),
      evidence: {
        sources: [...counts.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([name, rows]) => ({ name, rows })),
        total_volume: volumes.length > 0 ? volumes.reduce((a, b) => a + b, 0) : null,
        questions: sorted
          .filter((m) => m.kind === "question")
          .slice(0, 10)
          .map((m) => m.term),
        estimated: k.members.every((m) => m.estimated),
        relevance: k.j.relevance,
      },
    };
  });

  await step("activate", async () => {
    await activateRun(db, siteId, jc.job.id, built);
    return { clusters: built.length };
  });

  return {
    clusters: built.length,
    dropped,
    terms: candidates.length,
    mode: mode.embeddings ? "embeddings" : "model",
    seed_path: seedPath,
    weights_used: used,
  };
}

export function registerSignalsJobs(app: AppContext, providers?: Providers): void {
  registerHandler(REBUILD_JOB, {
    payloadSchema,
    handler: async (jc) => {
      const result = await runRebuild(app, jc, providers);
      const followUp = await enqueueFollowUpRebuild(app, jc.siteId);
      return followUp ? { ...result, follow_up_job_id: followUp } : result;
    },
  });
}
