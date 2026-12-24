import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_TOKENS_CEILING, maxTokensFor, THINKING_HEADROOM_TOKENS } from "../src/llm/defaults.js";
import {
  LlmAbortedError,
  ProviderAuthError,
  ProviderRateLimitError,
  ProviderRequestError,
  ProviderUnavailableError,
} from "../src/llm/errors.js";
import {
  type AnthropicClientLike,
  createAnthropicAdapter,
  mapAnthropicError,
} from "../src/llm/providers/anthropic.js";

const KEY = "sk-ant-test-key-9999";

function message(
  content: Anthropic.ContentBlock[],
  stop: Anthropic.StopReason,
  usage: Partial<Anthropic.Usage> = {},
): Anthropic.Message {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    container: null,
    diagnostics: null,
    stop_details: null,
    stop_reason: stop,
    stop_sequence: null,
    content,
    usage: {
      cache_creation: null,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      inference_geo: null,
      input_tokens: 100,
      output_tokens: 20,
      output_tokens_details: null,
      server_tool_use: null,
      ...usage,
    },
  } as Anthropic.Message;
}

const text = (
  t: string,
  citations: Anthropic.TextCitation[] | null = null,
): Anthropic.TextBlock => ({
  type: "text",
  text: t,
  citations,
});

function stub(replies: (Anthropic.Message | Error)[]) {
  const calls: { body: Anthropic.MessageCreateParamsNonStreaming; signal?: AbortSignal }[] = [];
  const keys: string[] = [];
  const client: AnthropicClientLike = {
    async createMessage(body, opts) {
      calls.push({ body, ...(opts.signal ? { signal: opts.signal } : {}) });
      const r = replies.shift();
      if (!r) throw new Error("no reply");
      if (r instanceof Error) throw r;
      return r;
    },
    listModels() {
      const next = replies.shift();
      return (async function* () {
        if (next instanceof Error) throw next;
        yield { id: "claude-x", display_name: "Claude X" } as Anthropic.ModelInfo;
        yield { id: "claude-y", display_name: "Claude Y" } as Anthropic.ModelInfo;
      })();
    },
  };
  const adapter = createAnthropicAdapter({
    clientFactory: (key) => {
      keys.push(key);
      return client;
    },
    resendDelayMs: 0,
  });
  return { adapter, calls, keys };
}

const ctx = { key: KEY, model: "claude-test" };

