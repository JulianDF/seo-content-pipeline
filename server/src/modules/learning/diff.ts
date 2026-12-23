import { htmlToText, splitSections } from "../../lib/html.js";

/**
 * Section-by-section comparison of two versions of an article, and a word-level measure of how
 * much changed. No model is involved.
 */

export type SectionChange = {
  key: string;
  heading: string;
  status: "unchanged" | "changed" | "added" | "removed";
  beforeText: string;
  afterText: string;
};

const segmenters = new Map<string, Intl.Segmenter>();

function segmenter(locale: string): Intl.Segmenter {
  let s = segmenters.get(locale);
  if (!s) {
    try {
      s = new Intl.Segmenter(locale, { granularity: "word" });
    } catch {
      s = new Intl.Segmenter("en", { granularity: "word" });
    }
    segmenters.set(locale, s);
  }
  return s;
}

/** Word tokens of a text, lowercased, using Intl.Segmenter (works for CJK, Thai, Arabic, Hebrew). */
export function wordTokens(text: string, locale: string): string[] {
  const out: string[] = [];
  for (const part of segmenter(locale).segment(text)) {
    if (part.isWordLike) out.push(part.segment.toLowerCase());
  }
  return out;
}

/** Longest common subsequence length. Falls back to a multiset overlap for very long inputs. */
function commonWords(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length * b.length > 4_000_000) {
    const counts = new Map<string, number>();
    for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
    let n = 0;
    for (const w of b) {
      const c = counts.get(w) ?? 0;
      if (c > 0) {
        n += 1;
        counts.set(w, c - 1);
      }
    }
    return n;
  }
  let prev = new Uint32Array(b.length + 1);
  let cur = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] =
        a[i - 1] === b[j - 1]
          ? (prev[j - 1] as number) + 1
          : Math.max(prev[j] as number, cur[j - 1] as number);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length] as number;
}

/**
 * Share of words changed between two texts: 0 when equal, 1 when nothing is shared.
 * Defined as 1 - 2 * common / (words before + words after).
 */
export function changedShare(before: string, after: string, locale: string): number {
  const a = wordTokens(before, locale);
  const b = wordTokens(after, locale);
  if (a.length + b.length === 0) return 0;
  return 1 - (2 * commonWords(a, b)) / (a.length + b.length);
}

function norm(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** Compares two versions section by section, matched by the stable section keys. */
export function diffSections(beforeHtml: string, afterHtml: string): SectionChange[] {
  const before = splitSections(beforeHtml);
  const after = splitSections(afterHtml);
  const afterByKey = new Map(after.map((s) => [s.key, s]));
  const beforeKeys = new Set(before.map((s) => s.key));
  const out: SectionChange[] = [];
  for (const s of before) {
    const a = afterByKey.get(s.key);
    const beforeText = norm(htmlToText(s.html));
    if (!a) {
      out.push({ key: s.key, heading: s.heading, status: "removed", beforeText, afterText: "" });
      continue;
    }
    const afterText = norm(htmlToText(a.html));
    out.push({
      key: s.key,
      heading: s.heading,
      status: beforeText === afterText ? "unchanged" : "changed",
      beforeText,
      afterText,
    });
  }
  for (const a of after) {
    if (beforeKeys.has(a.key)) continue;
    out.push({
      key: a.key,
      heading: a.heading,
      status: "added",
      beforeText: "",
      afterText: norm(htmlToText(a.html)),
    });
  }
  return out;
}

/** Changed share over a whole article, weighted by words, from a section diff. */
export function articleChangedShare(sections: readonly SectionChange[], locale: string): number {
  let common = 0;
  let total = 0;
  for (const s of sections) {
    const a = wordTokens(s.beforeText, locale);
    const b = wordTokens(s.afterText, locale);
    total += a.length + b.length;
    common += s.status === "unchanged" ? a.length : commonWords(a, b);
  }
  return total === 0 ? 0 : 1 - (2 * common) / total;
}

/** Cuts a text to at most `max` characters, at a word boundary where possible. */
export function snippet(text: string, max: number): string {
  const t = norm(text);
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 3);
  const space = cut.lastIndexOf(" ");
  return `${space > max / 2 ? cut.slice(0, space) : cut}...`;
}
