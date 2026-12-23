import type { Confidence } from "@scp/shared/performance";
import { CONFIDENCE_HIGH_FROM_IMPRESSIONS, CONFIDENCE_LOW_BELOW_IMPRESSIONS } from "./constants.js";

/**
 * How far a comparison can be trusted, from impressions only: "low" when either period has fewer
 * than 200 impressions, "high" when every period has at least 1,000, otherwise "medium".
 */
export function confidenceFor(impressions: readonly number[]): Confidence {
  const least = Math.min(...impressions);
  if (impressions.length === 0 || least < CONFIDENCE_LOW_BELOW_IMPRESSIONS) return "low";
  return least >= CONFIDENCE_HIGH_FROM_IMPRESSIONS ? "high" : "medium";
}

const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };
export function atLeast(c: Confidence, min: Confidence): boolean {
  return RANK[c] >= RANK[min];
}

/** Quantile with linear interpolation (type 7). `sorted` must be ascending and not empty. */
export function quantileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) throw new Error("quantile of an empty list");
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

export function median(values: readonly number[]): number {
  return quantileSorted(
    [...values].sort((a, b) => a - b),
    0.5,
  );
}

export function spread(values: readonly number[]): { median: number; q1: number; q3: number } {
  const s = [...values].sort((a, b) => a - b);
  return {
    median: quantileSorted(s, 0.5),
    q1: quantileSorted(s, 0.25),
    q3: quantileSorted(s, 0.75),
  };
}

/** Small deterministic generator (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Percentile bootstrap interval for median(a) - median(b), resampling each group independently
 * with replacement. 95% unless `alpha` is given (for example 0.05 / comparisons).
 */
export function bootstrapMedianDiff(
  a: readonly number[],
  b: readonly number[],
  opts: { resamples: number; seed?: number; alpha?: number },
): { diff: number; low: number; high: number } {
  const alpha = opts.alpha ?? 0.05;
  const rand = seededRandom(opts.seed ?? Math.floor(Math.random() * 2 ** 31));
  const draw = (xs: readonly number[]): number => {
    const sample = new Array<number>(xs.length);
    for (let i = 0; i < xs.length; i += 1) sample[i] = xs[Math.floor(rand() * xs.length)] as number;
    return median(sample);
  };
  const diffs: number[] = [];
  for (let i = 0; i < opts.resamples; i += 1) diffs.push(draw(a) - draw(b));
  diffs.sort((x, y) => x - y);
  return {
    diff: median(a) - median(b),
    low: quantileSorted(diffs, alpha / 2),
    high: quantileSorted(diffs, 1 - alpha / 2),
  };
}
