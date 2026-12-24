import type { Effort } from "@scp/shared";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { CreateEmbeddingResponse, EmbeddingCreateParams } from "openai/resources/embeddings";
import type { ImageGenerateParamsNonStreaming, ImagesResponse } from "openai/resources/images";
import type { Model } from "openai/resources/models";
import type {
  EasyInputMessage,
  Response,
  ResponseCreateParamsNonStreaming,
  ResponseInputContent,
} from "openai/resources/responses/responses";
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_RESENDS,
  maxTokensFor,
  REQUEST_TIMEOUT_MS,
} from "../defaults.js";
import {
  LlmAbortedError,
  LlmError,
  ProviderAuthError,
  ProviderRateLimitError,
  ProviderRequestError,
  ProviderUnavailableError,
} from "../errors.js";
import type {
  AdapterObjectResult,
  AdapterTextRequest,
  AdapterTextResult,
  CallContext,
  Citation,
  KeyTestResult,
  LlmMessage,
  ModelListing,
  ProviderAdapter,
  StopReason,
  Usage,
} from "../types.js";
import {
  estimateUsage,
  type Failure,
  httpFailure,
  IMAGE_OUTPUT_TOKENS,
  neverSent,
  sendRequest,
  withDeadline,
  withUsage,
} from "./resend.js";
import { searchJsonNote } from "./search-json.js";

/** The slice of the OpenAI SDK client the adapter uses. Injectable for tests. */
export type OpenAIClientLike = {
  createResponse(
    body: ResponseCreateParamsNonStreaming,
    opts: { signal?: AbortSignal },
  ): Promise<Response>;
  createEmbeddings(
    body: EmbeddingCreateParams,
    opts: { signal?: AbortSignal },
  ): Promise<CreateEmbeddingResponse>;
  generateImage(
    body: ImageGenerateParamsNonStreaming,
    opts: { signal?: AbortSignal },
  ): Promise<ImagesResponse>;
  listModels(opts: { signal?: AbortSignal }): AsyncIterable<Model>;
};
export type OpenAIClientFactory = (apiKey: string) => OpenAIClientLike;

export const defaultOpenAIClientFactory: OpenAIClientFactory = (apiKey) => {
  // `sendRequest` sends again, so that every sending that may be billed is recorded.
  const client = new OpenAI({ apiKey, timeout: REQUEST_TIMEOUT_MS, maxRetries: 0 });
  return {
    // Streamed, because an answer can take longer than a connection may stay silent.
    createResponse: ({ stream: _, ...body }, opts) =>
      withDeadline(
        opts.signal,
        () => new OpenAI.APIConnectionTimeoutError(),
        async (signal) => {
          const res = await client.responses.stream(body, { signal }).finalResponse();
          // The SDK returns the unfinished response when the stream is cut off.
          if (res.status === "in_progress" || res.status === "queued") {
            throw new OpenAI.APIConnectionError({ message: "The stream was cut off." });
          }
          return res;
        },
      ),
    createEmbeddings: (body, opts) => client.embeddings.create(body, { signal: opts.signal }),
    generateImage: (body, opts) => client.images.generate(body, { signal: opts.signal }),
    listModels: (opts) => client.models.list({ signal: opts.signal, maxRetries: MAX_RESENDS }),
  };
};

/** The embeddings endpoint accepts at most 2048 inputs per request; stay well below. */
const EMBED_BATCH = 256;

