import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { Effort } from "@scp/shared";
import { MAX_RESENDS, maxTokensFor, REQUEST_TIMEOUT_MS } from "../defaults.js";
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
import {
  estimateUsage,
  type Failure,
  httpFailure,
  neverSent,
  sendRequest,
  withDeadline,
} from "./resend.js";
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
    // `sendRequest` sends again, so that every sending that may be billed is recorded.
    maxRetries: 0,
  });
  return {
    // Streamed, because an answer can take longer than a connection may stay silent.
    createMessage: (body, opts) =>
      withDeadline(
        opts.signal,
        () => new Anthropic.APIConnectionTimeoutError(),
        (signal) => client.messages.stream(body, { signal }).finalMessage(),
      ),
    listModels: (opts) =>
      client.models.list({ limit: 100 }, { signal: opts.signal, maxRetries: MAX_RESENDS }),
  };
};

/** The `output_config` part that sets the effort, or nothing when the call has none. */
function effortConfig(effort: Effort | undefined): { effort: Effort } | Record<string, never> {
  return effort ? { effort } : {};
}

/** Number of times a `pause_turn` from server-side web search is continued. */
const MAX_PAUSE_CONTINUATIONS = 3;

export function createAnthropicAdapter(
  opts: { clientFactory?: AnthropicClientFactory; resendDelayMs?: number } = {},
): ProviderAdapter {
  const factory = opts.clientFactory ?? defaultAnthropicClientFactory;

  function call(
    ctx: CallContext,
    body: Anthropic.MessageCreateParamsNonStreaming,
    searches = 0,
  ): Promise<Anthropic.Message> {
    return sendRequest(ctx, {
      send: () => factory(ctx.key).createMessage(body, { signal: ctx.signal }),
      classify: classifyAnthropicError,
      estimate: () => estimateUsage(body, body.max_tokens, searches),
      ...(opts.resendDelayMs !== undefined ? { baseDelayMs: opts.resendDelayMs } : {}),
    });
  }

  /**
   * A call with hosted web search. The API may pause a long turn; the partial assistant turn is
   * then sent back so that it continues, in the same container when it names one.
   *
   * `max_uses` counts per request, so a continued turn could search that often again. Lowering it
   * is not possible: a change to `tools` within a turn makes its thinking blocks invalid and the
   * API refuses the request. Once the searches are used up, `tool_choice` stops further ones.
   */
  async function searchTurn(
    ctx: CallContext,
    base: Anthropic.MessageCreateParamsNonStreaming,
    maxSearches: number,
  ): Promise<{ content: Anthropic.ContentBlock[]; stopReason: StopReason; usage: Usage }> {
    const messages: Anthropic.MessageParam[] = [...base.messages];
    const tools: Anthropic.ToolUnion[] = [
      { type: "web_search_20260318", name: "web_search", max_uses: maxSearches },
    ];
    const usage: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, searches: 0 };
    const content: Anthropic.ContentBlock[] = [];
    let container: string | undefined;
    for (let i = 0; ; i++) {
      const searches = usage.searches ?? 0;
      let message: Anthropic.Message;
      try {
        message = await call(
          ctx,
          {
            ...base,
            messages,
            tools,
            ...(container ? { container } : {}),
            ...(searches >= maxSearches ? { tool_choice: { type: "none" as const } } : {}),
          },
          Math.max(0, maxSearches - searches),
        );
      } catch (err) {
        // The earlier requests of this turn are paid for.
        if (i > 0 && err instanceof LlmError) {
          if (err.usage) addUsage(usage, err.usage);
          err.usage = usage;
        }
        throw err;
      }
      addUsage(usage, toUsage(message.usage));
      content.push(...message.content);
      if (message.stop_reason !== "pause_turn") {
        return { content, stopReason: toStopReason(message.stop_reason), usage };
      }
      // Still paused after the last continuation: the answer is not finished.
      if (i >= MAX_PAUSE_CONTINUATIONS) return { content, stopReason: "length", usage };
      messages.push({ role: "assistant", content: message.content });
      container = message.container?.id ?? container;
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
    const { content, stopReason, usage } = await searchTurn(
      ctx,
      { ...body, system },
      req.webSearch?.maxSearches ?? 1,
    );
    const lastResult = content.findLastIndex((b) => b.type === "web_search_tool_result");
    const answer = joinText(content.slice(lastResult + 1));
    return {
      text: answer,
      stopReason,
      usage,
      searchesUsed: usage.searches ?? 0,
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
      const { content, stopReason, usage } = await searchTurn(
        ctx,
        {
          model: ctx.model,
          max_tokens: maxTokensFor(req.maxOutputTokens, ctx.effort),
          ...(ctx.effort ? { output_config: effortConfig(ctx.effort) } : {}),
          messages: [{ role: "user", content: req.query }],
          ...(req.system !== undefined ? { system: req.system } : {}),
        },
        req.maxSearches,
      );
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
    ...(u.server_tool_use ? { searches: u.server_tool_use.web_search_requests } : {}),
    ...(u.output_tokens_details ? { thinkingTokens: u.output_tokens_details.thinking_tokens } : {}),
  };
}

function addUsage(total: Usage, u: Usage): void {
  total.largestInputTokens = Math.max(total.largestInputTokens ?? 0, u.inputTokens ?? 0);
  total.searches = (total.searches ?? 0) + (u.searches ?? 0);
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
  if (err instanceof Anthropic.APIError) {
    // An error event inside a stream has no HTTP status.
    return err.status === undefined
      ? new ProviderUnavailableError(provider, "server")
      : new ProviderRequestError(provider, err.status);
  }
  if (err instanceof Error && err.name === "AbortError") return new LlmAbortedError();
  // The stream ended before the answer was complete.
  if (err instanceof Anthropic.AnthropicError) {
    return new ProviderUnavailableError(provider, "connection");
  }
  return new ProviderRequestError(provider, undefined);
}

function classifyAnthropicError(err: unknown): Failure {
  const error = mapAnthropicError(err);
  if (err instanceof LlmError) return { error, maybeBilled: false, resend: false };
  if (err instanceof Anthropic.APIError && err.status !== undefined) {
    return httpFailure(error, err.status, err.headers);
  }
  // A timeout is not resent: the provider is probably still working on (and billing) the first.
  const resend =
    error instanceof ProviderUnavailableError &&
    !(err instanceof Anthropic.APIConnectionTimeoutError);
  return { error, maybeBilled: !neverSent(err), resend };
}
