/**
 * Language-aware text helpers for the article measurements. Words and sentences come from
 * Intl.Segmenter, so Chinese, Japanese, Thai, Arabic and Hebrew are handled. Matching is
 * case-insensitive and diacritic-insensitive.
 */

const wordSegmenters = new Map<string, Intl.Segmenter>();
const sentenceSegmenters = new Map<string, Intl.Segmenter>();
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function segmenter(
  cache: Map<string, Intl.Segmenter>,
  language: string,
  granularity: "word" | "sentence",
): Intl.Segmenter {
  let s = cache.get(language);
  if (!s) {
    s = new Intl.Segmenter(language, { granularity });
    cache.set(language, s);
  }
  return s;
}

/**
 * Combining marks that are diacritics rather than letters: Latin, Greek and Cyrillic accents,
 * Hebrew points and cantillation, Arabic harakat and Quranic marks, plus the Arabic tatweel.
 * Vowel signs of Indic and Southeast Asian scripts are not here: they are part of the word.
 * Japanese voicing marks are not here either, because か and が are different words.
 */
const DIACRITIC_RANGES: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f],
  [0x0483, 0x0489],
  [0x0591, 0x05bd],
  [0x05bf, 0x05bf],
  [0x05c1, 0x05c2],
  [0x05c4, 0x05c5],
  [0x05c7, 0x05c7],
  [0x0610, 0x061a],
  [0x0640, 0x0640],
  [0x064b, 0x065f],
  [0x0670, 0x0670],
  [0x06d6, 0x06dc],
  [0x06df, 0x06e4],
  [0x06e7, 0x06e8],
  [0x06ea, 0x06ed],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];

function isDiacritic(cp: number): boolean {
  return DIACRITIC_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
}

function stripDiacritics(text: string): string {
  let out = "";
  for (const ch of text) {
    if (!isDiacritic(ch.codePointAt(0) ?? 0)) out += ch;
  }
  return out;
}

/** Letters that NFKD does not split into a base letter and a mark. */
const FOLDS: Record<string, string> = {
  ı: "i",
  ß: "ss",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  ħ: "h",
  æ: "ae",
  œ: "oe",
  þ: "th",
};
const FOLD_RE = new RegExp(`[${Object.keys(FOLDS).join("")}]`, "gu");

function lower(text: string, language: string): string {
  try {
    return text.toLocaleLowerCase(language);
  } catch {
    return text.toLowerCase();
  }
}

/** Case-folded, diacritic-free form used for every comparison. */
export function normalizeForMatch(text: string, language: string): string {
  return stripDiacritics(lower(text, language).normalize("NFKD"))
    .normalize("NFC")
    .replaceAll(FOLD_RE, (c) => FOLDS[c] ?? c);
}

/** Word-like segments of `text`, normalised for matching. */
export function wordTokens(text: string, language: string): string[] {
  const out: string[] = [];
  for (const part of segmenter(wordSegmenters, language, "word").segment(text)) {
    if (!part.isWordLike) continue;
    const t = normalizeForMatch(part.segment, language);
    if (t !== "") out.push(t);
  }
  return out;
}

/** Number of sentences that contain at least one letter or digit. */
export function countSentences(text: string, language: string): number {
  let n = 0;
  for (const part of segmenter(sentenceSegmenters, language, "sentence").segment(text)) {
    if (/[\p{L}\p{N}]/u.test(part.segment)) n += 1;
  }
  return n;
}

/** User-perceived characters, so an emoji or a letter with accents counts once. */
export function countCharacters(text: string): number {
  let n = 0;
  for (const _ of graphemes.segment(text)) n += 1;
  return n;
}

/** Scripts written without spaces between words, where segmentation can differ by context. */
const NO_SPACE_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * Hebrew and Arabic attach some prepositions, conjunctions and the article to the next word
 * (Hebrew "ו", "ה", "ב", Arabic "ال", "و", "ب"). A text word that is a keyword word with one of
 * these in front still counts as that word.
 */