export function createOpenAIAdapter(
  opts: { clientFactory?: OpenAIClientFactory; resendDelayMs?: number } = {},
): ProviderAdapter {
  const factory = opts.clientFactory ?? defaultOpenAIClientFactory;

  /** What each model answered about the effort setting: it takes none, or not this value. */
  const effortRefused = new Map<string, "parameter" | "value">();

  function send<T>(
    ctx: CallContext,
    call: (client: OpenAIClientLike) => Promise<T>,
    estimate: () => Usage,
  ): Promise<T> {
    return sendRequest(ctx, {
      send: () => call(factory(ctx.key)),
      classify: classifyOpenAIError,
      estimate,
      ...(opts.resendDelayMs !== undefined ? { baseDelayMs: opts.resendDelayMs } : {}),
    });
  }

  /**
   * Sends a text request with the role's effort. Models that do not think refuse the setting, and
   * some know only other values. A refusal is not billed; the request is then sent without it.
   */
  async function respond(
    ctx: CallContext,
    answerTokens: number,
    body: Omit<ResponseCreateParamsNonStreaming, "max_output_tokens" | "reasoning">,
    searches = 0,
  ): Promise<Response> {
    const known = `${ctx.model}:${ctx.effort}`;
    const once = (refused: "parameter" | "value" | undefined) => {
      const effort = refused ? undefined : ctx.effort;
      const full: ResponseCreateParamsNonStreaming = {
        ...body,
        max_output_tokens: outputLimit(answerTokens, ctx.effort, refused === "parameter"),
        ...(effort ? { reasoning: { effort } } : {}),
      };
      return send(
        ctx,
        async (client) => {
          try {
            return await client.createResponse(full, { signal: ctx.signal });
          } catch (err) {
            const refusal = effort ? effortRefusal(err) : undefined;
            throw refusal ? new EffortRefusedError(refusal) : err;
          }
        },
        () => estimateUsage(full, full.max_output_tokens ?? answerTokens, searches),
      );
    };
    try {
      return await once(effortRefused.get(known));
    } catch (err) {
      if (!(err instanceof EffortRefusedError)) throw err;
      effortRefused.set(known, err.what);
      return once(err.what);
    }
  }

  function baseBody(ctx: CallContext, req: AdapterTextRequest) {
    return {
      model: ctx.model,
      input: toOpenAIInput(req.messages),
      // Do not keep prompts and drafts on the provider side.
      store: false,
      ...(req.system !== undefined ? { instructions: req.system } : {}),
    } satisfies ResponseCreateParamsNonStreaming;
  }

  return {
    provider: "openai",
    implemented: true,
    maxEmbedBatch: EMBED_BATCH,
    capabilities: {
      text: true,
      structured: true,
      webSearch: true,
      vision: true,
      embeddings: true,
      image: true,
    },

    // OpenAI caches long prompt prefixes automatically; `cacheableSystem` needs no flag here.
    async generateText(ctx, req) {
      return toTextResult(await respond(ctx, req.maxOutputTokens, baseBody(ctx, req)));
    },

    async generateObject(ctx, req): Promise<AdapterObjectResult> {
      const format = zodTextFormat(req.schema, req.schemaName);
      if (req.webSearch) {
        // Asked for in the instructions rather than with a JSON format: the combination of the
        // web search tool and a strict JSON format is not documented, so it is not relied on.
        const jsonNote = searchJsonNote(format.schema, req.webSearch.maxSearches);
        const body = {
          ...baseBody(ctx, req),
          instructions: req.system !== undefined ? `${req.system}\n\n${jsonNote}` : jsonNote,
          tools: [{ type: "web_search" as const }],
          max_tool_calls: req.webSearch.maxSearches,
        };
        const res = await respond(ctx, req.maxOutputTokens, body, req.webSearch.maxSearches);
        return {
          ...toTextResult(res),
          searchesUsed: searchCount(res),
          searchResults: collectCitations(res),
          searchQueries: collectSearchQueries(res),
        };
      }
      const res = await respond(ctx, req.maxOutputTokens, {
        ...baseBody(ctx, req),
        text: {
          format: {
            type: "json_schema",
            name: format.name,
            schema: format.schema,
            strict: true,
          },
        },
      });
      return toTextResult(res);
    },

    async research(ctx, req) {
      const body = {
        model: ctx.model,
        input: req.query,
        tools: [{ type: "web_search" as const }],
        max_tool_calls: req.maxSearches,
        store: false,
        ...(req.system !== undefined ? { instructions: req.system } : {}),
      };
      const res = await respond(ctx, req.maxOutputTokens, body, req.maxSearches);
      const result = toTextResult(res);
      return {
        text: result.text,
        citations: collectCitations(res),
        usage: result.usage,
        stopReason: result.stopReason,
      };
    },

    async embed(ctx, texts) {
      const res = await send(
        ctx,
        (client) =>
          client.createEmbeddings(
            { model: ctx.model, input: texts, encoding_format: "float" },
            { signal: ctx.signal },
          ),
        () => estimateUsage(texts, 0),
      );
      const usage = {
        inputTokens: res.usage.prompt_tokens,
        outputTokens: 0,
        cachedInputTokens: 0,
      };
      const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      if (vectors.length !== texts.length) {
        throw withUsage(new ProviderRequestError("openai", undefined), usage);
      }
      return { vectors, usage };
    },

    async generateImage(ctx, req) {
      const res = await send(
        ctx,
        (client) =>
          client.generateImage(
            {
              model: ctx.model,
              prompt: req.prompt,
              n: 1,
              ...(req.size !== undefined ? { size: req.size } : {}),
            },
            { signal: ctx.signal },
          ),
        () => estimateUsage(req.prompt, IMAGE_OUTPUT_TOKENS),
      );
      const usage = {
        inputTokens: res.usage?.input_tokens ?? null,
        outputTokens: res.usage?.output_tokens ?? null,
        cachedInputTokens: null,
      };
      const b64 = res.data?.[0]?.b64_json;
      if (!b64) throw withUsage(new ProviderRequestError("openai", undefined), usage);
      const format = res.output_format ?? "png";
      return {
        bytes: new Uint8Array(Buffer.from(b64, "base64")),
        mediaType: format === "svg" ? "image/svg+xml" : `image/${format}`,
        usage,
      };
    },

    async listModels(key, signal) {
      const out: ModelListing[] = [];
      try {
        for await (const m of factory(key).listModels({ signal }))
          out.push({ id: m.id, name: m.id });
      } catch (err) {
        throw mapOpenAIError(err);
      }
      return out.sort((a, b) => a.id.localeCompare(b.id));
    },

    async testKey(key, signal): Promise<KeyTestResult> {
      try {
        for await (const _m of factory(key).listModels({ signal })) break;
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: mapOpenAIError(err).message };
      }
    },
  };
}

