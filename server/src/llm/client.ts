import type { ModelRole } from "@scp/shared";
import { type Logger, pino } from "pino";
import type { z } from "zod";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { llmCalls } from "../db/schema.js";
import { currentStep } from "../jobs/step-context.js";
import { describeUnknownError } from "../log-safe.js";
import type { Pricing } from "../settings/schemas.js";
import { getSetting } from "../settings/store.js";
import {
  CACHE_WRITE_FACTOR,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_SEARCHES,
  LONG_PROMPT_PRICES,
} from "./defaults.js";
import {
  InvalidOutputError,
  LlmAbortedError,
  LlmError,
  ModelRefusalError,
  TruncatedOutputError,
} from "./errors.js";
import { defaultAdapters } from "./registry.js";
import { type ResolvedRole, resolveRole } from "./roles.js";
import type {
  AdapterMap,
  AdapterObjectResult,
  AdapterTextResult,
  CallContext,
  Citation,
  Llm,
  LlmMessage,
  ProviderAdapter,
  Usage,
} from "./types.js";
import { assertUnderUsageLimit, invalidateSpendCache } from "./usage-limit.js";

export type CreateLlmOptions = {
  db: Db;
  config: Config;
  siteId: string;
  jobId?: string;
  /** Replace the real adapters (tests). */
  adapters?: AdapterMap;
  /** Where accounting failures are logged. Defaults to a pino logger on stdout. */
  log?: Logger;
};

const MAX_ERROR_TEXT = 300;
/** Ends the error text of a failed call whose tokens and cost are an estimate. */
export const ESTIMATED_MARK = " (estimated usage)";

