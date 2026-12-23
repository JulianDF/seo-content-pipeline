/** Language-aware text helpers. No ASCII-only lower-casing or splitting. */

export function safeLocale(language: string): string {
  try {
    return Intl.getCanonicalLocales(language)[0] ?? "en";
  } catch {
    return "en";
  }
}

/** Case-folded, whitespace-collapsed form of a term, used to compare terms. */
export function termKey(term: string, language: string): string {
  return term
    .normalize("NFKC")
    .replaceAll(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase(safeLocale(language));
}

/** Word-like tokens of a text, case-folded, using the language's word rules. */
export function words(text: string, language: string): string[] {
  const locale = safeLocale(language);
  const seg = new Intl.Segmenter(locale, { granularity: "word" });
  const out: string[] = [];
  for (const s of seg.segment(text.normalize("NFKC"))) {
    if (s.isWordLike) out.push(s.segment.toLocaleLowerCase(locale));
  }
  return out;
}

/** Jaccard similarity of the word sets of two texts, 0..1. */
export function wordOverlap(a: string, b: string, language: string): number {
  const x = new Set(words(a, language));
  const y = new Set(words(b, language));
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both / (x.size + y.size - both);
}

const QUESTION_WORDS: Record<string, readonly string[]> = {
  en: [
    "how",
    "what",
    "why",
    "when",
    "where",
    "who",
    "which",
    "can",
    "does",
    "do",
    "is",
    "are",
    "should",
    "will",
    "could",
    "would",
  ],
  de: [
    "wie",
    "was",
    "warum",
    "wann",
    "wo",
    "wer",
    "welche",
    "welcher",
    "welches",
    "kann",
    "ist",
    "sind",
    "soll",
    "sollte",
    "wieso",
    "weshalb",
  ],
  fr: [
    "comment",
    "quoi",
    "pourquoi",
    "quand",
    "où",
    "qui",
    "quel",
    "quelle",
    "quels",
    "quelles",
    "est-ce",
    "peut",
    "puis-je",
  ],
  es: [
    "cómo",
    "como",
    "qué",
    "cuándo",
    "cuando",
    "dónde",
    "donde",
    "quién",
    "quien",
    "cuál",
    "cual",
    "cuánto",
    "cuanto",
  ],
  it: ["come", "cosa", "perché", "perche", "quando", "dove", "chi", "quale", "quanto", "posso"],
  pt: ["como", "porque", "quando", "onde", "quem", "qual", "quanto", "posso"],
  nl: ["hoe", "wat", "waarom", "wanneer", "waar", "wie", "welke", "kan", "is", "zijn"],
  sv: ["hur", "vad", "varför", "när", "var", "vem", "vilken", "kan"],
  tr: ["nasıl", "ne", "neden", "niçin", "ne zaman", "nerede", "kim", "hangi", "kaç"],
  ru: ["как", "что", "почему", "когда", "где", "кто", "какой", "какая", "сколько"],
  pl: ["jak", "co", "dlaczego", "kiedy", "gdzie", "kto", "który", "ile"],
  he: ["איך", "מה", "למה", "מתי", "איפה", "מי", "איזה", "כמה", "האם"],
  ar: ["كيف", "ما", "ماذا", "لماذا", "متى", "أين", "من", "أي", "كم", "هل"],
  fa: ["چگونه", "چه", "چرا", "کی", "کجا", "چند", "آیا"],
  hi: ["कैसे", "क्या", "क्यों", "कब", "कहाँ", "कौन", "कितना"],
  ja: ["どうやって", "なぜ", "いつ", "どこ", "誰", "何"],
  zh: ["如何", "怎么", "什么", "为什么", "何时", "哪里", "谁"],
};

const QUESTION_MARKS = ["?", "？", "؟", "¿"];

/** Question words for the language's primary subtag (empty list when unknown). */
export function questionWords(language: string): readonly string[] {
  const primary = safeLocale(language).split("-")[0] ?? "en";
  return QUESTION_WORDS[primary] ?? [];
}

/** True for terms ending in a question mark, or starting with a question word of the language. */
export function looksLikeQuestion(term: string, language: string): boolean {
  const t = term.trim();
  if (t === "") return false;
  if (QUESTION_MARKS.some((m) => t.endsWith(m) || t.startsWith(m))) return true;
  const list = questionWords(language);
  if (list.length === 0) return false;
  const lower = t.normalize("NFKC").toLocaleLowerCase(safeLocale(language));
  const first = words(lower, language)[0];
  if (!first) return false;
  const multi = list.filter((w) => w.includes(" "));
  if (multi.some((w) => lower.startsWith(`${w} `))) return true;
  return list.includes(first) && words(lower, language).length >= 2;
}