describe("anthropic adapter", () => {
  it("builds a text request with a cacheable system block and maps the response", async () => {
    const { adapter, calls, keys } = stub([
      message([text("Hello "), text("world")], "end_turn", {
        input_tokens: 50,
        cache_creation_input_tokens: 30,
        cache_read_input_tokens: 200,
      }),
    ]);
    const controller = new AbortController();
    const res = await adapter.generateText(
      { ...ctx, signal: controller.signal },
      {
        system: "You write.",
        cacheableSystem: true,
        maxOutputTokens: 1234,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Describe" },
              { type: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" },
            ],
          },
        ],
      },
    );
    expect(keys).toEqual([KEY]);
    const body = calls[0]?.body;
    expect(calls[0]?.signal).toBe(controller.signal);
    expect(body).toMatchObject({
      model: "claude-test",
      // The caller's answer budget plus the allowance for thinking.
      max_tokens: 1234 + THINKING_HEADROOM_TOKENS.medium,
      system: [{ type: "text", text: "You write.", cache_control: { type: "ephemeral" } }],
    });
    expect(body?.messages[0]?.content).toEqual([
      { type: "text", text: "Describe" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
    ]);
    expect(res).toEqual({
      text: "Hello world",
      stopReason: "end",
      usage: { inputTokens: 280, outputTokens: 20, cachedInputTokens: 200, cacheWriteTokens: 30 },
    });
  });

  it("puts cache_control on parts marked as breakpoints and leaves the rest unchanged", async () => {
    const { adapter, calls } = stub([message([text("ok")], "end_turn")]);
    await adapter.generateText(ctx, {
      cacheableSystem: false,
      maxOutputTokens: 100,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "stable", cacheBreakpoint: true },
            { type: "text", text: "plain" },
            { type: "text", text: "off", cacheBreakpoint: false },
          ],
        },
        { role: "assistant", content: "string content" },
      ],
    });
    const msgs = calls[0]?.body.messages;
    expect(msgs?.[0]?.content).toEqual([
      { type: "text", text: "stable", cache_control: { type: "ephemeral" } },
      { type: "text", text: "plain" },
      { type: "text", text: "off" },
    ]);
    expect(msgs?.[1]?.content).toBe("string content");
  });

  it("never exceeds four breakpoints in total and keeps the last ones", async () => {
    const parts = ["a", "b", "c", "d", "e"].map((t) => ({
      type: "text" as const,
      text: t,
      cacheBreakpoint: true,
    }));
    const marked = (body: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
      ((body?.messages[0]?.content ?? []) as Anthropic.TextBlockParam[])
        .filter((b) => b.cache_control)
        .map((b) => b.text);

    const a = stub([message([text("ok")], "end_turn")]);
    await a.adapter.generateText(ctx, {
      cacheableSystem: false,
      maxOutputTokens: 100,
      messages: [{ role: "user", content: parts }],
    });
    expect(marked(a.calls[0]?.body)).toEqual(["b", "c", "d", "e"]);

    // The cacheable system prompt takes one of the four.
    const b = stub([message([text("ok")], "end_turn")]);
    await b.adapter.generateText(ctx, {
      system: "sys",
      cacheableSystem: true,
      maxOutputTokens: 100,
      messages: [{ role: "user", content: parts }],
    });
    expect(marked(b.calls[0]?.body)).toEqual(["c", "d", "e"]);
  });

  it("reports cache write tokens, summed over research continuations", async () => {
    const { adapter } = stub([
      message([text("x")], "pause_turn", { cache_creation_input_tokens: 10 }),
      message([text("y")], "end_turn", { cache_creation_input_tokens: 5 }),
    ]);
    const res = await adapter.research(ctx, { query: "q", maxSearches: 1, maxOutputTokens: 100 });
    expect(res.usage.cacheWriteTokens).toBe(15);
  });

  it("sends a plain system string when not cacheable and maps stop reasons", async () => {
    const { adapter, calls } = stub([
      message([text("cut")], "max_tokens"),
      message([], "refusal"),
      message([text("x")], "model_context_window_exceeded"),
    ]);
    const req = {
      system: "S",
      cacheableSystem: false,
      maxOutputTokens: 10,
      messages: [{ role: "user" as const, content: "q" }],
    };
    expect((await adapter.generateText(ctx, req)).stopReason).toBe("length");
    expect(calls[0]?.body.system).toBe("S");
    expect((await adapter.generateText(ctx, req)).stopReason).toBe("refusal");
    expect((await adapter.generateText(ctx, req)).stopReason).toBe("length");
  });

  it("uses native structured output with a JSON schema from zod", async () => {
    const { adapter, calls } = stub([message([text('{"a":1}')], "end_turn")]);
    const res = await adapter.generateObject(ctx, {
      schema: z.object({ a: z.number() }),
      schemaName: "thing",
      cacheableSystem: false,
      maxOutputTokens: 100,
      messages: [{ role: "user", content: "q" }],
    });
    expect(res.text).toBe('{"a":1}');
    const format = calls[0]?.body.output_config?.format;
    expect(format?.type).toBe("json_schema");
    expect(format?.schema).toMatchObject({
      type: "object",
      properties: { a: { type: "number" } },
      required: ["a"],
      additionalProperties: false,
    });
  });

  it("structured output with search drops the JSON format, asks for JSON and counts searches", async () => {
    const searchResult: Anthropic.WebSearchToolResultBlock = {
      type: "web_search_tool_result",
      tool_use_id: "srv_1",
      caller: { type: "direct" },
      content: [
        {
          type: "web_search_result",
          url: "https://a.test/1",
          title: "One",
          encrypted_content: "x",
          page_age: null,
        },
      ],
    };
    const { adapter, calls } = stub([
      message([text("Let me look."), searchResult], "pause_turn", {
        server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 },
      } as Partial<Anthropic.Usage>),
      message([text('{"a":1}')], "end_turn", {
        server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 },
      } as Partial<Anthropic.Usage>),
    ]);
    const res = await adapter.generateObject(ctx, {
      schema: z.object({ a: z.number() }),
      schemaName: "thing",
      system: "Be exact.",
      cacheableSystem: true,
      maxOutputTokens: 100,
      messages: [{ role: "user", content: "q" }],
      webSearch: { maxSearches: 2 },
    });
    expect(res.text).toBe('{"a":1}');
    expect(res.searchesUsed).toBe(2);
    expect(res.searchResults).toEqual([{ url: "https://a.test/1", title: "One" }]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.output_config?.format).toBeUndefined();
    expect(calls[0]?.body.tools).toEqual([
      { type: "web_search_20260318", name: "web_search", max_uses: 2 },
    ]);
    expect(JSON.stringify(calls[0]?.body.system)).toContain("your final answer as one JSON object");
    // The note must not read as "answer at once": the search comes first.
    expect(JSON.stringify(calls[0]?.body.system)).toContain("Use it first");
    expect(JSON.stringify(calls[0]?.body.system)).not.toContain("and nothing else");
    expect(JSON.stringify(calls[0]?.body.system)).toContain("Be exact.");
  });

  it("research uses the web search tool, continues pause_turn and collects citations", async () => {
    const searchResult: Anthropic.WebSearchToolResultBlock = {
      type: "web_search_tool_result",
      tool_use_id: "srv_1",
      caller: { type: "direct" },
      content: [
        {
          type: "web_search_result",
          url: "https://a.test/1",
          title: "One",
          encrypted_content: "x",
          page_age: null,
        },
      ],
    };
    const cite: Anthropic.CitationsWebSearchResultLocation = {
      type: "web_search_result_location",
      url: "https://a.test/1",
      title: "One",
      cited_text: "c",
      encrypted_index: "e",
    };
    const { adapter, calls } = stub([
      message([searchResult], "pause_turn", { input_tokens: 10, output_tokens: 1 }),
      message([text("Answer", [cite, cite])], "end_turn", { input_tokens: 20, output_tokens: 5 }),
    ]);
    const res = await adapter.research(ctx, { query: "q", maxSearches: 3, maxOutputTokens: 500 });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.tools).toEqual([
      { type: "web_search_20260318", name: "web_search", max_uses: 3 },
    ]);
    expect(calls[1]?.body.messages).toHaveLength(2);
    expect(calls[1]?.body.messages[1]?.role).toBe("assistant");
    expect(res).toEqual({
      text: "Answer",
      citations: [{ url: "https://a.test/1", title: "One", snippet: "c" }],
      usage: {
        inputTokens: 30,
        outputTokens: 6,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        largestInputTokens: 20,
        searches: 0,
      },
      stopReason: "end",
    });
  });

  it("reports a cut-off research answer as stopReason length", async () => {
    const maxed = stub([message([text("partial")], "max_tokens")]);
    expect(
      (await maxed.adapter.research(ctx, { query: "q", maxSearches: 1, maxOutputTokens: 5 }))
        .stopReason,
    ).toBe("length");
    // Still paused after the last continuation: the answer is unfinished.
    const paused = stub([1, 2, 3, 4].map(() => message([text("p")], "pause_turn")));
    const res = await paused.adapter.research(ctx, {
      query: "q",
      maxSearches: 1,
      maxOutputTokens: 5,
    });
    expect(paused.calls).toHaveLength(4);
    expect(res.stopReason).toBe("length");
  });

  it("falls back to search results when nothing is cited", async () => {
    const { adapter } = stub([
      message(
        [
          {
            type: "web_search_tool_result",
            tool_use_id: "s",
            caller: { type: "direct" },
            content: [
              {
                type: "web_search_result",
                url: "https://b.test",
                title: "B",
                encrypted_content: "",
                page_age: null,
              },
            ],
          },
          text("No cites"),
        ],
        "end_turn",
      ),
    ]);
    const res = await adapter.research(ctx, { query: "q", maxSearches: 1, maxOutputTokens: 50 });
    expect(res.citations).toEqual([{ url: "https://b.test", title: "B" }]);
  });

  it("lists models and tests keys", async () => {
    const { adapter } = stub([]);
    expect(await adapter.listModels(KEY)).toEqual([
      { id: "claude-x", name: "Claude X" },
      { id: "claude-y", name: "Claude Y" },
    ]);
    expect(await adapter.testKey(KEY)).toEqual({ ok: true });
    const bad = stub([
      new Anthropic.AuthenticationError(401, {}, "invalid x-api-key", new Headers()),
    ]);
    const result = await bad.adapter.testKey(KEY);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("rejected the API key");
      expect(result.reason).not.toContain(KEY);
    }
  });

  it("maps SDK errors to typed errors with safe messages", async () => {
    const h = new Headers();
    expect(mapAnthropicError(new Anthropic.AuthenticationError(401, {}, KEY, h))).toBeInstanceOf(
      ProviderAuthError,
    );
    expect(mapAnthropicError(new Anthropic.PermissionDeniedError(403, {}, "x", h))).toBeInstanceOf(
      ProviderAuthError,
    );
    expect(mapAnthropicError(new Anthropic.RateLimitError(429, {}, "x", h))).toBeInstanceOf(
      ProviderRateLimitError,
    );
    expect(
      mapAnthropicError(new Anthropic.InternalServerError(529, {}, "overloaded", h)),
    ).toBeInstanceOf(ProviderUnavailableError);
    expect(mapAnthropicError(new Anthropic.APIConnectionTimeoutError())).toBeInstanceOf(
      ProviderUnavailableError,
    );
    expect(mapAnthropicError(new Anthropic.APIConnectionError({ message: "x" }))).toBeInstanceOf(
      ProviderUnavailableError,
    );
    expect(mapAnthropicError(new Anthropic.APIUserAbortError())).toBeInstanceOf(LlmAbortedError);
    const bad = mapAnthropicError(new Anthropic.BadRequestError(400, {}, `bad ${KEY} content`, h));
    expect(bad).toBeInstanceOf(ProviderRequestError);
    expect(bad.message).toContain("HTTP 400");
    expect(bad.message).not.toContain(KEY);

    const limited = () => new Anthropic.RateLimitError(429, {}, "slow down", h);
    const { adapter } = stub([limited(), limited(), limited()]);
    await expect(
      adapter.generateText(ctx, {
        cacheableSystem: false,
        maxOutputTokens: 1,
        messages: [{ role: "user", content: "q" }],
      }),
    ).rejects.toBeInstanceOf(ProviderRateLimitError);
  });

  it("declares no embeddings or image capability", async () => {
    const { adapter } = stub([]);
    expect(adapter.capabilities).toMatchObject({
      text: true,
      webSearch: true,
      vision: true,
      embeddings: false,
      image: false,
    });
    await expect(adapter.embed(ctx, ["a"])).rejects.toThrow();
  });
});

