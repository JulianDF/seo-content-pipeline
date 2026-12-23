import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { settings } from "../../db/schema.js";
import { fetchPublicUrl } from "../../lib/fetch.js";
import type { ExpandedTerm, ProviderContext, SignalProvider } from "./providers.js";
import { looksLikeQuestion, questionWords, safeLocale } from "./text.js";

/**
 * Search autocomplete suggestions, from the public suggest endpoint of a web search engine.
 *
 * This is an UNOFFICIAL endpoint: it has no published terms, no stability promise and may
 * change, rate limit or block requests at any time. It is therefore OFF by default
 * (`signals_settings.autocomplete_enabled`). Everything that touches it lives in this file.
 * Results are cached for 7 days in the settings table, under a key that is not part of the
 * settings registry, so it cannot be read or changed through the settings API.
 */
export const SUGGEST_ENDPOINT = "https://suggestqueries.google.com/complete/search";
export const CACHE_KEY = "signals_autocomplete_cache";
export const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const AUTOCOMPLETE_WEIGHT = 0.6;
const MAX_SEEDS = 10;
const PREFIXES_PER_SEED = 3;

const cacheSchema = z.object({
  entries: z.record(z.string(), z.object({ at: z.number(), suggestions: z.array(z.string()) })),
});
type Cache = z.infer<typeof cacheSchema>;

async function loadCache(ctx: ProviderContext): Promise<Cache> {
  const [row] = await ctx.db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.siteId, ctx.siteId), eq(settings.key, CACHE_KEY)))
    .limit(1);
  const parsed = cacheSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : { entries: {} };
}

async function saveCache(ctx: ProviderContext, cache: Cache, now: number): Promise<void> {
  const fresh = Object.entries(cache.entries)
    .filter(([, e]) => now - e.at < CACHE_TTL_MS)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_CACHE_ENTRIES);
  const value: Cache = { entries: Object.fromEntries(fresh) };
  await ctx.db
    .insert(settings)
    .values({ siteId: ctx.siteId, key: CACHE_KEY, value, updatedAt: new Date(now) })
    .onConflictDoUpdate({
      target: [settings.siteId, settings.key],
      set: { value, updatedAt: new Date(now) },
    });
}

const responseSchema = z.tuple([z.string(), z.array(z.string())]).rest(z.unknown());

async function fetchSuggestions(query: string, ctx: ProviderContext): Promise<string[]> {
  const lang = safeLocale(ctx.language).split("-")[0] ?? "en";
  const url = `${SUGGEST_ENDPOINT}?client=firefox&hl=${encodeURIComponent(lang)}&q=${encodeURIComponent(query)}`;
  const page = await fetchPublicUrl(url, {
    timeoutMs: 8_000,
    maxBytes: 100_000,
    accept: ["application/json", "text/"],
    ...(ctx.fetchOptions ?? {}),
  });
  if (page.status !== 200) throw new Error(`autocomplete endpoint answered ${page.status}`);
  let json: unknown;
  try {
    json = JSON.parse(page.text);
  } catch {
    throw new Error("autocomplete endpoint returned something that is not JSON");
  }
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) throw new Error("autocomplete endpoint returned an unexpected shape");
  return parsed.data[1];
}

export const autocompleteProvider: SignalProvider = {
  name: "autocomplete",
  async expand(seeds, ctx) {
    const now = (ctx.now ?? Date.now)();
    const cache = await loadCache(ctx);
    const prefixes = questionWords(ctx.language).slice(0, PREFIXES_PER_SEED);
    const out: ExpandedTerm[] = [];
    let changed = false;
    for (const seed of seeds.slice(0, MAX_SEEDS)) {
      const queries = [seed, ...prefixes.map((p) => `${p} ${seed}`)];
      for (const q of queries) {
        const key = `${safeLocale(ctx.language)}|${q}`;
        let entry = cache.entries[key];
        if (!entry || now - entry.at >= CACHE_TTL_MS) {
          try {
            entry = { at: now, suggestions: await fetchSuggestions(q, ctx) };
          } catch (err) {
            throw new Error(
              `Search autocomplete failed for "${q}": ${err instanceof Error ? err.message : "unknown error"}. It uses an unofficial endpoint; turn it off in the signals settings if this keeps happening.`,
            );
          }
          cache.entries[key] = entry;
          changed = true;
        }
        entry.suggestions.forEach((s, rank) => {
          const term = s.trim();
          if (term === "") return;
          out.push({
            term,
            kind: looksLikeQuestion(term, ctx.language) ? "question" : "keyword",
            weight: Math.max(0.3, AUTOCOMPLETE_WEIGHT + 0.1 - rank * 0.03),
            provider: "autocomplete",
          });
        });
      }
    }
    if (changed) await saveCache(ctx, cache, now);
    return out;
  },
};
