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
import { REQUEST_TIMEOUT_MS, SDK_MAX_RETRIES } from "../defaults.js";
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
  const client = new OpenAI({ apiKey, timeout: REQUEST_TIMEOUT_MS, maxRetries: SDK_MAX_RETRIES });
  return {
    createResponse: (body, opts) => client.responses.create(body, { signal: opts.signal }),
    createEmbeddings: (body, opts) => client.embeddings.create(body, { signal: opts.signal }),
    generateImage: (body, opts) => client.images.generate(body, { signal: opts.signal }),
    listModels: (opts) => client.models.list({ signal: opts.signal }),
  };
};

/** The embeddings endpoint accepts at most 2048 inputs per request; stay well below. */
const EMBED_BATCH = 256;

export function createOpenAIAdapter(
  opts: { clientFactory?: OpenAIClientFactory } = {},
): ProviderAdapter {
  const factory = opts.clientFactory ?? defaultOpenAIClientFactory;

  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw mapOpenAIError(err);
    }
  }

  function baseBody(ctx: CallContext, req: AdapterTextRequest): ResponseCreateParamsNonStreaming {
    return {
      model: ctx.model,
      input: toOpenAIInput(req.messages),
      max_output_tokens: req.maxOutputTokens,
      // Do not keep prompts and drafts on the provider side.
      store: false,
      ...(req.system !== undefined ? { instructions: req.system } : {}),
    };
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
      const res = await guarded(() =>
        factory(ctx.key).createResponse(baseBody(ctx, req), { signal: ctx.signal }),
      );
      return toTextResult(res);
    },

    async generateObject(ctx, req): Promise<AdapterObjectResult> {
      const format = zodTextFormat(req.schema, req.schemaName);
      if (req.webSearch) {
        // Asked for in the instructions rather than with a JSON format: the combination of the
        // web search tool and a strict JSON format is not documented, so it is not relied on.
        const jsonNote = searchJsonNote(format.schema, req.webSearch.maxSearches);
        const body: ResponseCreateParamsNonStreaming = {
          ...baseBody(ctx, req),
          instructions: req.system !== undefined ? `${req.system}\n\n${jsonNote}` : jsonNote,
          tools: [{ type: "web_search" }],
          max_tool_calls: req.webSearch.maxSearches,
        };
        const res = await guarded(() =>
          factory(ctx.key).createResponse(body, { signal: ctx.signal }),
        );
        return {
          ...toTextResult(res),
          searchesUsed: res.output.filter((o) => o.type === "web_search_call").length,
          searchResults: collectCitations(res),
          searchQueries: collectSearchQueries(res),
        };
      }
      const body: ResponseCreateParamsNonStreaming = {
        ...baseBody(ctx, req),
        text: {
          format: {
            type: "json_schema",
            name: format.name,
            schema: format.schema,
            strict: true,
          },
        },
      };
      const res = await guarded(() =>
        factory(ctx.key).createResponse(body, { signal: ctx.signal }),
      );
      return toTextResult(res);
    },

    async research(ctx, req) {
      const body: ResponseCreateParamsNonStreaming = {
        model: ctx.model,
        input: req.query,
        tools: [{ type: "web_search" }],
        max_tool_calls: req.maxSearches,
        max_output_tokens: req.maxOutputTokens,
        store: false,
        ...(req.system !== undefined ? { instructions: req.system } : {}),
      };
      const res = await guarded(() =>
        factory(ctx.key).createResponse(body, { signal: ctx.signal }),
      );
      const result = toTextResult(res);
      return {
        text: result.text,
        citations: collectCitations(res),
        usage: result.usage,
        stopReason: result.stopReason,
      };
    },

    async embed(ctx, texts) {
      const res = await guarded(() =>
        factory(ctx.key).createEmbeddings(
          { model: ctx.model, input: texts, encoding_format: "float" },
          { signal: ctx.signal },
        ),
      );
      const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      if (vectors.length !== texts.length) {
        throw new ProviderRequestError("openai", undefined);
      }
      return {
        vectors,
        usage: { inputTokens: res.usage.prompt_tokens, outputTokens: 0, cachedInputTokens: 0 },
      };
    },

    async generateImage(ctx, req) {
      const res = await guarded(() =>
        factory(ctx.key).generateImage(
          {
            model: ctx.model,
            prompt: req.prompt,
            n: 1,
            ...(req.size !== undefined ? { size: req.size } : {}),
          },
          { signal: ctx.signal },
        ),
      );
      const b64 = res.data?.[0]?.b64_json;
      if (!b64) throw new ProviderRequestError("openai", undefined);
      const format = res.output_format ?? "png";
      return {
        bytes: new Uint8Array(Buffer.from(b64, "base64")),
        mediaType: format === "svg" ? "image/svg+xml" : `image/${format}`,
        usage: {
          inputTokens: res.usage?.input_tokens ?? null,
          outputTokens: res.usage?.output_tokens ?? null,
          cachedInputTokens: null,
        },
      };
    },

    async listModels(key, signal) {
      return guarded(async () => {
        const out: ModelListing[] = [];
        for await (const m of factory(key).listModels({ signal }))
          out.push({ id: m.id, name: m.id });
        return out.sort((a, b) => a.id.localeCompare(b.id));
      });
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
  if (res.status === "failed") throw new ProviderRequestError("openai", undefined);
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
  if (err instanceof OpenAI.APIError) return new ProviderRequestError(provider, err.status);
  if (err instanceof Error && err.name === "AbortError") return new LlmAbortedError();
  return new ProviderRequestError(provider, undefined);
}