/** Provider-neutral LLM client. Resolves each role, calls the adapter, logs every provider call. */
export function createLlm(opts: CreateLlmOptions): Llm {
  const { db, config, siteId } = opts;
  const adapters = opts.adapters ?? defaultAdapters();
  const log = opts.log ?? pino({ name: "llm" });

  async function resolve(role: ModelRole): Promise<{ r: ResolvedRole; adapter: ProviderAdapter }> {
    const r = await resolveRole({ db, config, adapters }, siteId, role);
    return { r, adapter: adapters[r.provider] };
  }

  /** Runs one provider call and writes one llm_calls row, whether it succeeds or fails. */
  async function tracked<T>(
    role: ModelRole,
    r: ResolvedRole,
    signal: AbortSignal | undefined,
    fn: (ctx: CallContext) => Promise<T>,
    usageOf: (result: T) => Usage,
  ): Promise<T> {
    if (signal?.aborted) throw new LlmAbortedError();
    await assertUnderUsageLimit(db, siteId);
    const ctx: CallContext = {
      key: r.key,
      model: r.model,
      ...(r.effort ? { effort: r.effort } : {}),
      ...(signal ? { signal } : {}),
    };
    let started = performance.now();
    const recordFailure = (err: unknown) => {
      const known = err instanceof LlmError ? err : null;
      const text = known ? `${known.code}: ${known.message}` : "unexpected_error";
      return recordSafely(
        role,
        r,
        Math.round(performance.now() - started),
        known?.usage ?? null,
        known?.usageEstimated
          ? `${text.slice(0, MAX_ERROR_TEXT - ESTIMATED_MARK.length)}${ESTIMATED_MARK}`
          : text,
      );
    };
    // The adapter sends the request again after this, so the lost one gets its own row.
    ctx.onLostAttempt = async (err) => {
      await recordFailure(err);
      await assertUnderUsageLimit(db, siteId);
      started = performance.now();
    };
    let result: T;
    try {
      result = await fn(ctx);
    } catch (err) {
      await recordFailure(err);
      throw err;
    }
    // A failure to record accounting must never discard a successful (and paid for) result.
    await recordSafely(role, r, Math.round(performance.now() - started), usageOf(result), null);
    return result;
  }

  /** Writes the llm_calls row. A failure is logged and swallowed, so it cannot mask a result or the original error. */
  async function recordSafely(
    role: ModelRole,
    r: ResolvedRole,
    durationMs: number,
    usage: Usage | null,
    error: string | null,
  ): Promise<void> {
    try {
      await record(role, r, durationMs, usage, error);
    } catch (err) {
      log.error(
        { err: describeUnknownError(err), role, provider: r.provider, model: r.model },
        "could not record llm call",
      );
    }
  }

  async function record(
    role: ModelRole,
    r: ResolvedRole,
    durationMs: number,
    usage: Usage | null,
    error: string | null,
  ): Promise<void> {
    const cost = usage ? costOf(await getSetting(db, siteId, "pricing"), r.model, usage) : null;
    const inserted = db.insert(llmCalls).values({
      siteId,
      jobId: opts.jobId ?? null,
      step: currentStep(),
      role,
      provider: r.provider,
      model: r.model,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      cachedInputTokens: usage?.cachedInputTokens ?? null,
      cacheWriteTokens: usage?.cacheWriteTokens ?? null,
      thinkingTokens: usage?.thinkingTokens ?? null,
      costUsd: cost === null ? null : cost.toFixed(6),
      durationMs,
      status: error ? "error" : "ok",
      error: error ? error.slice(0, MAX_ERROR_TEXT) : null,
    });
    await inserted;
    // The token limit counts calls without a price too.
    if (usage) invalidateSpendCache(siteId);
  }

  const textUsage = (x: AdapterTextResult) => x.usage;
  // Searches are part of a call's cost (pricing `search_per_1k`), so they travel with its usage.
  const objectUsage = (x: AdapterObjectResult) =>
    x.searchesUsed ? { ...x.usage, searches: x.searchesUsed } : x.usage;

  return {
    async generateText(req) {
      const { r, adapter } = await resolve(req.role);
      return tracked(
        req.role,
        r,
        req.signal,
        (ctx) =>
          adapter.generateText(ctx, {
            messages: req.messages,
            maxOutputTokens: req.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
            cacheableSystem: req.cacheableSystem ?? false,
            ...(req.system !== undefined ? { system: req.system } : {}),
          }),
        textUsage,
      );
    },

    async generateObject(req) {
      const { r, adapter } = await resolve(req.role);
      // Search is offered only when the provider hosts it and the caller allows at least one.
      const webSearch =
        req.webSearch && req.webSearch.maxSearches > 0 && adapter.capabilities.webSearch
          ? { maxSearches: req.webSearch.maxSearches }
          : undefined;
      const base = {
        maxOutputTokens: req.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
        cacheableSystem: req.cacheableSystem ?? false,
        schema: req.schema,
        schemaName: req.schemaName ?? "output",
        ...(req.system !== undefined ? { system: req.system } : {}),
      };
      const attempt = (messages: LlmMessage[], search: typeof webSearch) =>
        tracked(
          req.role,
          r,
          req.signal,
          (ctx) =>
            adapter.generateObject(ctx, {
              ...base,
              messages,
              ...(search ? { webSearch: search } : {}),
            }),
          objectUsage,
        );
      const searchInfo = (results: AdapterObjectResult[]) => ({
        searchesUsed: results.reduce((n, x) => n + (x.searchesUsed ?? 0), 0),
        searchAvailable: webSearch !== undefined,
        searchResults: dedupeCitations(results.flatMap((x) => x.searchResults ?? [])),
        searchPages: dedupeCitations(results.flatMap((x) => x.searchPages ?? [])),
        searchQueries: [...new Set(results.flatMap((x) => x.searchQueries ?? []))],
      });

      const first = await attempt(req.messages, webSearch);
      const firstCheck = check(first, req.schema);
      if (firstCheck.ok) {
        return { object: firstCheck.value, usage: first.usage, ...searchInfo([first]) };
      }

      // One repair attempt that shows the model what was wrong. It needs no search.
      const second = await attempt(
        [
          ...req.messages,
          { role: "assistant", content: first.text },
          {
            role: "user",
            content: `Your previous reply did not match the required JSON schema:\n${firstCheck.issues
              .map((i) => `- ${i}`)
              .join("\n")}\nReply again with only the corrected JSON.`,
          },
        ],
        undefined,
      );
      const secondCheck = check(second, req.schema);
      if (secondCheck.ok) {
        return {
          object: secondCheck.value,
          usage: sumUsage(first.usage, second.usage),
          ...searchInfo([first, second]),
        };
      }
      throw new InvalidOutputError(secondCheck.issues);
    },

    async research(req) {
      const { r, adapter } = await resolve("research");
      const res = await tracked(
        "research",
        r,
        req.signal,
        (ctx) =>
          adapter.research(ctx, {
            query: req.query,
            maxSearches: req.maxSearches ?? DEFAULT_MAX_SEARCHES,
            maxOutputTokens: req.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
            ...(req.system !== undefined ? { system: req.system } : {}),
          }),
        (x) => x.usage,
      );
      // Like generateObject: partial research text is never returned silently.
      if (res.stopReason === "length") throw new TruncatedOutputError();
      if (res.stopReason === "refusal" || res.stopReason === "content_filter") {
        throw new ModelRefusalError();
      }
      return res;
    },

    async embed(req) {
      const { r, adapter } = await resolve("embeddings");
      const batchSize = Math.max(1, adapter.maxEmbedBatch);
      const vectors: number[][] = [];
      let usage: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
      for (let i = 0; i < req.texts.length; i += batchSize) {
        const batch = req.texts.slice(i, i + batchSize);
        const res = await tracked(
          "embeddings",
          r,
          req.signal,
          (ctx) => adapter.embed(ctx, batch),
          (x) => x.usage,
        );
        vectors.push(...res.vectors);
        usage = sumUsage(usage, res.usage);
      }
      return { vectors, model: r.model, usage };
    },

    async generateImage(req) {
      const { r, adapter } = await resolve("image");
      const res = await tracked(
        "image",
        r,
        req.signal,
        (ctx) =>
          adapter.generateImage(ctx, {
            prompt: req.prompt,
            ...(req.size !== undefined ? { size: req.size } : {}),
          }),
        (x) => x.usage,
      );
      return { bytes: res.bytes, mediaType: res.mediaType, model: r.model };
    },
  };
}