describe("max_tokens allowance for thinking", () => {
  it("adds room for thinking to the caller's answer budget, within the ceiling", () => {
    // An 800-word draft budget (4000) must not leave thinking to eat the whole limit.
    expect(maxTokensFor(4000)).toBe(4000 + THINKING_HEADROOM_TOKENS.medium);
    expect(maxTokensFor(60_000)).toBe(MAX_TOKENS_CEILING);
    // A caller that already asks for more than the ceiling keeps its own budget.
    expect(maxTokensFor(MAX_TOKENS_CEILING + 1000)).toBe(MAX_TOKENS_CEILING + 1000);
  });

  it("applies the allowance to research calls too", async () => {
    const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const client: AnthropicClientLike = {
      createMessage: async (body) => {
        calls.push(body);
        return {
          id: "m",
          type: "message",
          role: "assistant",
          model: "claude-test",
          content: [],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        } as unknown as Anthropic.Message;
      },
      listModels: async function* () {},
    };
    const adapter = createAnthropicAdapter({ clientFactory: () => client });
    await adapter.research(
      { key: KEY, model: "claude-test" } as Parameters<typeof adapter.research>[0],
      { query: "q", maxSearches: 1, maxOutputTokens: 3000 },
    );
    expect(calls[0]?.max_tokens).toBe(3000 + THINKING_HEADROOM_TOKENS.medium);
  });
});

