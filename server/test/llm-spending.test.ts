import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import type { GenerateContentResponse } from "@google/genai";
import OpenAI from "openai";
import type { Response } from "openai/resources/responses/responses";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { llmCalls } from "../src/db/schema.js";
import { costOf, createLlm, ESTIMATED_MARK } from "../src/llm/client.js";
import { DEFAULT_MODELS, THINKING_HEADROOM_TOKENS } from "../src/llm/defaults.js";
import { type LlmError, ProviderUnavailableError } from "../src/llm/errors.js";
import {
  createAnthropicAdapter,
  defaultAnthropicClientFactory,
} from "../src/llm/providers/anthropic.js";
import { createGoogleAdapter } from "../src/llm/providers/google.js";
import { createOpenAIAdapter, defaultOpenAIClientFactory } from "../src/llm/providers/openai.js";
import type { CallContext } from "../src/llm/types.js";
import { invalidateSpendCache, monthTokens } from "../src/llm/usage-limit.js";
import { setSetting } from "../src/settings/store.js";
import { createTestDb } from "./db.js";
import { fakeAdapters, insertSite, testConfig } from "./llm-helpers.js";

/** Spending is never recorded lower than what a provider may have billed. */

const headers = new Headers();
const ask = {
  cacheableSystem: false,
  maxOutputTokens: 1000,
  messages: [{ role: "user" as const, content: "hello there" }],
};

function claude(over: Partial<Anthropic.Message>, searches = 0): Anthropic.Message {
  return {
    content: [{ type: "text", text: "ok", citations: null }],
    stop_reason: "end_turn",
    container: null,
    usage: {
      input_tokens: 100,
      output_tokens: 10,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens_details: null,
      server_tool_use: searches ? { web_search_requests: searches, web_fetch_requests: 0 } : null,
    },
    ...over,
  } as Anthropic.Message;
}

function anthropic(replies: (Anthropic.Message | Error)[]) {
  const bodies: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const adapter = createAnthropicAdapter({
    resendDelayMs: 0,
    clientFactory: () => ({
      async createMessage(body) {
        // The adapter keeps adding to the same list, so take a copy.
        bodies.push(structuredClone(body));
        const r = replies.shift();
        if (!r || r instanceof Error) throw r ?? new Error("no reply");
        return r;
      },
      listModels: () => (async function* () {})(),
    }),
  });
  return { adapter, bodies };
}

function openai(replies: (Partial<Response> | Error)[]) {
  const bodies: Parameters<
    ReturnType<
      NonNullable<NonNullable<Parameters<typeof createOpenAIAdapter>[0]>["clientFactory"]>
    >["createResponse"]
  >[0][] = [];
  const adapter = createOpenAIAdapter({
    resendDelayMs: 0,
    clientFactory: () => ({
      async createResponse(body) {
        bodies.push(body);
        const r = replies.shift();
        if (!r || r instanceof Error) throw r ?? new Error("no reply");
        return { status: "completed", output: [], ...r } as unknown as Response;
      },
      createEmbeddings: () => Promise.reject(new Error("unused")),
      generateImage: async () => ({ created: 0, data: [], usage: usageOf(5, 700) }),
      listModels: () => (async function* () {})(),
    }),
  });
  return { adapter, bodies };
}

const usageOf = (input: number, output: number) => ({
  input_tokens: input,
  output_tokens: output,
  total_tokens: input + output,
  input_tokens_details: { image_tokens: 0, text_tokens: input },
});

async function failure(p: Promise<unknown>): Promise<LlmError> {
  try {
    await p;
  } catch (err) {
    return err as LlmError;
  }
  throw new Error("the call did not fail");
}

const lost: LlmError[] = [];
const ctx: CallContext = {
  key: "k",
  model: "m",
  effort: "low",
  onLostAttempt: async (e) => {
    lost.push(e);
  },
};
beforeEach(() => {
  lost.length = 0;
});

