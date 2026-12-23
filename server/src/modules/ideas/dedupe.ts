import { cosine } from "../../lib/embeddings.js";
import type { RankingOverlap } from "../performance/service.js";
import { safeLocale, words } from "../signals/text.js";

/** Cosine similarity at or above which two ideas count as the same idea (embeddings mode). */
export const IDEA_SIMILARITY = 0.88;
/**
 * Cosine similarity at or above which a candidate counts as covering a published post. Lower than
 * the idea threshold because a post is embedded with its whole text, an idea with a short brief.
 */
export const POST_SIMILARITY = 0.8;
/** Posts at or above this cosine similarity are shown to the editor as related posts. */
export const SIMILAR_POST_MIN = 0.6;
/**
 * Text mode scores two texts by the cosine of their TF-IDF vectors (rare words count more,
 * stopwords do not count), 0..1. At or above this score two texts count as the same.
 */
export const LEXICAL_DUPLICATE = 0.7;
/** A weighted score in [this, LEXICAL_DUPLICATE) is sent to the fast model to judge (text mode). */
export const LEXICAL_BORDERLINE = 0.4;
/**
 * Posts at or above this weighted score are shown as related posts, and no related post is shown
 * below it (text mode). Chosen with the tests in ideas-quality.test.ts: against a short post that
 * mentions the idea's subject word in its text the score is about 0.17 to 0.18, an idea that only
 * shares one ordinary word with a post scores up to about 0.12, and words such as "how", "to" and
 * "your" contribute nothing. 0.15 sits between the two.
 */
export const LEXICAL_SIMILAR_POST_MIN = 0.15;
/** Characters of a post's text (after its title) that take part in the text-mode comparison. */
export const TFIDF_POST_TEXT_CHARS = 800;
/** A word in at least this share of the site's posts is dropped as a stopword (text mode). */
export const CORPUS_STOPWORD_SHARE = 0.5;
/** The corpus stopword rule applies only with at least this many posts; fewer say too little. */
export const MIN_POSTS_FOR_CORPUS_STOPWORDS = 6;
/** The most borderline pairs one judging call receives. */
export const MAX_JUDGED_PAIRS = 60;
/** Rejected ideas younger than this still block a similar candidate. */
export const REJECTED_WINDOW_DAYS = 180;
/** The most related posts stored in an idea's evidence. */
export const MAX_SIMILAR_POSTS = 3;

export type DuplicateMode = "embeddings" | "text";
export type TargetType = "idea" | "post" | "cand";

/** One candidate (by position) that resembles one target. */
export type Match = { cand: number; type: TargetType; id: string; score: number };

export function pairKey(m: Pick<Match, "cand" | "type" | "id">): string {
  return `${m.cand}|${m.type}|${m.id}`;
}

export function tokenSet(text: string, language: string): Set<string> {
  return new Set(words(text, language));
}

/** Dice coefficient of two word sets, 0..1. */
export function dice(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both += 1;
  return (2 * both) / (a.size + b.size);
}

/** The text compared for meaning: title, angle and keyword. */
export function ideaText(i: { title: string; angle: string; keyword: string }): string {
  return `${i.title}\n${i.angle}\n${i.keyword}`.trim();
}

export type VectorTarget = { type: TargetType; id: string; vector: readonly number[] };

/**
 * Matches by cosine similarity. Keeps idea and candidate matches at or above IDEA_SIMILARITY and
 * post matches at or above SIMILAR_POST_MIN (so related posts can be shown). A candidate is only
 * compared with candidates that rank above it (smaller index).
 */
export function embeddingMatches(
  candidateVectors: readonly (readonly number[])[],
  targets: readonly VectorTarget[],
): Match[] {
  const out: Match[] = [];
  for (const [cand, v] of candidateVectors.entries()) {
    for (const t of targets) {
      if (t.type === "cand" && Number(t.id) >= cand) continue;
      if (t.vector.length !== v.length) continue;
      const score = cosine(v, t.vector);
      const min = t.type === "post" ? SIMILAR_POST_MIN : IDEA_SIMILARITY;
      if (score >= min) out.push({ cand, type: t.type, id: t.id, score });
    }
  }
  return out;
}

/** `title` is set for posts: the title alone is compared too, so a title-level duplicate is not diluted by the body. */
export type TextTarget = { type: TargetType; id: string; text: string; title?: string };

/** The text a post contributes in text mode: its title and the first part of its text. */
export function postDocument(title: string, text: string): string {
  return `${title}\n${text.replaceAll(/\s+/g, " ").trim().slice(0, TFIDF_POST_TEXT_CHARS)}`;
}

