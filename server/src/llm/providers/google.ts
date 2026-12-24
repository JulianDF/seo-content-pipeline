import {
  ApiError,
  type GenerateContentParameters,
  type GenerateContentResponse,
  GoogleGenAI,
  type Model,
} from "@google/genai";
import { REQUEST_TIMEOUT_MS } from "../defaults.js";
import {
  LlmAbortedError,
  LlmError,
  ModelRefusalError,
  NotImplementedError,
  ProviderAuthError,
  ProviderRateLimitError,
  ProviderRequestError,
  ProviderUnavailableError,
} from "../errors.js";
import type { KeyTestResult, ModelListing, ProviderAdapter, Usage } from "../types.js";
import {
  estimateUsage,
  type Failure,
  httpFailure,
  IMAGE_OUTPUT_TOKENS,
  neverSent,
  sendRequest,
  withUsage,
} from "./resend.js";

/** The slice of the Google SDK the adapter uses. Injectable for tests. */
export type GoogleClientLike = {
  generateContent(
    body: GenerateContentParameters,
    opts: { signal?: AbortSignal },
  ): Promise<GenerateContentResponse>;
  listModels(opts: { signal?: AbortSignal }): AsyncIterable<Model>;
};
export type GoogleClientFactory = (apiKey: string) => GoogleClientLike;

export const defaultGoogleClientFactory: GoogleClientFactory = (apiKey) => {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: REQUEST_TIMEOUT_MS } });
  return {
    generateContent: (body, opts) =>
      ai.models.generateContent({
        ...body,
        config: { ...body.config, ...(opts.signal ? { abortSignal: opts.signal } : {}) },
      }),
    async *listModels(opts) {
      const pager = await ai.models.list({
        config: { pageSize: 100, ...(opts.signal ? { abortSignal: opts.signal } : {}) },
      });
      for await (const m of pager) yield m;
    },
  };
};

const ASPECT_RATIOS = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
] as const;

class InvalidSizeError extends LlmError {
  constructor() {
    super("invalid_size", 'The image size must look like "1024x1024" or "16:9".');
  }
}

/** Maps "WxH" (pixels) or "A:B" to the closest aspect ratio Gemini image models accept. */
export function toAspectRatio(size: string): string {
  const m = /^(\d{1,5})\s*[x:]\s*(\d{1,5})$/i.exec(size.trim());
  const w = Number(m?.[1]);
  const h = Number(m?.[2]);
  if (!m || w < 1 || h < 1) throw new InvalidSizeError();
  const target = w / h;
  let best = "1:1";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const r of ASPECT_RATIOS) {
    const [a, b] = r.split(":").map(Number) as [number, number];
    const diff = Math.abs(Math.log(a / b / target));
    if (diff < bestDiff) {
      best = r;
      bestDiff = diff;
    }
  }
  return best;
}

const BLOCKED_FINISH = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "IMAGE_PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
]);

export function createGoogleAdapter(
  opts: { clientFactory?: GoogleClientFactory } = {},
): ProviderAdapter {
  const factory = opts.clientFactory ?? defaultGoogleClientFactory;
  const unsupported = async (): Promise<never> => {
    throw new NotImplementedError("Google is only used for image generation in this version.");
  };

  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw mapGoogleError(err);
    }
  }

  return {
    provider: "google",
    implemented: true,
    maxEmbedBatch: 0,
    capabilities: {
      text: false,
      structured: false,
      webSearch: false,
      vision: false,
      embeddings: false,
      image: true,
    },
    generateText: unsupported,
    generateObject: unsupported,
    research: unsupported,
    embed: unsupported,

    async generateImage(ctx, req) {
      const aspect = req.size !== undefined ? toAspectRatio(req.size) : undefined;
      const res = await sendRequest(ctx, {
        send: () =>
          factory(ctx.key).generateContent(
            {
              model: ctx.model,
              contents: req.prompt,
              config: {
                responseModalities: ["IMAGE"],
                ...(aspect ? { imageConfig: { aspectRatio: aspect } } : {}),
              },
            },
            { signal: ctx.signal },
          ),
        classify: classifyGoogleError,
        estimate: () => estimateUsage(req.prompt, IMAGE_OUTPUT_TOKENS),
        maxResends: 0,
      });
      const candidate = res.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        const data = part.inlineData?.data;
        if (data && !part.thought) {
          return {
            bytes: new Uint8Array(Buffer.from(data, "base64")),
            mediaType: part.inlineData?.mimeType ?? "image/png",
            usage: toUsage(res),
          };
        }
      }
      if (res.promptFeedback?.blockReason || BLOCKED_FINISH.has(String(candidate?.finishReason))) {
        throw withUsage(new ModelRefusalError(), toUsage(res));
      }
      throw withUsage(new ProviderRequestError("google", undefined), toUsage(res));
    },

    async listModels(key, signal) {
      return guarded(async () => {
        const out: ModelListing[] = [];
        for await (const m of factory(key).listModels({ signal })) {
          const id = (m.name ?? "").replace(/^models\//, "");
          const actions = m.supportedActions ?? [];
          if (!id || !/image|banana/i.test(id)) continue;
          if (actions.length > 0 && !actions.includes("generateContent")) continue;
          out.push({ id, name: m.displayName || id });
        }
        return out.sort((a, b) => a.id.localeCompare(b.id));
      });
    },

    async testKey(key, signal): Promise<KeyTestResult> {
      try {
        for await (const _m of factory(key).listModels({ signal })) break;
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: mapGoogleError(err).message };
      }
    },
  };
}

/** Google counts thinking apart from the answer and bills both as output. */
function toUsage(res: GenerateContentResponse): Usage {
  const u = res.usageMetadata;
  const thinking = u?.thoughtsTokenCount;
  const output = u?.candidatesTokenCount;
  return {
    inputTokens: u?.promptTokenCount ?? null,
    outputTokens:
      output === undefined && thinking === undefined ? null : (output ?? 0) + (thinking ?? 0),
    cachedInputTokens: null,
    ...(thinking !== undefined ? { thinkingTokens: thinking } : {}),
  };
}

export function mapGoogleError(err: unknown): LlmError {
  const provider = "google" as const;
  if (err instanceof LlmError) return err;
  if (err instanceof Error && err.name === "AbortError") {
    // The SDK reports its own timeout as an abort too; a caller abort is the common case.
    return /timeout|timed out/i.test(err.message)
      ? new ProviderUnavailableError(provider, "timeout")
      : new LlmAbortedError();
  }
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) return new ProviderAuthError(provider);
    if (err.status === 429) return new ProviderRateLimitError(provider);
    if (err.status >= 500) return new ProviderUnavailableError(provider, "server");
    // Google reports a bad key as 400 API_KEY_INVALID.
    if (err.status === 400 && /api key/i.test(err.message)) return new ProviderAuthError(provider);
    return new ProviderRequestError(provider, err.status);
  }
  if (err instanceof TypeError) return new ProviderUnavailableError(provider, "connection");
  return new ProviderRequestError(provider, undefined);
}

function classifyGoogleError(err: unknown): Failure {
  const error = mapGoogleError(err);
  if (err instanceof LlmError) return { error, maybeBilled: false, resend: false };
  if (err instanceof ApiError) return httpFailure(error, err.status, undefined);
  return { error, maybeBilled: !neverSent(err), resend: false };
}
