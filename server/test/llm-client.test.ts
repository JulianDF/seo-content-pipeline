import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { llmCalls, modelRoles } from "../src/db/schema.js";
import { createLlm, parseJsonReply } from "../src/llm/client.js";
import { DEFAULT_MODELS } from "../src/llm/defaults.js";
import {
  CapabilityError,
  InvalidOutputError,
  ProviderRateLimitError,
  RoleDisabledError,
  RoleNotConfiguredError,
  TruncatedOutputError,
} from "../src/llm/errors.js";
import { createFakeAdapter } from "../src/llm/providers/fake.js";
import { resolveRole, setRole } from "../src/llm/roles.js";
import { storeKey } from "../src/settings/credentials.js";
import { setSetting } from "../src/settings/store.js";
import { createTestDb } from "./db.js";
import { fakeAdapters, insertSite, testConfig } from "./llm-helpers.js";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

describe("resolveRole", () => {
  let siteId: string;
  beforeEach(async () => {
    siteId = await insertSite(t.db);
  });

  it("uses a Settings row when enabled", async () => {
    const { adapters } = fakeAdapters();
    const config = testConfig(t.url, { OPENAI_API_KEY: "sk-openai-xxxx" });
    const deps = { db: t.db, config, adapters };
    await setRole(deps, siteId, "writing", { provider: "openai", model: "m-x", enabled: true });
    const r = await resolveRole(deps, siteId, "writing");
    expect(r).toEqual({
      provider: "openai",
      model: "m-x",
      key: "sk-openai-xxxx",
      source: "settings",
      effort: "medium",
    });
  });

  it("throws RoleDisabledError for a switched-off row", async () => {
    const { adapters } = fakeAdapters();
    const deps = {
      db: t.db,
      config: testConfig(t.url, { ANTHROPIC_API_KEY: "sk-a-1234" }),
      adapters,
    };
    await setRole(deps, siteId, "fast", { provider: "anthropic", model: "m", enabled: false });
    await expect(resolveRole(deps, siteId, "fast")).rejects.toBeInstanceOf(RoleDisabledError);
  });

  it("throws RoleNotConfiguredError when the row's provider has no key", async () => {
    const { adapters } = fakeAdapters();
    const deps = { db: t.db, config: testConfig(t.url), adapters };
    await setRole(deps, siteId, "review", { provider: "anthropic", model: "m", enabled: true });
    const err = await resolveRole(deps, siteId, "review").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RoleNotConfiguredError);
    expect((err as Error).message).toContain("Add an API key for Anthropic");
  });

  it("falls back to the default of the first provider with a key and the capability", async () => {
    const { adapters } = fakeAdapters();
    const deps = {
      db: t.db,
      config: testConfig(t.url, { OPENAI_API_KEY: "sk-openai-yyyy" }),
      adapters,
    };
    // No Anthropic key: writing has no OpenAI default -> not configured.
    await expect(resolveRole(deps, siteId, "writing")).rejects.toBeInstanceOf(
      RoleNotConfiguredError,
    );
    // Embeddings: Anthropic lacks the capability; OpenAI has a key and a default.
    const r = await resolveRole(deps, siteId, "embeddings");
    expect(r.provider).toBe("openai");
    expect(r.model).toBe(DEFAULT_MODELS.openai.embeddings);
    expect(r.source).toBe("default");

    // A Settings key for Anthropic now makes Anthropic the writing default.
    await storeKey(deps, siteId, "anthropic", "sk-ant-settings-zzzz");
    const w = await resolveRole(deps, siteId, "writing");
    expect(w).toMatchObject({ provider: "anthropic", model: DEFAULT_MODELS.anthropic.writing });
  });

  it("names the role when nothing is usable", async () => {
    const { adapters } = fakeAdapters();
    const deps = { db: t.db, config: testConfig(t.url), adapters };
    const err = await resolveRole(deps, siteId, "image").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RoleNotConfiguredError);
    expect((err as Error).message).toContain('"image"');
    expect((err as Error).message).toContain("OpenAI");
  });

  it("rejects setting a role on a provider without the capability", async () => {
    const { adapters } = fakeAdapters();
    const deps = { db: t.db, config: testConfig(t.url), adapters };
    await expect(
      setRole(deps, siteId, "embeddings", { provider: "anthropic", model: "m", enabled: true }),
    ).rejects.toBeInstanceOf(CapabilityError);
    // Google serves image generation only, so it cannot be chosen for another role.
    await expect(
      setRole(deps, siteId, "embeddings", { provider: "google", model: "m", enabled: true }),
    ).rejects.toBeInstanceOf(CapabilityError);
    const rows = await t.db.select().from(modelRoles).where(eq(modelRoles.siteId, siteId));
    expect(rows).toHaveLength(0);
  });
});

