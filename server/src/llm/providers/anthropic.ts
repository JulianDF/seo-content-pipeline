import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { Effort } from "@scp/shared";
import { REQUEST_TIMEOUT_MS, SDK_MAX_RETRIES } from "../defaults.js";
import {
  LlmAbortedError,
  LlmError,
  NotImplementedError,
  ProviderAuthError,
  ProviderRateLimitError,
  ProviderRequestError,
  ProviderUnavailableError,
} from "../errors.js";
import type {
  AdapterObjectRequest,
  AdapterObjectResult,
  AdapterResearchRequest,
  AdapterTextRequest,
  AdapterTextResult,
  CallContext,
  Citation,
  KeyTestResult,
  LlmMessage,
  ModelListing,
  ProviderAdapter,
  ResearchResult,
  StopReason,
  Usage,
} from "../types.js";
import { searchJsonNote } from "./search-json.js";

/** The slice of the Anthropic SDK client the adapter uses. Injectable for tests. */
export type AnthropicClientLike = {
  createMessage(
    body: Anthropic.MessageCreateParamsNonStreaming,
    opts: { signal?: AbortSignal },
  ): Promise<Anthropic.Message>;
  listModels(opts: { signal?: AbortSignal }): AsyncIterable<Anthropic.ModelInfo>;
};
export type AnthropicClientFactory = (apiKey: string) => AnthropicClientLike;

export const defaultAnthropicClientFactory: AnthropicClientFactory = (apiKey) => {
  const client = new Anthropic({
    apiKey,
    timeout: REQUEST_TIMEOUT_MS,
    maxRetries: SDK_MAX_RETRIES,
  });
  return {
    createMessage: (body, opts) => client.messages.create(body, { signal: opts.signal }),
    listModels: (opts) => client.models.list({ limit: 100 }, { signal: opts.signal }),
  };
};

/**
 * Callers give `maxOutputTokens` as a budget for the visible answer. Current Claude models think
 * by default, and on the Messages API `max_tokens` covers thinking plus text, so a budget sized
 * for the text alone stops with `max_tokens` before the answer is complete (seen live: an
 * 800-word draft cut off at 4,000 and again at 8,000 tokens).
 *
 * The role's effort (`output_config.effort`, documented as the control for thinking depth) sets
 * how much the model thinks, and the adapter adds an allowance for it on top of the visible
 * budget. The allowance is a ceiling for `max_tokens`, not a thinking budget: effort is soft
 * guidance and the model may use less.
 */
export const THINKING_HEADROOM_TOKENS: Record<Effort, number> = {
  low: 4_000,
  medium: 8_000,
  high: 16_000,
};
/** Allowance when a call has no effort (a role set up before efforts existed). */
const DEFAULT_HEADROOM_TOKENS = THINKING_HEADROOM_TOKENS.medium;
/** Upper bound for `max_tokens` after the allowance, within the output limit of current models. */
export const MAX_TOKENS_CEILING = 64_000;

/** `max_tokens` for a request whose visible answer may use `answerTokens`. */
export function maxTokensFor(answerTokens: number, effort?: Effort): number {
  const headroom = effort ? THINKING_HEADROOM_TOKENS[effort] : DEFAULT_HEADROOM_TOKENS;
  return Math.min(answerTokens + headroom, Math.max(answerTokens, MAX_TOKENS_CEILING));
}

/** The `output_config` part that sets the effort, or nothing when the call has none. */
function effortConfig(effort: Effort | undefined): { effort: Effort } | Record<string, never> {
  return effort ? { effort } : {};
}

/** Number of times a `pause_turn` from server-side web search is continued. */
const MAX_PAUSE_CONTINUATIONS = 3;