describe("failed calls that may have been billed", () => {
  it("a timeout carries an estimate and is not sent again", async () => {
    const { adapter, bodies } = anthropic([new Anthropic.APIConnectionTimeoutError()]);
    const err = await failure(adapter.generateText(ctx, ask));
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect(err.usageEstimated).toBe(true);
    expect(err.usage?.inputTokens).toBeGreaterThan(5);
    expect(err.usage?.outputTokens).toBe(1000 + THINKING_HEADROOM_TOKENS.low);
    expect(bodies).toHaveLength(1);
  });

  it("a dropped connection is sent again, and the lost request is reported", async () => {
    const { adapter, bodies } = anthropic([
      new Anthropic.AnthropicError("stream ended without producing a Message"),
      claude({}),
    ]);
    expect((await adapter.generateText(ctx, ask)).text).toBe("ok");
    expect(bodies).toHaveLength(2);
    expect(lost.map((e) => e.usageEstimated)).toEqual([true]);
  });

  it("a refused or never sent request costs nothing", async () => {
    const refused = Object.assign(new Error("connect"), { code: "ECONNREFUSED" });
    const unreachable = new Anthropic.APIConnectionError({ message: "x", cause: refused });
    const overloaded = new Anthropic.InternalServerError(529, {}, "x", headers);
    const { adapter, bodies } = anthropic([unreachable, overloaded, unreachable]);
    expect((await failure(adapter.generateText(ctx, ask))).usage).toBeUndefined();
    expect(bodies).toHaveLength(3);
    expect(lost).toEqual([]);

    const bad = anthropic([new Anthropic.BadRequestError(400, {}, "x", headers)]);
    expect((await failure(bad.adapter.generateText(ctx, ask))).usage).toBeUndefined();
    expect(bad.bodies).toHaveLength(1);
  });

  it("an answer that arrived without a result keeps its real usage", async () => {
    const failed = openai([
      { status: "failed", usage: usageOf(70, 9) as unknown as Response["usage"] },
    ]);
    const err = await failure(failed.adapter.generateText(ctx, ask));
    expect(err.usage).toMatchObject({ inputTokens: 70, outputTokens: 9 });
    expect(err.usageEstimated).toBeUndefined();
    const image = await failure(failed.adapter.generateImage(ctx, { prompt: "p" }));
    expect(image.usage).toMatchObject({ inputTokens: 5, outputTokens: 700 });

    const google = createGoogleAdapter({
      clientFactory: () => ({
        generateContent: async () =>
          ({
            candidates: [{ finishReason: "SAFETY" }],
            usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 20, thoughtsTokenCount: 5 },
          }) as unknown as GenerateContentResponse,
        listModels: () => (async function* () {})(),
      }),
    });
    const refusal = await failure(google.generateImage(ctx, { prompt: "p" }));
    expect(refusal.code).toBe("refusal");
    // Google counts thinking apart and bills it as output.
    expect(refusal.usage).toMatchObject({ inputTokens: 8, outputTokens: 25 });
  });
});

describe("web search over a paused turn", () => {
  const paused = (searches: number) =>
    claude(
      { stop_reason: "pause_turn", container: { id: "c1", expires_at: "" } } as never,
      searches,
    );

  it("keeps the tools unchanged and stops searching once the cap is used up", async () => {
    const { adapter, bodies } = anthropic([paused(2), paused(1), claude({})]);
    const res = await adapter.research(ctx, { query: "q", maxSearches: 3, maxOutputTokens: 100 });
    expect(res.usage).toMatchObject({ searches: 3, inputTokens: 300 });
    expect(bodies.map((b) => b.tool_choice?.type)).toEqual([undefined, undefined, "none"]);
    expect(bodies.map((b) => b.container)).toEqual([undefined, "c1", "c1"]);
    expect(new Set(bodies.map((b) => JSON.stringify(b.tools))).size).toBe(1);
  });

  it("counts the finished requests when a later one fails", async () => {
    const { adapter } = anthropic([
      paused(2),
      new Anthropic.BadRequestError(400, {}, "x", headers),
    ]);
    const err = await failure(
      adapter.research(ctx, { query: "q", maxSearches: 3, maxOutputTokens: 100 }),
    );
    expect(err.usage).toMatchObject({ inputTokens: 100, outputTokens: 10, searches: 2 });
  });
});

