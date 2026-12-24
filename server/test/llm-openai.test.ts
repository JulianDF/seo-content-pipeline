import OpenAI from "openai";
import type { CreateEmbeddingResponse } from "openai/resources/embeddings";
import type { ImagesResponse } from "openai/resources/images";
import type { Model } from "openai/resources/models";
import type { Response, ResponseOutputMessage } from "openai/resources/responses/responses";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { THINKING_HEADROOM_TOKENS } from "../src/llm/defaults.js";
import {
  LlmAbortedError,
  ProviderAuthError,
  ProviderRateLimitError,
  ProviderRequestError,
  ProviderUnavailableError,
} from "../src/llm/errors.js";
import {
  createOpenAIAdapter,
  mapOpenAIError,
  type OpenAIClientLike,
} from "../src/llm/providers/openai.js";

const KEY = "sk-openai-test-key-7777";
const ctx = { key: KEY, model: "model-under-test" };

function outputMessage(content: ResponseOutputMessage["content"]): ResponseOutputMessage {
  return { id: "msg_1", type: "message", role: "assistant", status: "completed", content };
}

function response(over: Partial<Response>): Response {
  return {
    id: "resp_1",
    object: "response",
    created_at: 0,
    status: "completed",
    error: null,
    incomplete_details: null,
    output: [],
    output_text: "",
    usage: {
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 40, cache_write_tokens: 0 },
      output_tokens: 25,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 125,
    },
    ...over,
  } as Response;
}

type Reply = Response | CreateEmbeddingResponse | ImagesResponse | Error;

function stub(replies: Reply[]) {
  const calls: { kind: string; body: unknown; signal?: AbortSignal }[] = [];
  const next = <T>(kind: string, body: unknown, signal?: AbortSignal): T => {
    calls.push({ kind, body, ...(signal ? { signal } : {}) });
    const r = replies.shift();
    if (!r) throw new Error("no reply");
    if (r instanceof Error) throw r;
    return r as T;
  };
  const client: OpenAIClientLike = {
    async createResponse(body, opts) {
      return next<Response>("response", body, opts.signal);
    },
    async createEmbeddings(body, opts) {
      return next<CreateEmbeddingResponse>("embed", body, opts.signal);
    },
    async generateImage(body, opts) {
      return next<ImagesResponse>("image", body, opts.signal);
    },
    listModels() {
      const r = replies.shift();
      return (async function* () {
        if (r instanceof Error) throw r;
        yield { id: "b-model", object: "model", created: 0, owned_by: "x" } as Model;
        yield { id: "a-model", object: "model", created: 0, owned_by: "x" } as Model;
      })();
    },
  };
  const keys: string[] = [];
  const adapter = createOpenAIAdapter({
    clientFactory: (k) => {
      keys.push(k);
      return client;
    },
    resendDelayMs: 0,
  });
  return { adapter, calls, keys };
}

const textReq = {
  system: "Be brief.",
  cacheableSystem: true,
  maxOutputTokens: 300,
  messages: [
    {
      role: "user" as const,
      content: [
        { type: "text" as const, text: "What is this?" },
        {
          type: "image" as const,
          data: new Uint8Array([1, 2, 3]),
          mediaType: "image/jpeg" as const,
        },
      ],
    },
  ],
};