/**
 * `max_output_tokens` covers thinking and the visible answer, so thinking gets its allowance. A
 * role without an effort may still run on a thinking model, but its model may also have a small
 * output limit, so it gets the allowance only up to the usual limit for a text call.
 */
function outputLimit(answerTokens: number, effort: Effort | undefined, noThinking: boolean) {
  if (noThinking) return answerTokens;
  const limit = maxTokensFor(answerTokens, effort);
  return effort ? limit : Math.max(answerTokens, Math.min(limit, DEFAULT_MAX_OUTPUT_TOKENS));
}

/** The model refused the effort setting: it has none, or it does not know the value. */
class EffortRefusedError extends LlmError {
  constructor(readonly what: "parameter" | "value") {
    super("effort_refused", "The model does not support this effort.");
  }
}

function effortRefusal(err: unknown): "parameter" | "value" | undefined {
  if (!(err instanceof OpenAI.APIError) || err.status !== 400) return undefined;
  if (err.param?.startsWith("reasoning")) {
    return err.code === "unsupported_value" ? "value" : "parameter";
  }
  // Too much for a model with a small output limit: such a model does not think either.
  return err.param === "max_output_tokens" ? "parameter" : undefined;
}

function searchCount(res: Response): number {
  return res.output.filter((o) => o.type === "web_search_call").length;
}

function toOpenAIInput(messages: LlmMessage[]): EasyInputMessage[] {
  return messages.map((m): EasyInputMessage => {
    if (typeof m.content === "string") return { role: m.role, content: m.content };
    if (m.role === "assistant") {
      // Assistant turns carry text only.
      const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      return { role: "assistant", content: text };
    }
    return {
      role: "user",
      content: m.content.map(
        (p): ResponseInputContent =>
          p.type === "text"
            ? { type: "input_text", text: p.text }
            : {
                type: "input_image",
                detail: "auto",
                image_url: `data:${p.mediaType};base64,${Buffer.from(p.data).toString("base64")}`,
              },
      ),
    };
  });
}