/** Small built-in English stopword list, used only when the site language is English. */
const ENGLISH_STOPWORDS: ReadonlySet<string> = new Set(
  (
    "a an the and or but nor so if of to in on at by for from with without about into onto over " +
    "under up down out off as is are was were be been being am do does did done doing have has " +
    "had having it its this that these those there here you your yours we our ours they their " +
    "them he she his her him i me my mine not no yes how what why when where who whom which " +
    "whose can could should would will shall may might must than then too very just more most " +
    "some any each every all both few other such only own same also get got make makes made " +
    "need needs way"
  ).split(" "),
);

function isEnglish(language: string): boolean {
  return safeLocale(language).split("-")[0] === "en";
}

/** Light plural folding for English so "marigolds" and "marigold" are one word. */
function foldEnglish(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** Content words of a text: segmented by language, built-in stopwords and (English) plurals folded. */
function contentWords(text: string, language: string): string[] {
  const english = isEnglish(language);
  const out: string[] = [];
  for (const w of words(text, language)) {
    if (english) {
      if (ENGLISH_STOPWORDS.has(w)) continue;
      out.push(foldEnglish(w));
    } else out.push(w);
  }
  return out;
}

function counts(tokens: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

type Weighted = { weights: Map<string, number>; norm: number };

function weigh(
  tokens: readonly string[],
  stop: ReadonlySet<string>,
  idf: ReadonlyMap<string, number>,
  fallbackIdf: number,
): Weighted {
  const weights = new Map<string, number>();
  let sum = 0;
  for (const [t, n] of counts(tokens)) {
    if (stop.has(t)) continue;
    const w = (1 + Math.log(n)) * (idf.get(t) ?? fallbackIdf);
    weights.set(t, w);
    sum += w * w;
  }
  return { weights, norm: Math.sqrt(sum) };
}

function weightedCosine(a: Weighted, b: Weighted): number {
  if (a.norm === 0 || b.norm === 0) return 0;
  const [small, large] = a.weights.size <= b.weights.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [t, w] of small.weights) {
    const o = large.weights.get(t);
    if (o !== undefined) dot += w * o;
  }
  return dot / (a.norm * b.norm);
}

/**
 * Matches by TF-IDF weighted word overlap, so rare shared words decide and common words do not.
 * Words are dropped as stopwords when they are on the built-in English list (English sites only) or
 * when they appear in at least CORPUS_STOPWORD_SHARE of the site's posts (any language; needs
 * MIN_POSTS_FOR_CORPUS_STOPWORDS posts). Keeps everything at or above the borderline level
 * (posts: the related level).
 */
export function lexicalMatches(
  candidateTexts: readonly string[],
  targets: readonly TextTarget[],
  language: string,
): Match[] {
  const candTokens = candidateTexts.map((t) => contentWords(t, language));
  const prepared = targets.map((t) => ({ ...t, tokens: contentWords(t.text, language) }));

  // The corpus is the existing posts and ideas plus the candidates (candidate targets repeat
  // the candidate texts and are not counted twice).
  const docs = [...candTokens, ...prepared.filter((t) => t.type !== "cand").map((t) => t.tokens)];
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const postDocs = prepared.filter((t) => t.type === "post");
  const stop = new Set<string>();
  if (postDocs.length >= MIN_POSTS_FOR_CORPUS_STOPWORDS) {
    const postDf = new Map<string, number>();
    for (const p of postDocs)
      for (const t of new Set(p.tokens)) postDf.set(t, (postDf.get(t) ?? 0) + 1);
    for (const [t, n] of postDf) if (n / postDocs.length >= CORPUS_STOPWORD_SHARE) stop.add(t);
  }
  const idf = new Map<string, number>();
  for (const [t, n] of df) idf.set(t, Math.log((docs.length + 1) / (n + 1)) + 1);
  const unseen = Math.log(docs.length + 1) + 1;

  const cands = candTokens.map((tokens) => weigh(tokens, stop, idf, unseen));
  const weighted = prepared.map((t) => ({
    ...t,
    w: weigh(t.tokens, stop, idf, unseen),
    titleW:
      t.title === undefined ? null : weigh(contentWords(t.title, language), stop, idf, unseen),
  }));
  const out: Match[] = [];
  for (const [cand, w] of cands.entries()) {
    for (const t of weighted) {
      if (t.type === "cand" && Number(t.id) >= cand) continue;
      const score = Math.max(weightedCosine(w, t.w), t.titleW ? weightedCosine(w, t.titleW) : 0);
      const min = t.type === "post" ? LEXICAL_SIMILAR_POST_MIN : LEXICAL_BORDERLINE;
      if (score >= min) out.push({ cand, type: t.type, id: t.id, score });
    }
  }
  return out;
}

/** Text-mode matches that are neither clearly the same nor clearly different. Highest overlap first. */
export function borderlineMatches(matches: readonly Match[]): Match[] {
  return matches
    .filter((m) => m.score >= LEXICAL_BORDERLINE && m.score < LEXICAL_DUPLICATE)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_JUDGED_PAIRS);
}