describe("openai adapter", () => {
  it("builds a Responses API request and maps text, stop reason and usage", async () => {
    const { adapter, calls, keys } = stub([
      response({
        output: [outputMessage([{ type: "output_text", text: "A cat.", annotations: [] }])],
      }),
    ]);
    const res = await adapter.generateText(ctx, textReq);
    expect(keys).toEqual([KEY]);
    expect(calls[0]?.body).toEqual({
      model: "model-under-test",
      instructions: "Be brief.",
      max_output_tokens: 300 + THINKING_HEADROOM_TOKENS.medium,
      store: false,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: "What is this?" },
            { type: "input_image", detail: "auto", image_url: "data:image/jpeg;base64,AQID" },
          ],
        },
      ],
    });
    expect(res).toEqual({
      text: "A cat.",
      stopReason: "end",
      usage: { inputTokens: 100, outputTokens: 25, cachedInputTokens: 40 },
    });
  });

  it("maps incomplete and refusal outputs", async () => {
    const { adapter } = stub([
      response({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }),
      response({ status: "incomplete", incomplete_details: { reason: "content_filter" } }),
      response({ output: [outputMessage([{ type: "refusal", refusal: "no" }])] }),
    ]);
    expect((await adapter.generateText(ctx, textReq)).stopReason).toBe("length");
    expect((await adapter.generateText(ctx, textReq)).stopReason).toBe("content_filter");
    expect((await adapter.generateText(ctx, textReq)).stopReason).toBe("refusal");
  });

  it("uses strict json_schema text format for structured output", async () => {
    const { adapter, calls } = stub([
      response({
        output: [outputMessage([{ type: "output_text", text: '{"a":"x"}', annotations: [] }])],
      }),
    ]);
    const res = await adapter.generateObject(ctx, {
      ...textReq,
      schema: z.object({ a: z.string() }),
      schemaName: "thing",
    });
    expect(res.text).toBe('{"a":"x"}');
    const body = calls[0]?.body as { text: { format: Record<string, unknown> } };
    expect(body.text.format).toMatchObject({
      type: "json_schema",
      name: "thing",
      strict: true,
      schema: {
        type: "object",
        properties: { a: { type: "string" } },
        required: ["a"],
        additionalProperties: false,
      },
    });
  });

  it("structured output with search asks for JSON in the instructions and counts searches", async () => {
    const { adapter, calls } = stub([
      response({
        output: [
          {
            id: "ws_1",
            type: "web_search_call",
            status: "completed",
          } as Response["output"][number],
          {
            id: "ws_2",
            type: "web_search_call",
            status: "completed",
          } as Response["output"][number],
          outputMessage([
            {
              type: "output_text",
              text: '{"a":"x"}',
              annotations: [
                {
                  type: "url_citation",
                  url: "https://x.test/1",
                  title: "X",
                  start_index: 0,
                  end_index: 1,
                },
              ],
            },
          ]),
        ],
      }),
    ]);
    const res = await adapter.generateObject(ctx, {
      ...textReq,
      schema: z.object({ a: z.string() }),
      schemaName: "thing",
      webSearch: { maxSearches: 2 },
    });
    expect(res.searchesUsed).toBe(2);
    expect(res.searchResults).toEqual([{ url: "https://x.test/1", title: "X" }]);
    const body = calls[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ tools: [{ type: "web_search" }], max_tool_calls: 2 });
    expect(body.text).toBeUndefined();
    expect(String(body.instructions)).toContain("Be brief.");
    expect(String(body.instructions)).toContain("your final answer as one JSON object");
    expect(String(body.instructions)).toContain("Use it first");
  });

  it("research uses the hosted web_search tool and reads url citations", async () => {
    const { adapter, calls } = stub([
      response({
        output: [
          outputMessage([
            {
              type: "output_text",
              text: "Result",
              annotations: [
                {
                  type: "url_citation",
                  url: "https://x.test/1",
                  title: "X",
                  start_index: 0,
                  end_index: 3,
                },
                {
                  type: "url_citation",
                  url: "https://x.test/1",
                  title: "X",
                  start_index: 3,
                  end_index: 5,
                },
                {
                  type: "url_citation",
                  url: "https://y.test",
                  title: "",
                  start_index: 0,
                  end_index: 1,
                },
              ],
            },
          ]),
        ],
      }),
    ]);
    const res = await adapter.research(ctx, { query: "q", maxSearches: 4, maxOutputTokens: 900 });
    expect(calls[0]?.body).toMatchObject({
      input: "q",
      tools: [{ type: "web_search" }],
      max_tool_calls: 4,
      max_output_tokens: 900 + THINKING_HEADROOM_TOKENS.medium,
      store: false,
    });
    expect(res.text).toBe("Result");
    expect(res.citations).toEqual([
      { url: "https://x.test/1", title: "X" },
      { url: "https://y.test", title: "https://y.test" },
    ]);
  });

  it("reports an incomplete research response as stopReason length", async () => {
    const { adapter } = stub([
      response({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [outputMessage([{ type: "output_text", text: "part", annotations: [] }])],
      }),
    ]);
    const res = await adapter.research(ctx, { query: "q", maxSearches: 1, maxOutputTokens: 5 });
    expect(res.stopReason).toBe("length");
  });

  it("embeds in index order", async () => {
    const { adapter, calls } = stub([
      {
        object: "list",
        model: "emb",
        data: [
          { object: "embedding", index: 1, embedding: [0.2] },
          { object: "embedding", index: 0, embedding: [0.1] },
        ],
        usage: { prompt_tokens: 7, total_tokens: 7 },
      },
    ]);
    const res = await adapter.embed(ctx, ["a", "b"]);
    expect(calls[0]?.body).toEqual({
      model: "model-under-test",
      input: ["a", "b"],
      encoding_format: "float",
    });
    expect(res).toEqual({
      vectors: [[0.1], [0.2]],
      usage: { inputTokens: 7, outputTokens: 0, cachedInputTokens: 0 },
    });
  });

  it("generates an image from base64 output", async () => {
    const { adapter, calls } = stub([
      {
        created: 0,
        output_format: "webp",
        data: [{ b64_json: Buffer.from([9, 8, 7]).toString("base64") }],
        usage: {
          input_tokens: 5,
          output_tokens: 50,
          total_tokens: 55,
          input_tokens_details: { image_tokens: 0, text_tokens: 5 },
        },
      } as ImagesResponse,
    ]);
    const res = await adapter.generateImage(ctx, { prompt: "a tree", size: "1024x1024" });
    expect(calls[0]?.body).toEqual({
      model: "model-under-test",
      prompt: "a tree",
      n: 1,
      size: "1024x1024",
    });
    expect(Array.from(res.bytes)).toEqual([9, 8, 7]);
    expect(res.mediaType).toBe("image/webp");
    expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 50, cachedInputTokens: null });
  });

  it("rejects an image response without data", async () => {
    const { adapter } = stub([{ created: 0, data: [] } as ImagesResponse]);
    await expect(adapter.generateImage(ctx, { prompt: "p" })).rejects.toBeInstanceOf(
      ProviderRequestError,
    );
  });

  it("lists models sorted and tests keys", async () => {
    const { adapter } = stub([]);
    expect(await adapter.listModels(KEY)).toEqual([
      { id: "a-model", name: "a-model" },
      { id: "b-model", name: "b-model" },
    ]);
    expect(await adapter.testKey(KEY)).toEqual({ ok: true });
    const bad = stub([
      new OpenAI.AuthenticationError(401, {}, `Incorrect API key provided: ${KEY}`, new Headers()),
    ]);
    const r = await bad.adapter.testKey(KEY);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toContain(KEY);
  });

  it("maps SDK errors to typed errors", async () => {
    const h = new Headers();
    expect(mapOpenAIError(new OpenAI.AuthenticationError(401, {}, KEY, h))).toBeInstanceOf(
      ProviderAuthError,
    );
    expect(mapOpenAIError(new OpenAI.RateLimitError(429, {}, "x", h))).toBeInstanceOf(
      ProviderRateLimitError,
    );
    expect(mapOpenAIError(new OpenAI.InternalServerError(503, {}, "x", h))).toBeInstanceOf(
      ProviderUnavailableError,
    );
    expect(mapOpenAIError(new OpenAI.APIConnectionTimeoutError())).toBeInstanceOf(
      ProviderUnavailableError,
    );
    expect(mapOpenAIError(new OpenAI.APIUserAbortError())).toBeInstanceOf(LlmAbortedError);
    const bad = mapOpenAIError(new OpenAI.BadRequestError(400, {}, KEY, h));
    expect(bad).toBeInstanceOf(ProviderRequestError);
    expect(bad.message).not.toContain(KEY);
    const limited = () => new OpenAI.RateLimitError(429, {}, "x", h);
    const { adapter } = stub([limited(), limited(), limited()]);
    await expect(adapter.embed(ctx, ["a"])).rejects.toBeInstanceOf(ProviderRateLimitError);
  });
});