type Check<T> = { ok: true; value: T } | { ok: false; issues: string[] };

function check<T>(res: AdapterTextResult, schema: z.ZodType<T>): Check<T> {
  if (res.stopReason === "length") throw new TruncatedOutputError();
  if (res.stopReason === "refusal" || res.stopReason === "content_filter") {
    throw new ModelRefusalError();
  }
  const json = parseJsonReply(res.text);
  if (json === undefined) return { ok: false, issues: ["The reply was not valid JSON."] };
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((i) => {
      const path = i.path.map(String).join(".");
      return path ? `${path}: ${i.message}` : i.message;
    }),
  };
}

/**
 * Parses a JSON reply. Without a schema-constrained mode (calls with web search ask for JSON in
 * the prompt) a model may wrap the object in a code fence or add a sentence around it, so the
 * outermost object is tried when the whole text does not parse. Undefined when nothing parses.
 */
export function parseJsonReply(text: string): unknown {
  const attempts = [text.trim()];
  const fence = /```(?:json)?\s*\n([\s\S]*?)\n?```/i.exec(text);
  if (fence?.[1]) attempts.push(fence[1].trim());
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) attempts.push(text.slice(start, end + 1));
  for (const a of attempts) {
    try {
      return JSON.parse(a) as unknown;
    } catch {
      // try the next form
    }
  }
  return undefined;
}

function dedupeCitations(list: readonly Citation[]): Citation[] {
  const seen = new Map<string, Citation>();
  for (const c of list) if (!seen.has(c.url)) seen.set(c.url, c);
  return [...seen.values()];
}

function sumUsage(a: Usage, b: Usage): Usage {
  const add = (x: number | null, y: number | null) =>
    x === null && y === null ? null : (x ?? 0) + (y ?? 0);
  return {
    inputTokens: add(a.inputTokens, b.inputTokens),
    outputTokens: add(a.outputTokens, b.outputTokens),
    cachedInputTokens: add(a.cachedInputTokens, b.cachedInputTokens),
    cacheWriteTokens: add(a.cacheWriteTokens ?? null, b.cacheWriteTokens ?? null),
    thinkingTokens: add(a.thinkingTokens ?? null, b.thinkingTokens ?? null),
    searches: add(a.searches ?? null, b.searches ?? null),
  };
}

/** Cost in USD from the site's pricing setting, or null when the model has no price or tokens are unknown. */
export function costOf(pricing: Pricing, model: string, usage: Usage): number | null {
  const price = pricing[model];
  if (!price || usage.inputTokens === null || usage.outputTokens === null) return null;
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  const uncached = Math.max(0, usage.inputTokens - cached - written);
  const largest = usage.largestInputTokens ?? usage.inputTokens;
  const factor =
    LONG_PROMPT_PRICES.find((p) => model.startsWith(p.model) && largest > p.aboveInputTokens)
      ?.factor ?? 1;
  const cachedRate = price.cached_input_per_mtok ?? price.input_per_mtok;
  const searches = ((usage.searches ?? 0) * (price.search_per_1k ?? 0)) / 1000;
  return (
    (factor *
      (uncached * price.input_per_mtok +
        written * price.input_per_mtok * CACHE_WRITE_FACTOR +
        cached * cachedRate +
        usage.outputTokens * price.output_per_mtok)) /
      1_000_000 +
    searches
  );
}
