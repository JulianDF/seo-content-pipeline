import { z } from "zod";
import type { Db } from "../../db/client.js";
import type { FetchOptions } from "../../lib/fetch.js";
import { UNTRUSTED_CONTENT_RULES, wrapUntrusted } from "../../lib/untrusted.js";
import type { Llm } from "../../llm/types.js";
import { looksLikeQuestion, safeLocale, termKey } from "./text.js";

export type ExpandedTerm = {
  term: string;
  kind: "keyword" | "question";
  /** 0..1, how much to trust the term. Estimates stay below imported data. */
  weight: number;
  provider: string;
};

export type ProviderContext = {
  db: Db;
  siteId: string;
  llm: Llm;
  /** BCP 47 tag of the site language. */
  language: string;
  signal?: AbortSignal;
  /** Test hooks for fetchPublicUrl (resolver and request). */
  fetchOptions?: Pick<FetchOptions, "resolver" | "request">;
  now?: () => number;
};

/** A free source of related terms for seed topics. Terms are estimates and carry no volume. */
export interface SignalProvider {
  readonly name: string;
  expand(seeds: readonly string[], ctx: ProviderContext): Promise<ExpandedTerm[]>;
}

const MODEL_WEIGHT = 0.4;
const SEEDS_PER_CALL = 8;
const TERMS_PER_SEED = 12;

const modelTermsSchema = z.object({
  terms: z
    .array(z.object({ term: z.string().min(1).max(200), kind: z.enum(["keyword", "question"]) }))
    .max(SEEDS_PER_CALL * TERMS_PER_SEED * 2),
});

/** Asks the `fast` model for related searches and questions. Output is an estimate. */
export const modelProvider: SignalProvider = {
  name: "model",
  async expand(seeds, ctx) {
    const language = displayLanguage(ctx.language);
    const out: ExpandedTerm[] = [];
    for (let i = 0; i < seeds.length; i += SEEDS_PER_CALL) {
      const batch = seeds.slice(i, i + SEEDS_PER_CALL);
      const res = await ctx.llm.generateObject({
        role: "fast",
        schema: modelTermsSchema,
        schemaName: "related_searches",
        maxOutputTokens: 3000,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        system: `You suggest what people search for on the web. Write every term in ${language} (BCP 47: ${ctx.language}), the way a native speaker would type it into a search box. Use the kinds "keyword" for short searches and "question" for full questions. These are estimates, not measured data. ${UNTRUSTED_CONTENT_RULES}`,
        messages: [
          {
            role: "user",
            content: `For each seed topic below, give about ${TERMS_PER_SEED} related searches and questions an audience would type. Return them all in one list.\n${wrapUntrusted("seed-topics", batch.map((s) => `- ${s}`).join("\n"))}`,
          },
        ],
      });
      for (const t of res.object.terms) {
        out.push({
          term: t.term.trim(),
          kind:
            t.kind === "question" || looksLikeQuestion(t.term, ctx.language)
              ? "question"
              : "keyword",
          weight: MODEL_WEIGHT,
          provider: "model",
        });
      }
    }
    return out;
  },
};

export function displayLanguage(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(safeLocale(tag)) ?? tag;
  } catch {
    return tag;
  }
}

/** Removes empty terms and terms that repeat (case-insensitively), keeping the first. */
export function uniqueTerms(terms: readonly ExpandedTerm[], language: string): ExpandedTerm[] {
  const seen = new Set<string>();
  const out: ExpandedTerm[] = [];
  for (const t of terms) {
    const key = termKey(t.term, language);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}