export function createAnthropicAdapter(
  opts: { clientFactory?: AnthropicClientFactory } = {},
): ProviderAdapter {
  const factory = opts.clientFactory ?? defaultAnthropicClientFactory;

  async function call(
    ctx: CallContext,
    body: Anthropic.MessageCreateParamsNonStreaming,
  ): Promise<Anthropic.Message> {
    try {
      return await factory(ctx.key).createMessage(body, { signal: ctx.signal });
    } catch (err) {
      throw mapAnthropicError(err);
    }
  }

  function baseBody(ctx: CallContext, req: AdapterTextRequest) {
    return {
      model: ctx.model,
      max_tokens: maxTokensFor(req.maxOutputTokens, ctx.effort),
      messages: toAnthropicMessages(
        req.messages,
        MAX_CACHE_BREAKPOINTS - (req.system !== undefined && req.cacheableSystem ? 1 : 0),
      ),
      ...(ctx.effort ? { output_config: effortConfig(ctx.effort) } : {}),
      ...(req.system !== undefined ? { system: toSystem(req.system, req.cacheableSystem) } : {}),
    } satisfies Anthropic.MessageCreateParamsNonStreaming;
  }

  /**
   * A structured call with hosted web search. Web search results always carry citations, and the
   * API refuses citations together with a JSON output format, so this call asks for the JSON in
   * the system prompt instead and the client validates it (with its one repair attempt). Only
   * the text after the last search result is the answer; text before it is the model's running
   * commentary between searches.
   */
  async function objectWithSearch(
    ctx: CallContext,
    req: AdapterObjectRequest,
    schema: unknown,
  ): Promise<AdapterObjectResult> {
    const body = baseBody(ctx, req);
    const jsonNote = searchJsonNote(schema, req.webSearch?.maxSearches ?? 0);
    const system: string | Anthropic.TextBlockParam[] =
      req.system === undefined
        ? jsonNote
        : [
            ...(Array.isArray(body.system)
              ? body.system
              : [{ type: "text" as const, text: req.system }]),
            { type: "text" as const, text: jsonNote },
          ];
    const messages: Anthropic.MessageParam[] = [...body.messages];
    const tools: Anthropic.ToolUnion[] = [
      {
        type: "web_search_20260318",
        name: "web_search",
        max_uses: req.webSearch?.maxSearches ?? 1,
      },
    ];
    const usage: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    const content: Anthropic.ContentBlock[] = [];
    let stopReason: StopReason = "end";
    let searches = 0;
    for (let i = 0; ; i++) {
      const message = await call(ctx, { ...body, system, messages, tools });
      addUsage(usage, toUsage(message.usage));
      searches += message.usage.server_tool_use?.web_search_requests ?? 0;
      content.push(...message.content);
      stopReason = toStopReason(message.stop_reason);
      if (message.stop_reason !== "pause_turn") break;
      if (i >= MAX_PAUSE_CONTINUATIONS) {
        stopReason = "length";
        break;
      }
      messages.push({ role: "assistant", content: message.content });
    }
    const lastResult = content.findLastIndex((b) => b.type === "web_search_tool_result");
    const answer = joinText(content.slice(lastResult + 1));
    return {
      text: answer,
      stopReason,
      usage,
      searchesUsed: searches,
      searchResults: collectCitations(content),
      searchPages: collectSearchPages(content),
      searchQueries: collectSearchQueries(content),
    };
  }

  return {
    provider: "anthropic",
    implemented: true,
    maxEmbedBatch: 0,
    capabilities: {
      text: true,
      structured: true,
      webSearch: true,
      vision: true,
      embeddings: false,
      image: false,
    },

    async generateText(ctx, req) {
      return toTextResult(await call(ctx, baseBody(ctx, req)));
    },

    async generateObject(ctx, req: AdapterObjectRequest): Promise<AdapterObjectResult> {
      const format = zodOutputFormat(req.schema);
      if (req.webSearch) return objectWithSearch(ctx, req, format.schema);
      const message = await call(ctx, {
        ...baseBody(ctx, req),
        output_config: {
          ...effortConfig(ctx.effort),
          format: { type: "json_schema", schema: format.schema },
        },
      });
      return toTextResult(message);
    },

    async research(ctx, req: AdapterResearchRequest): Promise<ResearchResult> {
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: req.query }];
      const tools: Anthropic.ToolUnion[] = [
        { type: "web_search_20260318", name: "web_search", max_uses: req.maxSearches },
      ];
      const usage: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
      const content: Anthropic.ContentBlock[] = [];
      let stopReason: StopReason = "end";
      for (let i = 0; ; i++) {
        const message = await call(ctx, {
          model: ctx.model,
          max_tokens: maxTokensFor(req.maxOutputTokens, ctx.effort),
          ...(ctx.effort ? { output_config: effortConfig(ctx.effort) } : {}),
          messages,
          tools,
          ...(req.system !== undefined ? { system: req.system } : {}),
        });
        addUsage(usage, toUsage(message.usage));
        content.push(...message.content);
        stopReason = toStopReason(message.stop_reason);
        if (message.stop_reason !== "pause_turn") break;
        if (i >= MAX_PAUSE_CONTINUATIONS) {
          // Still paused after the last continuation: the answer is not finished.
          stopReason = "length";
          break;
        }
        // Server tool turn paused: send the partial assistant turn back so it can continue.
        messages.push({ role: "assistant", content: message.content });
      }
      return { text: joinText(content), citations: collectCitations(content), usage, stopReason };
    },

    async embed() {
      throw new NotImplementedError("Anthropic does not offer embeddings.");
    },

    async generateImage() {
      throw new NotImplementedError("Anthropic does not offer image generation.");
    },

    async listModels(key, signal) {
      try {
        const out: ModelListing[] = [];
        for await (const m of factory(key).listModels({ signal })) {
          out.push({ id: m.id, name: m.display_name });
        }
        return out;
      } catch (err) {
        throw mapAnthropicError(err);
      }
    },

    async testKey(key, signal): Promise<KeyTestResult> {
      try {
        for await (const _m of factory(key).listModels({ signal })) break;
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: mapAnthropicError(err).message };
      }
    },
  };
}