function isCertain(m: Match, mode: DuplicateMode, judgedSame: ReadonlySet<string>): boolean {
  if (mode === "embeddings")
    return m.score >= (m.type === "post" ? POST_SIMILARITY : IDEA_SIMILARITY);
  return m.score >= LEXICAL_DUPLICATE || judgedSame.has(pairKey(m));
}

export type DropReason = "duplicate_idea" | "duplicate_candidate" | "refresh_exists";

export type Decision =
  | { action: "new"; similarPosts: Match[] }
  | { action: "refresh"; post: Match; similarPosts: Match[]; overlap?: RankingOverlap }
  | { action: "drop"; reason: DropReason; of: string };

/**
 * Decides what happens to each candidate, in rank order (candidate 0 ranks highest).
 * - the same as an existing idea (open, accepted or recently rejected): dropped;
 * - the same as a better-ranked candidate that is kept: dropped;
 * - the same as a published post: turned into a refresh idea, unless an open or accepted refresh
 *   idea for that post already exists (then dropped).
 */
export function resolveCandidates(
  count: number,
  matches: readonly Match[],
  opts: {
    mode: DuplicateMode;
    judgedSame: ReadonlySet<string>;
    /** Post ids that already have an open or accepted refresh idea. */
    refreshPostIds: ReadonlySet<string>;
  },
): Decision[] {
  const kept = new Set<number>();
  const refreshed = new Set(opts.refreshPostIds);
  const similarMin = opts.mode === "embeddings" ? SIMILAR_POST_MIN : LEXICAL_SIMILAR_POST_MIN;
  const out: Decision[] = [];
  for (let i = 0; i < count; i += 1) {
    const own = matches.filter((m) => m.cand === i).sort((a, b) => b.score - a.score);
    const certain = own.filter((m) => isCertain(m, opts.mode, opts.judgedSame));
    const similarPosts = own
      .filter((m) => m.type === "post" && m.score >= similarMin)
      .slice(0, MAX_SIMILAR_POSTS);
    const idea = certain.find((m) => m.type === "idea");
    if (idea) {
      out.push({ action: "drop", reason: "duplicate_idea", of: idea.id });
      continue;
    }
    const cand = certain.find((m) => m.type === "cand" && kept.has(Number(m.id)));
    if (cand) {
      out.push({ action: "drop", reason: "duplicate_candidate", of: cand.id });
      continue;
    }
    const post = certain.find((m) => m.type === "post");
    if (post) {
      if (refreshed.has(post.id)) {
        out.push({ action: "drop", reason: "refresh_exists", of: post.id });
        continue;
      }
      refreshed.add(post.id);
      kept.add(i);
      out.push({ action: "refresh", post, similarPosts });
      continue;
    }
    kept.add(i);
    out.push({ action: "new", similarPosts });
  }
  return out;
}

/**
 * Second duplicate check, by what the site already ranks for. A candidate that the meaning-based
 * check kept as new, but whose target keyword an existing post ranks for (average position 20 or
 * better, see `findRankingOverlap`), becomes a refresh of that post, like a meaning-based match.
 * If that post already has a refresh idea, or another candidate in this run refreshes it, the
 * candidate is dropped. `overlaps[i]` belongs to candidate i. Posts not in `knownPostIds` are
 * ignored, because their title and excerpt are not available to describe the update.
 */
export function applyRankingOverlap(
  decisions: readonly Decision[],
  overlaps: readonly (RankingOverlap | null)[],
  opts: { refreshPostIds: ReadonlySet<string>; knownPostIds: ReadonlySet<string> },
): Decision[] {
  const used = new Set(opts.refreshPostIds);
  for (const d of decisions) if (d.action === "refresh") used.add(d.post.id);
  return decisions.map((d, i): Decision => {
    const o = overlaps[i];
    if (d.action !== "new" || !o || !opts.knownPostIds.has(o.wp_post_id)) return d;
    if (used.has(o.wp_post_id))
      return { action: "drop", reason: "refresh_exists", of: o.wp_post_id };
    used.add(o.wp_post_id);
    return {
      action: "refresh",
      post: { cand: i, type: "post", id: o.wp_post_id, score: 1 },
      similarPosts: d.similarPosts,
      overlap: o,
    };
  });
}