const HEBREW_PREFIX = /^[ובכלמהש]{1,3}$/u;
const ARABIC_PREFIXES = new Set([
  "ال",
  "و",
  "ف",
  "ب",
  "ك",
  "ل",
  "لل",
  "وال",
  "فال",
  "بال",
  "كال",
  "ولل",
  "فلل",
]);

function primaryLanguage(language: string): string {
  return language.split("-")[0]?.toLowerCase() ?? "";
}

function tokenMatches(text: string, keyword: string, lang: string): boolean {
  if (text === keyword) return true;
  if (text.length <= keyword.length || !text.endsWith(keyword)) return false;
  const prefix = text.slice(0, text.length - keyword.length);
  if (lang === "he" || lang === "iw" || lang === "yi") return HEBREW_PREFIX.test(prefix);
  if (lang === "ar" || lang === "fa" || lang === "ur") return ARABIC_PREFIXES.has(prefix);
  return false;
}

export type Matcher = {
  /** The keyword's normalised words. Empty when the keyword has no letters or digits. */
  tokens: string[];
  /** Index of the first text word of the first match, or -1. */
  find(textTokens: readonly string[]): number;
};

/**
 * Matches a keyword or phrase against tokenised text: its words in order, with at most
 * `maxGap` other words between neighbours. For scripts written without spaces, a match of the
 * joined characters also counts, because word boundaries there depend on context.
 */
export function matcher(phrase: string, language: string, maxGap = 2): Matcher {
  const tokens = wordTokens(phrase, language);
  const lang = primaryLanguage(language);
  const joined = tokens.join("");
  const noSpace = NO_SPACE_SCRIPT.test(phrase);

  function sequenceAt(text: readonly string[], start: number): boolean {
    let pos = start;
    for (let k = 1; k < tokens.length; k++) {
      const want = tokens[k] as string;
      let found = -1;
      for (let j = pos + 1; j <= Math.min(text.length - 1, pos + 1 + maxGap); j++) {
        if (tokenMatches(text[j] as string, want, lang)) {
          found = j;
          break;
        }
      }
      if (found === -1) return false;
      pos = found;
    }
    return true;
  }

  return {
    tokens,
    find(text) {
      if (tokens.length === 0) return -1;
      const first = tokens[0] as string;
      for (let i = 0; i < text.length; i++) {
        if (tokenMatches(text[i] as string, first, lang) && sequenceAt(text, i)) return i;
      }
      if (noSpace) {
        // Character-level search over the joined words; report the word where it starts.
        let offset = 0;
        const starts = text.map((t) => {
          const s = offset;
          offset += t.length;
          return s;
        });
        const at = text.join("").indexOf(joined);
        if (at >= 0) {
          let idx = 0;
          while (idx + 1 < starts.length && (starts[idx + 1] as number) <= at) idx += 1;
          return idx;
        }
      }
      return -1;
    },
  };
}

/** Sentences of `text` that contain a letter or digit. Line breaks also end a sentence. */
export function splitSentences(text: string, language: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    for (const part of segmenter(sentenceSegmenters, language, "sentence").segment(line)) {
      if (/[\p{L}\p{N}]/u.test(part.segment)) out.push(part.segment);
    }
  }
  return out;
}

export type AllWordsMatcher = {
  /** The keyword's normalised content words. Empty when it has none. */
  tokens: string[];
  /** True when every keyword word is in the text, in any order, with the same tolerance as `matcher`. */
  test(textTokens: readonly string[]): boolean;
};

/**
 * Close match: the text has every content word of the phrase, in any order and any distance.
 * Each word is compared like in `matcher` (case, diacritics, Hebrew and Arabic prefixes). A
 * one-character word is ignored when the phrase has longer words ("a", "e").
 */
export function allWordsMatcher(phrase: string, language: string): AllWordsMatcher {
  const all = wordTokens(phrase, language);
  const longer = all.filter((t) => [...t].length > 1);
  const tokens = longer.length > 0 ? longer : all;
  const lang = primaryLanguage(language);
  return {
    tokens,
    test(text) {
      if (tokens.length === 0) return false;
      return tokens.every((want) => text.some((t) => tokenMatches(t, want, lang)));
    },
  };
}