function toSystem(system: string, cacheable: boolean): string | Anthropic.TextBlockParam[] {
  if (!cacheable) return system;
  return [{ type: "text", text: system, cache_control: { type: "ephemeral" } }];
}

/**
 * A request may carry at most 4 cache breakpoints in total (Prompt caching docs, "Explicit cache
 * breakpoints": a fifth makes the API answer 400). The cacheable system prompt uses one.
 */
export const MAX_CACHE_BREAKPOINTS = 4;

/**
 * Converts messages. Text parts flagged `cacheBreakpoint` get `cache_control`; only the last
 * `allowedBreakpoints` flagged parts keep it, so a caller that marks too many never makes the
 * request exceed the limit. Earlier ones are dropped because a later breakpoint covers the
 * earlier prefix anyway.
 */
function toAnthropicMessages(
  messages: LlmMessage[],
  allowedBreakpoints: number,
): Anthropic.MessageParam[] {
  let flagged = 0;
  for (const m of messages) {
    if (typeof m.content === "string") continue;
    for (const p of m.content) if (p.type === "text" && p.cacheBreakpoint) flagged++;
  }
  let toDrop = Math.max(0, flagged - Math.max(0, allowedBreakpoints));
  return messages.map((m) => ({
    role: m.role,
    content:
      typeof m.content === "string"
        ? m.content
        : m.content.map((p): Anthropic.ContentBlockParam => {
            if (p.type === "image") {
              return {
                type: "image",
                source: {
                  type: "base64",
                  media_type: p.mediaType,
                  data: Buffer.from(p.data).toString("base64"),
                },
              };
            }
            if (!p.cacheBreakpoint) return { type: "text", text: p.text };
            if (toDrop > 0) {
              toDrop--;
              return { type: "text", text: p.text };
            }
            return { type: "text", text: p.text, cache_control: { type: "ephemeral" } };
          }),
  }));
}