function outputTexts(res: Response) {
  return res.output.flatMap((item) => (item.type === "message" ? item.content : []));
}

function toTextResult(res: Response): AdapterTextResult {
  const parts = outputTexts(res);
  const refused = parts.some((p) => p.type === "refusal");
  const text = parts.map((p) => (p.type === "output_text" ? p.text : "")).join("");
  if (res.status === "failed") {
    throw withUsage(new ProviderRequestError("openai", undefined), toUsage(res));
  }
  return { text, stopReason: toStopReason(res, refused), usage: toUsage(res) };
}

export function toStopReason(res: Response, refused: boolean): StopReason {
  if (refused) return "refusal";
  if (res.status === "completed") return "end";
  if (res.status === "incomplete") {
    const reason = res.incomplete_details?.reason;
    if (reason === "max_output_tokens") return "length";
    if (reason === "content_filter") return "content_filter";
  }
  return "other";
}

/** OpenAI's input_tokens already include cached tokens. */
function toUsage(res: Response): Usage {
  const u = res.usage;
  if (!u) return { inputTokens: null, outputTokens: null, cachedInputTokens: null };
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cachedInputTokens: u.input_tokens_details?.cached_tokens ?? 0,
    ...(searchCount(res) > 0 ? { searches: searchCount(res) } : {}),
  };
}

/** The queries of the response's web search calls, when the API reports them. */
function collectSearchQueries(res: Response): string[] {
  const out: string[] = [];
  for (const o of res.output) {
    if (o.type !== "web_search_call") continue;
    const action = (o as { action?: { query?: unknown } }).action;
    if (typeof action?.query === "string" && action.query.trim() !== "") {
      out.push(action.query.trim().slice(0, 300));
    }
  }
  return out;
}

function collectCitations(res: Response): Citation[] {
  const seen = new Map<string, Citation>();
  for (const p of outputTexts(res)) {
    if (p.type !== "output_text") continue;
    for (const a of p.annotations) {
      if (a.type === "url_citation" && !seen.has(a.url)) {
        seen.set(a.url, { url: a.url, title: a.title || a.url });
      }
    }
  }
  return [...seen.values()];
}

export function mapOpenAIError(err: unknown): LlmError {
  const provider = "openai" as const;
  if (err instanceof LlmError) return err;
  if (err instanceof OpenAI.APIUserAbortError) return new LlmAbortedError();
  if (err instanceof OpenAI.APIConnectionTimeoutError) {
    return new ProviderUnavailableError(provider, "timeout");
  }
  if (err instanceof OpenAI.APIConnectionError) {
    return new ProviderUnavailableError(provider, "connection");
  }
  if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) {
    return new ProviderAuthError(provider);
  }
  if (err instanceof OpenAI.RateLimitError) return new ProviderRateLimitError(provider);
  if (err instanceof OpenAI.InternalServerError) {
    return new ProviderUnavailableError(provider, "server");
  }
  if (err instanceof OpenAI.APIError) {
    // An error event inside a stream has no HTTP status.
    return err.status === undefined
      ? new ProviderUnavailableError(provider, "server")
      : new ProviderRequestError(provider, err.status);
  }
  if (err instanceof Error && err.name === "AbortError") return new LlmAbortedError();
  // The stream ended before the answer was complete.
  if (err instanceof OpenAI.OpenAIError) {
    return new ProviderUnavailableError(provider, "connection");
  }
  return new ProviderRequestError(provider, undefined);
}

function classifyOpenAIError(err: unknown): Failure {
  const error = mapOpenAIError(err);
  if (err instanceof LlmError) return { error, maybeBilled: false, resend: false };
  if (err instanceof OpenAI.APIError && err.status !== undefined) {
    return httpFailure(error, err.status, err.headers);
  }
  // A timeout is not resent: the provider is probably still working on (and billing) the first.
  const resend =
    error instanceof ProviderUnavailableError && !(err instanceof OpenAI.APIConnectionTimeoutError);
  return { error, maybeBilled: !neverSent(err), resend };
}