describe("OpenAI effort", () => {
  const refusal = (param: string, code: string) =>
    new OpenAI.BadRequestError(400, { param, code, message: "x" }, "x", headers);

  it("sends the role's effort with room for thinking", async () => {
    const { adapter, bodies } = openai([{}, {}]);
    await adapter.generateText({ ...ctx, effort: "high" }, ask);
    await adapter.research(ctx, { query: "q", maxSearches: 1, maxOutputTokens: 100 });
    expect(bodies[0]).toMatchObject({
      reasoning: { effort: "high" },
      max_output_tokens: 1000 + THINKING_HEADROOM_TOKENS.high,
    });
    expect(bodies[1]).toMatchObject({ reasoning: { effort: "low" } });
  });

  it("works with models that take no effort, and asks them only once", async () => {
    const { adapter, bodies } = openai([
      refusal("reasoning.effort", "unsupported_parameter"),
      {},
      {},
    ]);
    await adapter.generateText(ctx, ask);
    await adapter.generateText(ctx, ask);
    expect(bodies.map((b) => [b.reasoning, b.max_output_tokens])).toEqual([
      [{ effort: "low" }, 1000 + THINKING_HEADROOM_TOKENS.low],
      [undefined, 1000],
      [undefined, 1000],
    ]);
    expect(lost).toEqual([]);
  });

  it("keeps the room for thinking when only the value is unknown", async () => {
    const { adapter, bodies } = openai([refusal("reasoning.effort", "unsupported_value"), {}]);
    await adapter.generateText(ctx, ask);
    expect(bodies[1]?.reasoning).toBeUndefined();
    expect(bodies[1]?.max_output_tokens).toBe(1000 + THINKING_HEADROOM_TOKENS.low);
  });
});

describe("cost of a call", () => {
  it("charges cache writes above the input price", () => {
    const price = { m: { input_per_mtok: 1, output_per_mtok: 0 } };
    const usage = { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0 };
    expect(costOf(price, "m", { ...usage, cacheWriteTokens: 400_000 })).toBeCloseTo(1.1);
  });

  it("applies the higher price of long prompts, per request", () => {
    const model = DEFAULT_MODELS.anthropic.fast as string;
    const price = { [model]: { input_per_mtok: 1, output_per_mtok: 0 } };
    const cost = (inputTokens: number, largestInputTokens?: number) =>
      costOf(price, model, {
        inputTokens,
        outputTokens: 0,
        cachedInputTokens: 0,
        ...(largestInputTokens ? { largestInputTokens } : {}),
      });
    expect(cost(100_000)).toBeCloseTo(0.1);
    expect(cost(200_000)).toBeCloseTo(1);
    expect(cost(200_000, 90_000)).toBeCloseTo(0.2);
  });
});

