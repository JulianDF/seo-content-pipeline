import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { llmCalls } from "../src/db/schema.js";
import { createLlm } from "../src/llm/client.js";
import { DEFAULT_MODELS } from "../src/llm/defaults.js";
import { UsageLimitError } from "../src/llm/errors.js";
import { invalidateSpendCache } from "../src/llm/usage-limit.js";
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

describe("spending limit in the model layer", () => {
  let siteId: string;
  const config = () =>
    testConfig(t.url, { ANTHROPIC_API_KEY: "sk-ant-env-1111", OPENAI_API_KEY: "sk-oai-env-2222" });
  const model = DEFAULT_MODELS.anthropic.writing as string;

  beforeEach(async () => {
    siteId = await insertSite(t.db);
    invalidateSpendCache();
    await setSetting(t.db, siteId, "pricing", {
      [model]: { input_per_mtok: 1, output_per_mtok: 1 },
    });
  });

  const oneMillion = { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0 };

  it("allows calls under the limit and stops every kind of call once it is reached", async () => {
    const { adapters, anthropic } = fakeAdapters();
    await setSetting(t.db, siteId, "usage_limit", { monthly_usd: 1.5 });
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    anthropic.enqueue({ text: "a", usage: oneMillion }, { text: "b", usage: oneMillion });
    const msg = [{ role: "user" as const, content: "hi" }];
    await llm.generateText({ role: "writing", messages: msg }); // $1.00 spent
    await llm.generateText({ role: "writing", messages: msg }); // $2.00 spent, over the limit

    const calls = () => t.db.select().from(llmCalls).where(eq(llmCalls.siteId, siteId));
    expect(await calls()).toHaveLength(2);

    const err = await llm.generateText({ role: "writing", messages: msg }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UsageLimitError);
    expect((err as UsageLimitError).retryable).toBe(false);
    expect((err as Error).message).toBe(
      "The monthly spending limit of $1.50 has been reached. Raise it in Settings or wait until next month. Calls with unknown price are not counted.",
    );
    await expect(
      llm.generateObject({
        role: "fast",
        schema: (await import("zod")).z.object({}),
        messages: msg,
      }),
    ).rejects.toBeInstanceOf(UsageLimitError);
    await expect(llm.research({ query: "q" })).rejects.toBeInstanceOf(UsageLimitError);
    await expect(llm.embed({ texts: ["a"] })).rejects.toBeInstanceOf(UsageLimitError);
    await expect(llm.generateImage({ prompt: "p" })).rejects.toBeInstanceOf(UsageLimitError);
    // Refused calls reach no provider and write no row.
    expect(anthropic.requests).toHaveLength(2);
    expect(await calls()).toHaveLength(2);
  });

  it("does not check without a limit, and a raised limit takes effect after the cache expires or is cleared", async () => {
    const { adapters, anthropic } = fakeAdapters();
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    anthropic.enqueue({ text: "a", usage: oneMillion }, { text: "b", usage: oneMillion });
    const msg = [{ role: "user" as const, content: "hi" }];
    await llm.generateText({ role: "writing", messages: msg });
    await setSetting(t.db, siteId, "usage_limit", { monthly_usd: 0.5 });
    await expect(llm.generateText({ role: "writing", messages: msg })).rejects.toBeInstanceOf(
      UsageLimitError,
    );
    await setSetting(t.db, siteId, "usage_limit", { monthly_usd: 5 });
    await llm.generateText({ role: "writing", messages: msg });
  });

  it("ignores last month's cost and calls without a known cost", async () => {
    const { adapters, anthropic } = fakeAdapters();
    await setSetting(t.db, siteId, "usage_limit", { monthly_usd: 1 });
    const now = new Date();
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 86_400_000);
    await t.db.insert(llmCalls).values([
      {
        siteId,
        role: "writing",
        provider: "anthropic",
        model,
        status: "ok" as const,
        costUsd: "50",
        createdAt: lastMonth,
      },
      {
        siteId,
        role: "fast",
        provider: "anthropic",
        status: "ok",
        model: "unpriced",
        costUsd: null,
      },
    ]);
    const llm = createLlm({ db: t.db, config: config(), siteId, adapters });
    anthropic.enqueue({ text: "ok" });
    await llm.generateText({ role: "writing", messages: [{ role: "user", content: "hi" }] });
  });
});