describe("createLlm", () => {
  let siteId: string;
  const config = () =>
    testConfig(t.url, { ANTHROPIC_API_KEY: "sk-ant-env-1111", OPENAI_API_KEY: "sk-oai-env-2222" });
  const rows = () => t.db.select().from(llmCalls).where(eq(llmCalls.siteId, siteId));

  beforeEach(async () => {
    siteId = await insertSite(t.db);
  });

  it("logs a row with tokens and cost when pricing exists", async () => {
    const { adapters, anthropic } = fakeAdapters();
    const model = DEFAULT_MODELS.anthropic.writing as string;
    await setSetting(t.db, siteId, "pricing", {
      [model]: { input_per_mtok: 2, output_per_mtok: 10, cached_input_per_mtok: 0.5 },
    });
    anthropic.enqueue({
      text: "hello",
      usage: {
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        cachedInputTokens: 400_000,
        cacheWriteTokens: 50_000,
      },
    });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    const res = await llm.generateText({
      role: "writing",
      system: "sys",
      cacheableSystem: true,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.text).toBe("hello");
    const req = anthropic.requests[0];
    expect(req?.op).toBe("text");
    expect(req?.ctx).toMatchObject({ key: "sk-ant-env-1111", model });
    if (req?.op === "text") expect(req.req.cacheableSystem).toBe(true);

    const [row] = await rows();
    // 550k uncached * 2 + 50k written to the cache * 2.5 + 400k cached * 0.5 + 100k output * 10
    // = 1.1 + 0.125 + 0.2 + 1.0
    expect(row).toMatchObject({
      role: "writing",
      provider: "anthropic",
      model,
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cachedInputTokens: 400_000,
      cacheWriteTokens: 50_000,
      costUsd: "2.425000",
      status: "ok",
      error: null,
    });
    expect(row?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("leaves cost null without a price, and logs errors", async () => {
    const { adapters, anthropic } = fakeAdapters();
    anthropic.enqueue({ text: "x" }, { error: new ProviderRateLimitError("anthropic") });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    await llm.generateText({ role: "fast", messages: [{ role: "user", content: "a" }] });
    await expect(
      llm.generateText({ role: "fast", messages: [{ role: "user", content: "b" }] }),
    ).rejects.toBeInstanceOf(ProviderRateLimitError);
    const all = await rows();
    expect(all).toHaveLength(2);
    const ok = all.find((r) => r.status === "ok");
    const bad = all.find((r) => r.status === "error");
    expect(ok?.costUsd).toBeNull();
    expect(ok?.inputTokens).toBe(10);
    expect(bad?.error).toContain("provider_rate_limit");
    expect(bad?.inputTokens).toBeNull();
    expect(bad?.error).not.toContain("sk-ant");
  });

  it("generateObject validates, repairs once, and succeeds", async () => {
    const { adapters, anthropic } = fakeAdapters();
    const schema = z.object({ title: z.string(), words: z.number().int() });
    anthropic.enqueue(
      { text: '{"title":"A","words":"many"}' },
      { text: '{"title":"A","words":900}' },
    );
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    const res = await llm.generateObject({
      role: "writing",
      schema,
      messages: [{ role: "user", content: "outline" }],
    });
    expect(res.object).toEqual({ title: "A", words: 900 });
    expect(res.usage.inputTokens).toBe(20);
    expect(anthropic.requests).toHaveLength(2);
    const repair = anthropic.requests[1];
    if (repair?.op !== "object") throw new Error("expected object request");
    expect(repair.req.messages).toHaveLength(3);
    expect(repair.req.messages[1]).toEqual({
      role: "assistant",
      content: '{"title":"A","words":"many"}',
    });
    expect(String(repair.req.messages[2]?.content)).toContain("words");
    expect(await rows()).toHaveLength(2);
  });

  it("generateObject passes a search budget only when the provider can search, and reports searches", async () => {
    const { adapters, anthropic } = fakeAdapters();
    anthropic.enqueue({
      text: 'Here it is:\n```json\n{"title":"A"}\n```',
      searchesUsed: 2,
      searchResults: [
        { url: "https://a.test/1", title: "One" },
        { url: "https://a.test/1", title: "One" },
      ],
    });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    const res = await llm.generateObject({
      role: "writing",
      schema: z.object({ title: z.string() }),
      messages: [{ role: "user", content: "x" }],
      webSearch: { maxSearches: 3 },
    });
    expect(res.object).toEqual({ title: "A" });
    expect(res.searchesUsed).toBe(2);
    expect(res.searchAvailable).toBe(true);
    expect(res.searchResults).toEqual([{ url: "https://a.test/1", title: "One" }]);
    const req = anthropic.requests[0];
    if (req?.op !== "object") throw new Error("expected object request");
    expect(req.req.webSearch).toEqual({ maxSearches: 3 });

    // A budget of 0 sends no search tool.
    anthropic.enqueue({ text: '{"title":"B"}' });
    const none = await llm.generateObject({
      role: "writing",
      schema: z.object({ title: z.string() }),
      messages: [{ role: "user", content: "x" }],
      webSearch: { maxSearches: 0 },
    });
    expect(none.searchesUsed).toBe(0);
    const req2 = anthropic.requests[1];
    if (req2?.op !== "object") throw new Error("expected object request");
    expect(req2.req.webSearch).toBeUndefined();
  });

  it("generateObject degrades to no search when the provider has none", async () => {
    const anthropic = createFakeAdapter({
      provider: "anthropic",
      capabilities: { embeddings: false, image: false, webSearch: false },
    });
    const adapters = { ...fakeAdapters().adapters, anthropic };
    anthropic.enqueue({ text: '{"title":"A"}' });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    const res = await llm.generateObject({
      role: "writing",
      schema: z.object({ title: z.string() }),
      messages: [{ role: "user", content: "x" }],
      webSearch: { maxSearches: 3 },
    });
    expect(res).toMatchObject({ object: { title: "A" }, searchesUsed: 0, searchAvailable: false });
    const req = anthropic.requests[0];
    if (req?.op !== "object") throw new Error("expected object request");
    expect(req.req.webSearch).toBeUndefined();
  });

  it("generateObject throws InvalidOutputError after a failed repair", async () => {
    const { adapters, anthropic } = fakeAdapters();
    anthropic.enqueue({ text: "not json" }, { text: '{"title":1}' });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    const err = await llm
      .generateObject({
        role: "review",
        schema: z.object({ title: z.string() }),
        messages: [{ role: "user", content: "x" }],
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidOutputError);
    expect((err as InvalidOutputError).issues[0]).toContain("title");
    expect(anthropic.requests).toHaveLength(2);
  });

  it("generateObject throws TruncatedOutputError without parsing or repairing", async () => {
    const { adapters, anthropic } = fakeAdapters();
    anthropic.enqueue({ text: '{"title":"A"}', stopReason: "length" });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    await expect(
      llm.generateObject({
        role: "writing",
        schema: z.object({ title: z.string() }),
        messages: [{ role: "user", content: "x" }],
      }),
    ).rejects.toBeInstanceOf(TruncatedOutputError);
    expect(anthropic.requests).toHaveLength(1);
  });

  it("embed batches and logs one row per provider call", async () => {
    const { adapters, openai } = fakeAdapters();
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    const res = await llm.embed({ texts: ["a", "bb", "ccc", "dddd", "e"] });
    expect(res.vectors).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 1],
      [1, 1],
    ]);
    expect(res.model).toBe(DEFAULT_MODELS.openai.embeddings);
    expect(openai.requests.map((r) => (r.op === "embed" ? r.texts.length : 0))).toEqual([2, 2, 1]);
    const all = await rows();
    expect(all).toHaveLength(3);
    expect(all.every((r) => r.role === "embeddings")).toBe(true);
  });

  it("research and generateImage go through their roles", async () => {
    const { adapters, anthropic, openai } = fakeAdapters();
    anthropic.enqueue({
      research: { text: "found", citations: [{ url: "https://e.test/a", title: "A" }] },
    });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    const r = await llm.research({ query: "q", maxSearches: 2 });
    expect(r.citations).toEqual([{ url: "https://e.test/a", title: "A" }]);
    const rq = anthropic.requests[0];
    if (rq?.op === "research") expect(rq.req.maxSearches).toBe(2);
    const img = await llm.generateImage({ prompt: "p", size: "1024x1024" });
    expect(img).toMatchObject({ mediaType: "image/png", model: DEFAULT_MODELS.openai.image });
    expect(openai.requests[0]?.op).toBe("image");
    const roles = (await rows()).map((x) => x.role).sort();
    expect(roles).toEqual(["image", "research"]);
  });

  it("research throws TruncatedOutputError on a cut-off answer, and still records the call", async () => {
    const { adapters, anthropic } = fakeAdapters();
    anthropic.enqueue({ research: { text: "partial", stopReason: "length" } });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    await expect(llm.research({ query: "q" })).rejects.toBeInstanceOf(TruncatedOutputError);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]?.status).toBe("ok");
  });

  describe("when the accounting row cannot be written", () => {
    const failingInsert = () =>
      new Proxy(t.db, {
        get(target, prop, receiver) {
          if (prop === "insert") {
            return () => {
              throw new Error("db write failed");
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
    const capture = () => {
      const lines: string[] = [];
      const log = pino({ level: "error" }, { write: (s: string) => void lines.push(s) });
      return { log, lines };
    };

    it("still returns the successful result and logs at error level", async () => {
      const { adapters, anthropic } = fakeAdapters();
      anthropic.enqueue({ text: "paid for" });
      const { log, lines } = capture();
      const llm = createLlm({ db: failingInsert(), config: config(), siteId, adapters, log });
      const res = await llm.generateText({
        role: "writing",
        messages: [{ role: "user", content: "x" }],
      });
      expect(res.text).toBe("paid for");
      expect(anthropic.requests).toHaveLength(1);
      expect(lines.join("")).toContain("could not record llm call");
    });

    it("does not mask the provider error", async () => {
      const { adapters, anthropic } = fakeAdapters();
      anthropic.enqueue({ error: new ProviderRateLimitError("anthropic") });
      const { log } = capture();
      const llm = createLlm({ db: failingInsert(), config: config(), siteId, adapters, log });
      await expect(
        llm.generateText({ role: "writing", messages: [{ role: "user", content: "x" }] }),
      ).rejects.toBeInstanceOf(ProviderRateLimitError);
    });
  });

  it("does not call or log when the role is disabled", async () => {
    const { adapters, anthropic } = fakeAdapters();
    const deps = { db: t.db, config: config(), adapters };
    await setRole(deps, siteId, "writing", { provider: "anthropic", model: "m", enabled: false });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    await expect(
      llm.generateText({ role: "writing", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toBeInstanceOf(RoleDisabledError);
    expect(anthropic.requests).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });
});

describe("parseJsonReply", () => {
  it("reads plain JSON, a fenced block, or the outermost object in prose", () => {
    expect(parseJsonReply('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonReply('Sure.\n```json\n{"a":2}\n```\nDone.')).toEqual({ a: 2 });
    expect(parseJsonReply('I searched twice. {"a":{"b":3}} That is all.')).toEqual({ a: { b: 3 } });
    expect(parseJsonReply("no json here")).toBeUndefined();
  });
});