describe("effort", () => {
  const message = {
    id: "m",
    type: "message",
    role: "assistant",
    model: "claude-test",
    content: [{ type: "text", text: "{}" }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 900, output_tokens_details: { thinking_tokens: 700 } },
  } as unknown as Anthropic.Message;

  function adapterWith(calls: Anthropic.MessageCreateParamsNonStreaming[]) {
    const client: AnthropicClientLike = {
      createMessage: async (body) => {
        calls.push(body);
        return message;
      },
      listModels: async function* () {},
    };
    return createAnthropicAdapter({ clientFactory: () => client });
  }
  const req = {
    messages: [{ role: "user" as const, content: "x" }],
    maxOutputTokens: 2000,
    cacheableSystem: false,
  };

  it("sets output_config.effort and sizes max_tokens by effort", async () => {
    for (const effort of ["low", "medium", "high"] as const) {
      const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
      await adapterWith(calls).generateText({ key: KEY, model: "claude-test", effort }, req);
      expect(calls[0]?.output_config).toEqual({ effort });
      expect(calls[0]?.max_tokens).toBe(2000 + THINKING_HEADROOM_TOKENS[effort]);
    }
  });

  it("keeps the effort next to the JSON format for structured calls", async () => {
    const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
    await adapterWith(calls).generateObject(
      { key: KEY, model: "claude-test", effort: "low" },
      { ...req, schema: z.object({}), schemaName: "o" },
    );
    expect(calls[0]?.output_config?.effort).toBe("low");
    expect(calls[0]?.output_config?.format?.type).toBe("json_schema");
  });

  it("applies effort to research calls and reports thinking tokens", async () => {
    const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const res = await adapterWith(calls).research(
      { key: KEY, model: "claude-test", effort: "low" },
      { query: "q", maxSearches: 1, maxOutputTokens: 3000 },
    );
    expect(calls[0]?.output_config).toEqual({ effort: "low" });
    expect(res.usage.outputTokens).toBe(900);
    expect(res.usage.thinkingTokens).toBe(700);
  });

  it("always leaves the visible budget room on top of the allowance", () => {
    for (const effort of ["low", "medium", "high"] as const) {
      expect(maxTokensFor(5000, effort)).toBeGreaterThanOrEqual(
        5000 + THINKING_HEADROOM_TOKENS[effort],
      );
    }
  });
});