function joinText(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

function toTextResult(message: Anthropic.Message): AdapterTextResult {
  return {
    text: joinText(message.content),
    stopReason: toStopReason(message.stop_reason),
    usage: toUsage(message.usage),
  };
}

export function toStopReason(reason: Anthropic.StopReason | null): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "length";
    case "refusal":
      return "refusal";
    default:
      return "other";
  }
}

/** Anthropic reports uncached, cache-write and cache-read input separately; sum them. */
function toUsage(u: Anthropic.Usage): Usage {
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: u.input_tokens + cacheRead + cacheWrite,
    // `output_tokens` already includes the thinking tokens; the details field only splits them out.
    outputTokens: u.output_tokens,
    cachedInputTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    ...(u.output_tokens_details ? { thinkingTokens: u.output_tokens_details.thinking_tokens } : {}),
  };
}

function addUsage(total: Usage, u: Usage): void {
  total.inputTokens = (total.inputTokens ?? 0) + (u.inputTokens ?? 0);
  total.outputTokens = (total.outputTokens ?? 0) + (u.outputTokens ?? 0);
  total.cachedInputTokens = (total.cachedInputTokens ?? 0) + (u.cachedInputTokens ?? 0);
  total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  if (u.thinkingTokens != null)
    total.thinkingTokens = (total.thinkingTokens ?? 0) + u.thinkingTokens;
}

/** Every page the web search returned to the model. */
function collectSearchPages(content: Anthropic.ContentBlock[]): Citation[] {
  const seen = new Map<string, Citation>();
  for (const block of content) {
    if (block.type !== "web_search_tool_result" || !Array.isArray(block.content)) continue;
    for (const r of block.content) {
      if (!seen.has(r.url)) seen.set(r.url, { url: r.url, title: r.title });
    }
  }
  return [...seen.values()];
}

/** The queries of the model's web searches. */
function collectSearchQueries(content: Anthropic.ContentBlock[]): string[] {
  const out: string[] = [];
  for (const block of content) {
    if (block.type !== "server_tool_use" || block.name !== "web_search") continue;
    const query = (block.input as { query?: unknown } | null)?.query;
    if (typeof query === "string" && query.trim() !== "") out.push(query.trim().slice(0, 300));
  }
  return out;
}

/** Cited sources first; if the answer cites nothing, the search results that were read. */
function collectCitations(content: Anthropic.ContentBlock[]): Citation[] {
  const seen = new Map<string, Citation>();
  for (const block of content) {
    if (block.type !== "text" || !block.citations) continue;
    for (const c of block.citations) {
      if (c.type === "web_search_result_location" && !seen.has(c.url)) {
        const snippet = c.cited_text?.trim();
        seen.set(c.url, {
          url: c.url,
          title: c.title ?? c.url,
          ...(snippet ? { snippet: snippet.slice(0, 600) } : {}),
        });
      }
    }
  }
  if (seen.size === 0) {
    for (const block of content) {
      if (block.type !== "web_search_tool_result" || !Array.isArray(block.content)) continue;
      for (const r of block.content) {
        if (!seen.has(r.url)) seen.set(r.url, { url: r.url, title: r.title });
      }
    }
  }
  return [...seen.values()];
}

export function mapAnthropicError(err: unknown): LlmError {
  const provider = "anthropic" as const;
  if (err instanceof LlmError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new LlmAbortedError();
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new ProviderUnavailableError(provider, "timeout");
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new ProviderUnavailableError(provider, "connection");
  }
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError
  ) {
    return new ProviderAuthError(provider);
  }
  if (err instanceof Anthropic.RateLimitError || err instanceof Anthropic.PaymentRequiredError) {
    return new ProviderRateLimitError(provider);
  }
  if (err instanceof Anthropic.InternalServerError) {
    return new ProviderUnavailableError(provider, "server");
  }
  if (err instanceof Anthropic.APIError) return new ProviderRequestError(provider, err.status);
  if (err instanceof Error && err.name === "AbortError") return new LlmAbortedError();
  return new ProviderRequestError(provider, undefined);
}