describe("the spending record", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let siteId: string;
  beforeEach(async () => {
    t = await createTestDb();
    siteId = await insertSite(t.db);
    invalidateSpendCache();
  });
  afterEach(() => t.cleanup());

  it("has one row for each request that may be billed, and marks estimates", async () => {
    const { adapters } = fakeAdapters();
    const { adapter } = anthropic([new Anthropic.APIConnectionError({ message: "x" }), claude({})]);
    adapters.anthropic = adapter;
    const model = DEFAULT_MODELS.anthropic.writing as string;
    await setSetting(t.db, siteId, "pricing", {
      [model]: { input_per_mtok: 1, output_per_mtok: 10 },
    });
    const llm = createLlm({
      db: t.db,
      config: testConfig("postgres://unused", { ANTHROPIC_API_KEY: "sk-ant-test-1" }),
      siteId,
      adapters,
    });
    // Fill the cached total first: a recorded call has to renew it.
    expect(await monthTokens(t.db, siteId)).toBe(0);
    await llm.generateText({ role: "writing", ...ask });
    const rows = await t.db.select().from(llmCalls).orderBy(llmCalls.createdAt);
    expect(rows.map((r) => r.status)).toEqual(["error", "ok"]);
    expect(rows[0]?.error?.endsWith(ESTIMATED_MARK)).toBe(true);
    expect(Number(rows[0]?.costUsd)).toBeGreaterThan(0);
    expect(rows[1]).toMatchObject({ inputTokens: 100, outputTokens: 10, error: null });
    expect(await monthTokens(t.db, siteId)).toBeGreaterThan(1000);
  });

  it("does not send again when the lost request used up the monthly limit", async () => {
    const { adapters } = fakeAdapters();
    const { adapter, bodies } = anthropic([
      new Anthropic.APIConnectionError({ message: "x" }),
      claude({}),
    ]);
    adapters.anthropic = adapter;
    await setSetting(t.db, siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 500 });
    const llm = createLlm({
      db: t.db,
      config: testConfig("postgres://unused", { ANTHROPIC_API_KEY: "sk-ant-test-1" }),
      siteId,
      adapters,
    });
    const err = await failure(llm.generateText({ role: "writing", ...ask }));
    expect(err.code).toBe("usage_limit");
    expect(bodies).toHaveLength(1);
  });
});

describe("the streamed clients", () => {
  /** A local server that answers with server-sent events, and cuts the first answers short. */
  async function sse(events: object[], cut: { after: number; times: number }) {
    let requests = 0;
    const server = createServer((_req, res) => {
      requests++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const list = requests <= cut.times ? events.slice(0, cut.after) : events;
      for (const e of list) {
        res.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`);
      }
      res.end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { url, count: () => requests, close: () => server.close() };
  }
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("puts an Anthropic answer together, and sends a cut-off one again", async () => {
    const s = await sse(
      [
        { type: "message_start", message: claude({ content: [], stop_reason: null }) },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "", citations: null },
        },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 42 },
        },
        { type: "message_stop" },
      ],
      { after: 3, times: 1 },
    );
    vi.stubEnv("ANTHROPIC_BASE_URL", s.url);
    const adapter = createAnthropicAdapter({
      resendDelayMs: 0,
      clientFactory: defaultAnthropicClientFactory,
    });
    const res = await adapter.generateText(ctx, ask);
    s.close();
    expect(res).toMatchObject({ text: "Hello", usage: { inputTokens: 100, outputTokens: 42 } });
    expect(s.count()).toBe(2);
    expect(lost).toHaveLength(1);
  });

  it("puts an OpenAI answer together, also one that stopped at the output limit", async () => {
    const done = {
      id: "r1",
      object: "response",
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [
        {
          type: "message",
          id: "m1",
          role: "assistant",
          status: "incomplete",
          content: [{ type: "output_text", text: "Hel", annotations: [] }],
        },
      ],
      usage: usageOf(100, 42),
    };
    const s = await sse(
      [
        {
          type: "response.created",
          sequence_number: 0,
          response: { ...done, status: "in_progress", output: [], usage: null },
        },
        { type: "response.incomplete", sequence_number: 1, response: done },
      ],
      { after: 1, times: 1 },
    );
    vi.stubEnv("OPENAI_BASE_URL", s.url);
    const adapter = createOpenAIAdapter({
      resendDelayMs: 0,
      clientFactory: defaultOpenAIClientFactory,
    });
    const res = await adapter.generateText(ctx, ask);
    s.close();
    expect(res).toMatchObject({ text: "Hel", stopReason: "length", usage: { outputTokens: 42 } });
    expect(s.count()).toBe(2);
    expect(lost).toHaveLength(1);
  });
});
