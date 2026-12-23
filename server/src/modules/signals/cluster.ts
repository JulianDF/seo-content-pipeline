import type { SignalsSettings } from "@scp/shared/signals";
import { cosine } from "../../lib/embeddings.js";
import { termKey, wordOverlap } from "./text.js";

export const MAX_CLUSTERS = 40;
/** Cosine similarity a term needs to join an existing cluster. */
export const SIMILARITY_THRESHOLD = 0.6;
/** Word overlap two cluster names need to be treated as the same cluster. */
export const NAME_MERGE_OVERLAP = 0.6;

export type Candidate = {
  /** Row id, or a stable id derived from the term for estimated terms. */
  id: string;
  subjectType: "signal_row" | "signal_term";
  term: string;
  kind: "keyword" | "question" | "topic";
  /** Source weight x row weight, 0..1. */
  score: number;
  volume: number | null;
  /** The source that gave the term its score. */
  source: string;
  /** Every source the term appears in. */
  sourceNames: string[];
  /** True for model, autocomplete and seed terms. */
  estimated: boolean;
};

function addInto(sum: number[], v: readonly number[]): void {
  for (let i = 0; i < sum.length; i += 1) sum[i] = (sum[i] as number) + (v[i] as number);
}

/**
 * Greedy leader clustering. Candidates must already be ordered (best first). Each vector
 * joins the most similar cluster when the cosine similarity to its centroid is at least the
 * threshold, otherwise it starts a new cluster. Then the smallest clusters are merged into
 * their nearest cluster until at most `maxClusters` remain. Deterministic.
 */
export function clusterByVectors(
  vectors: readonly (readonly number[])[],
  threshold = SIMILARITY_THRESHOLD,
  maxClusters = MAX_CLUSTERS,
): number[][] {
  const members: number[][] = [];
  const sums: number[][] = [];
  vectors.forEach((v, i) => {
    let bestJ = -1;
    let best = threshold;
    sums.forEach((s, j) => {
      const sim = cosine(v, s);
      if (sim >= best && (bestJ < 0 || sim > best)) {
        best = sim;
        bestJ = j;
      }
    });
    if (bestJ < 0) {
      members.push([i]);
      sums.push([...v]);
    } else {
      (members[bestJ] as number[]).push(i);
      addInto(sums[bestJ] as number[], v);
    }
  });
  while (members.length > maxClusters) {
    let small = 0;
    for (let j = 1; j < members.length; j += 1) {
      if ((members[j] as number[]).length < (members[small] as number[]).length) small = j;
    }
    let target = -1;
    let bestSim = -2;
    for (let j = 0; j < members.length; j += 1) {
      if (j === small) continue;
      const sim = cosine(sums[small] as number[], sums[j] as number[]);
      if (sim > bestSim) {
        bestSim = sim;
        target = j;
      }
    }
    (members[target] as number[]).push(...(members[small] as number[]));
    addInto(sums[target] as number[], sums[small] as number[]);
    members.splice(small, 1);
    sums.splice(small, 1);
  }
  return members.map((m) => [...m].sort((a, b) => a - b));
}

export type NamedGroup = { name: string; members: number[] };

/**
 * Merges groups from separate model batches whose names are the same or share most words,
 * then folds the smallest groups into the most similar one until at most `maxClusters` remain.
 */
export function mergeGroupsByName(
  groups: readonly NamedGroup[],
  language: string,
  maxClusters = MAX_CLUSTERS,
): NamedGroup[] {
  const out: NamedGroup[] = [];
  for (const g of groups) {
    if (g.members.length === 0) continue;
    const key = termKey(g.name, language);
    const hit = out.find(
      (o) =>
        termKey(o.name, language) === key ||
        wordOverlap(o.name, g.name, language) >= NAME_MERGE_OVERLAP,
    );
    if (hit) hit.members.push(...g.members);
    else out.push({ name: g.name, members: [...g.members] });
  }
  while (out.length > maxClusters) {
    let small = 0;
    for (let j = 1; j < out.length; j += 1) {
      if ((out[j] as NamedGroup).members.length < (out[small] as NamedGroup).members.length) {
        small = j;
      }
    }
    const from = out[small] as NamedGroup;
    let target = -1;
    let best = -1;
    let bestSize = -1;
    out.forEach((o, j) => {
      if (j === small) return;
      const sim = wordOverlap(o.name, from.name, language);
      if (sim > best || (sim === best && o.members.length > bestSize)) {
        best = sim;
        bestSize = o.members.length;
        target = j;
      }
    });
    (out[target] as NamedGroup).members.push(...from.members);
    out.splice(small, 1);
  }
  return out.map((g) => ({ name: g.name, members: [...g.members].sort((a, b) => a - b) }));
}

export type ScoreInput = { members: Candidate[]; relevance: number };
export type WeightsUsed = {
  source_weight: number;
  volume: number;
  breadth: number;
  /** False when no cluster has volume data and the volume weight was redistributed. */
  volume_present: boolean;
};

/**
 * Score per cluster: weighted mean of (a) mean source weight x row weight, (b) log-scaled
 * total volume relative to the largest cluster, (c) distinct term count relative to the
 * largest cluster, multiplied by relevance. Without any volume data the volume weight is
 * left out and the other two weights are rescaled. Returns the scores and the weights used.
 */
export function scoreClusters(
  clusters: readonly ScoreInput[],
  weights: SignalsSettings["weights"],
): { scores: number[]; used: WeightsUsed } {
  const volumes = clusters.map((c) => {
    const vs = c.members.map((m) => m.volume).filter((v): v is number => v !== null);
    return vs.length > 0 ? vs.reduce((a, b) => a + b, 0) : null;
  });
  const volumePresent = volumes.some((v) => v !== null);
  const maxLog = Math.max(0, ...volumes.map((v) => Math.log1p(v ?? 0)));
  const maxSize = Math.max(1, ...clusters.map((c) => c.members.length));
  const raw = {
    source_weight: weights.source_weight,
    volume: volumePresent ? weights.volume : 0,
    breadth: weights.breadth,
  };
  const total = raw.source_weight + raw.volume + raw.breadth;
  if (total <= 0) {
    throw new Error(
      "The signal score weights leave nothing to score with. Raise source_weight or breadth.",
    );
  }
  const used: WeightsUsed = {
    source_weight: raw.source_weight / total,
    volume: raw.volume / total,
    breadth: raw.breadth / total,
    volume_present: volumePresent,
  };
  const scores = clusters.map((c, i) => {
    const strength = c.members.reduce((a, m) => a + m.score, 0) / Math.max(1, c.members.length);
    const vol = maxLog > 0 ? Math.log1p(volumes[i] ?? 0) / maxLog : 0;
    const breadth = c.members.length / maxSize;
    const combined = used.source_weight * strength + used.volume * vol + used.breadth * breadth;
    return Math.round(combined * Math.min(1, Math.max(0, c.relevance)) * 10_000) / 10_000;
  });
  return { scores, used };
}
