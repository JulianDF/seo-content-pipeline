import { ApiError, type GenerateContentResponse, type Model } from "@google/genai";
import { describe, expect, it } from "vitest";
import {
  LlmAbortedError,
  ModelRefusalError,
  NotImplementedError,
  ProviderAuthError,
  ProviderRateLimitError,
  ProviderRequestError,
  ProviderUnavailableError,
} from "../src/llm/errors.js";
import {
  createGoogleAdapter,
  type GoogleClientLike,
  mapGoogleError,
  toAspectRatio,
} from "../src/llm/providers/google.js";

const KEY = "AIza-google-test-key-1234";
const ctx = { key: KEY, model: "image-model-under-test" };

function imageResponse(over: Partial<GenerateContentResponse> = {}): GenerateContentResponse {
  return {
    candidates: [
      {
        content: {
          parts: [
            { text: "here you go" },
            {
              inlineData: {
                data: Buffer.from([1, 2, 3]).toString("base64"),
                mimeType: "image/png",
              },
            },
          ],
        },
      },
    ],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 1290 },
    ...over,
  } as GenerateContentResponse;
}

function stub(reply: GenerateContentResponse | Error, models: Model[] = []) {
  const calls: { body: unknown; signal?: AbortSignal }[] = [];
  const keys: string[] = [];
  const client: GoogleClientLike = {
    async generateContent(body, opts) {
      calls.push({ body, ...(opts.signal ? { signal: opts.signal } : {}) });
      if (reply instanceof Error) throw reply;
      return reply;
    },
    listModels() {
      return (async function* () {
        if (reply instanceof Error) throw reply;
        yield* models;
      })();
    },
  };
  const adapter = createGoogleAdapter({
    clientFactory: (k) => {
      keys.push(k);
      return client;
    },
  });
  return { adapter, calls, keys };
}

describe("google adapter", () => {
  it("declares image capability only and is implemented", () => {
    const a = createGoogleAdapter();
    expect(a.implemented).toBe(true);
    expect(a.capabilities).toEqual({
      text: false,
      structured: false,
      webSearch: false,
      vision: false,
      embeddings: false,
      image: true,
    });
  });

  it("builds a generateContent image request and decodes the inline image", async () => {
    const { adapter, calls, keys } = stub(imageResponse());
    const abort = new AbortController();
    const res = await adapter.generateImage(
      { ...ctx, signal: abort.signal },
      { prompt: "a beach", size: "1792x1024" },
    );
    expect(keys).toEqual([KEY]);
    expect(calls[0]?.body).toEqual({
      model: "image-model-under-test",
      contents: "a beach",
      config: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "16:9" } },
    });
    expect(calls[0]?.signal).toBe(abort.signal);
    expect([...res.bytes]).toEqual([1, 2, 3]);
    expect(res.mediaType).toBe("image/png");
    expect(res.usage).toEqual({ inputTokens: 12, outputTokens: 1290, cachedInputTokens: null });
  });

  it("omits imageConfig without a size and rejects a malformed size", async () => {
    const { adapter, calls } = stub(imageResponse());
    await adapter.generateImage(ctx, { prompt: "p" });
    expect(calls[0]?.body).toEqual({
      model: "image-model-under-test",
      contents: "p",
      config: { responseModalities: ["IMAGE"] },
    });
    await expect(adapter.generateImage(ctx, { prompt: "p", size: "huge" })).rejects.toMatchObject({
      code: "invalid_size",
    });
  });

  it("maps aspect ratios", () => {
    expect(toAspectRatio("1024x1024")).toBe("1:1");
    expect(toAspectRatio("1536x1024")).toBe("3:2");
    expect(toAspectRatio("1024x1536")).toBe("2:3");
    expect(toAspectRatio("9:16")).toBe("9:16");
  });

  it("treats a blocked or empty reply as a refusal or a request error", async () => {
    const blocked = stub(
      imageResponse({ candidates: [{ finishReason: "IMAGE_SAFETY" }] } as never),
    );
    await expect(blocked.adapter.generateImage(ctx, { prompt: "p" })).rejects.toBeInstanceOf(
      ModelRefusalError,
    );
    const feedback = stub(
      imageResponse({ candidates: [], promptFeedback: { blockReason: "SAFETY" } } as never),
    );
    await expect(feedback.adapter.generateImage(ctx, { prompt: "p" })).rejects.toBeInstanceOf(
      ModelRefusalError,
    );
    const empty = stub(
      imageResponse({ candidates: [{ content: { parts: [{ text: "no" }] } }] } as never),
    );
    await expect(empty.adapter.generateImage(ctx, { prompt: "p" })).rejects.toBeInstanceOf(
      ProviderRequestError,
    );
  });

  it("maps provider errors without leaking the key", async () => {
    const cases: [Error, unknown][] = [
      [new ApiError({ message: `bad ${KEY}`, status: 401 }), ProviderAuthError],
      [new ApiError({ message: "x", status: 403 }), ProviderAuthError],
      [new ApiError({ message: "API key not valid", status: 400 }), ProviderAuthError],
      [new ApiError({ message: "x", status: 429 }), ProviderRateLimitError],
      [new ApiError({ message: "x", status: 503 }), ProviderUnavailableError],
      [new ApiError({ message: "x", status: 404 }), ProviderRequestError],
      [Object.assign(new Error("aborted"), { name: "AbortError" }), LlmAbortedError],
      [new TypeError("fetch failed"), ProviderUnavailableError],
    ];
    for (const [err, cls] of cases) {
      const { adapter } = stub(err);
      const thrown = await adapter.generateImage(ctx, { prompt: "p" }).catch((e: unknown) => e);
      expect(thrown).toBeInstanceOf(cls);
      expect((thrown as Error).message).not.toContain(KEY);
    }
    expect(mapGoogleError("weird")).toBeInstanceOf(ProviderRequestError);
  });

  it("lists image-capable models only, sorted, without the models/ prefix", async () => {
    const { adapter } = stub(imageResponse(), [
      {
        name: "models/gemini-flash-latest",
        displayName: "Gemini Flash",
        supportedActions: ["generateContent"],
      },
      {
        name: "models/zeta-image",
        displayName: "Zeta Image",
        supportedActions: ["generateContent"],
      },
      { name: "models/alpha-banana", supportedActions: ["generateContent"] },
      { name: "models/imagen-x", supportedActions: ["predict"] },
    ]);
    expect(await adapter.listModels(KEY)).toEqual([
      { id: "alpha-banana", name: "alpha-banana" },
      { id: "zeta-image", name: "Zeta Image" },
    ]);
  });

  it("tests a key by listing models", async () => {
    expect(await stub(imageResponse(), []).adapter.testKey(KEY)).toEqual({ ok: true });
    const bad = await stub(new ApiError({ message: "x", status: 401 })).adapter.testKey(KEY);
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain(KEY);
  });

  it("refuses text operations", async () => {
    const a = createGoogleAdapter();
    await expect(a.embed(ctx, ["x"])).rejects.toBeInstanceOf(NotImplementedError);
  });
});
