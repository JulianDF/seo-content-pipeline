/**
 * Article length bands derived from the site's own articles: the shortest third is "short",
 * the middle third "medium", the longest third "long". No fixed word counts are involved, so
 * the cut points differ from site to site and move as the site publishes more.
 */

export type LengthBand = "short" | "medium" | "long";

/** Fewer articles than this are not split into thirds: every band is null. */
export const MIN_ARTICLES_FOR_LENGTH_BANDS = 6;

/** Short is below `medium_from`, long is `long_from` and above, medium is in between. */
export type LengthCuts = { medium_from: number; long_from: number };

export type LengthBands = {
  /** Null when there are too few articles, or all have the same length. */
  cuts: LengthCuts | null;
  /** Band per article id; null when no cut points exist or the article has no word count. */
  byId: Map<string, LengthBand | null>;
};

export type WordCounted = { id: string; words: number | null };

const usable = (w: number | null): w is number => w !== null && Number.isFinite(w) && w > 0;

export function lengthCuts(words: readonly number[]): LengthCuts | null {
  if (words.length < MIN_ARTICLES_FOR_LENGTH_BANDS) return null;
  const sorted = [...words].sort((a, b) => a - b);
  const first = sorted[0] as number;
  const last = sorted[sorted.length - 1] as number;
  if (first === last) return null;
  return {
    medium_from: sorted[Math.floor(sorted.length / 3)] as number,
    long_from: sorted[Math.floor((2 * sorted.length) / 3)] as number,
  };
}

export function bandOf(words: number, cuts: LengthCuts): LengthBand {
  if (words < cuts.medium_from) return "short";
  if (words < cuts.long_from) return "medium";
  return "long";
}

/** Cut points from the given articles, and a band for each of them. */
export function lengthBands(items: readonly WordCounted[]): LengthBands {
  const cuts = lengthCuts(items.map((i) => i.words).filter(usable));
  const byId = new Map<string, LengthBand | null>();
  for (const i of items) byId.set(i.id, cuts && usable(i.words) ? bandOf(i.words, cuts) : null);
  return { cuts, byId };
}

const fmt = (n: number) => n.toLocaleString("en-US");

/** The word range of a band on this site, for example "1,200 to 1,899 words". */
export function describeBand(band: LengthBand, cuts: LengthCuts): string {
  if (band === "short") return `under ${fmt(cuts.medium_from)} words`;
  if (band === "long") return `${fmt(cuts.long_from)} words or more`;
  return `${fmt(cuts.medium_from)} to ${fmt(cuts.long_from - 1)} words`;
}

export const isLengthBand = (v: string): v is LengthBand =>
  v === "short" || v === "medium" || v === "long";
