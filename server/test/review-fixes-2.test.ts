import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { llmCalls } from "../src/db/schema.js";
import { createLlm } from "../src/llm/client.js";
import { DEFAULT_MODELS } from "../src/llm/defaults.js";
import { UsageLimitError } from "../src/llm/errors.js";
import { invalidateSpendCache } from "../src/llm/usage-limit.js";
import { networkCause } from "../src/modules/notifications/deps.js";
import { setSetting } from "../src/settings/store.js";
import { createTestApp, multipartBody, type TestApp } from "./app.js";
import { fakeAdapters } from "./llm-helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(llmCalls).where(eq(llmCalls.siteId, t.siteId));
  await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null });
  await setSetting(t.db, t.siteId, "pricing", {});
  invalidateSpendCache();
});

async function call(model: string, input: number, output: number, costUsd: string | null = null) {
  await t.db.insert(llmCalls).values({
    siteId: t.siteId,
    role: "writing",
    provider: "anthropic",
    model,
    status: "ok",
    inputTokens: input,
    outputTokens: output,
    costUsd,
  });
  invalidateSpendCache();
}

describe("token limit", () => {
  it("is enforced in the model layer with the same error class, and needs no prices", async () => {
    const model = DEFAULT_MODELS.anthropic.writing as string;
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 1500 });
    await call("unpriced-model", 1000, 600); // 1600 tokens, no price anywhere
    const { adapters } = fakeAdapters();
    const llm = createLlm({
      db: t.db,
      config: t.config,
      siteId: t.siteId,
      adapters,
    });
    const err = await llm
      .generateText({ role: "writing", messages: [{ role: "user", content: "hi" }] })
      .catch((e: unknown) => e);
    expect(model).toBeTypeOf("string");
    expect(err).toBeInstanceOf(UsageLimitError);
    expect((err as UsageLimitError).kind).toBe("tokens");
    expect((err as Error).message).toBe(
      "The monthly token limit of 1,500 tokens has been reached. Raise it in Settings or wait until next month.",
    );
  });
});

describe("GET /api/usage/limit-status", () => {
  it("reports each limit and the models without a price, with a warning for the money limit", async () => {
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: 5, monthly_tokens: 10_000 });
    await setSetting(t.db, t.siteId, "pricing", {
      "priced-model": { input_per_mtok: 1, output_per_mtok: 1 },
    });
    await call("priced-model", 100, 100, "0.0002");
    await call("free-model", 4000, 1000);
    const st = (await t.request("editor", "GET", "/api/usage/limit-status")).json();
    expect(st.money).toEqual({ value: 5, used: 0.0002, reached: false });
    expect(st.tokens).toEqual({ value: 10_000, used: 5200, reached: false });
    expect(st.unpriced_models).toEqual(["free-model"]);
    expect(st.warning).toBe(
      "The spending limit does not count calls to these models until you enter their prices: free-model.",
    );
    // The flat fields stay.
    expect(st).toMatchObject({ monthly_usd: 5, spent_usd: 0.0002, reached: false });
  });

  it("has no warning without a money limit, and reports a reached token limit", async () => {
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 100 });
    await call("free-model", 80, 80);
    const st = (await t.request("editor", "GET", "/api/usage/limit-status")).json();
    expect(st.unpriced_models).toEqual(["free-model"]);
    expect(st.warning).toBeNull();
    // Without a limit the missing price is still said plainly, not left as a silent null cost.
    expect(st.cost_note).toBe(
      "No price entered for model free-model, so its calls show no cost. Enter prices in Settings, Models, Prices.",
    );
    const usage = (await t.request("admin", "GET", "/api/usage")).json();
    expect(usage.unpriced_models).toContain("free-model");
    expect(usage.cost_note).toContain("free-model");
    expect(st.tokens.reached).toBe(true);
    expect(st.reached).toBe(true);
  });

  it("accepts the token limit through the settings route", async () => {
    const r = await t.request("admin", "PUT", "/api/settings/usage_limit", {
      value: { monthly_usd: null, monthly_tokens: 5000 },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().value.monthly_tokens).toBe(5000);
  });
});

describe("up-front limit check on routes that start paid jobs", () => {
  const paid: [string, string][] = [
    ["POST", "/api/ideas/generate"],
    ["POST", "/api/articles"],
    ["POST", "/api/articles/00000000-0000-4000-8000-000000000000/rewrite"],
    ["POST", "/api/playbook/research"],
    ["POST", "/api/playbook/sources"],
    ["POST", "/api/voice/distill"],
    ["POST", "/api/images/generate"],
    ["POST", "/api/images/00000000-0000-4000-8000-000000000000/recatalogue"],
    ["POST", "/api/learning/run"],
  ];

  it("answers 409 usage_limit with the readable message once a limit is reached", async () => {
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 10 });
    await call("m", 50, 50);
    for (const [method, url] of paid) {
      const res = await t.request("admin", method as "POST", url, {});
      expect(res.statusCode, url).toBe(409);
      expect(res.json(), url).toMatchObject({ error: "usage_limit", limit_kind: "tokens" });
      expect(res.json().message, url).toContain("monthly token limit of 10 tokens");
    }
  });

  it("still answers 401 and 403 first, and does not block when under the limit", async () => {
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 10 });
    await call("m", 50, 50);
    expect((await t.request("anon", "POST", "/api/playbook/research", {})).statusCode).toBe(401);
    expect((await t.request("editor", "POST", "/api/playbook/research", {})).statusCode).toBe(403);
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 10_000 });
    invalidateSpendCache();
    const ok = await t.request("admin", "POST", "/api/ideas/generate", {});
    expect(ok.statusCode).not.toBe(409);
  });

  it("blocks on the money limit too", async () => {
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: 1 });
    await call("m", 1, 1, "2.0");
    const res = await t.request("admin", "POST", "/api/voice/distill", {});
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "usage_limit", limit_kind: "usd" });
  });
});

describe("invalid_request names the field", () => {
  it("lists paths and messages, never the submitted values", async () => {
    const res = await t.request("admin", "PUT", "/api/site/profile", {
      site_name: "S",
      language: "not a language !!",
      site_url: 42,
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error).toBe("invalid_request");
    expect(body.issues.map((i: { path: string }) => i.path)).toContain("site_url");
    for (const i of body.issues) expect(Object.keys(i).sort()).toEqual(["message", "path"]);
    expect(res.body).not.toContain("not a language !!");
  });

  it("names a bad list entry by its position", async () => {
    const res = await t.request("admin", "PUT", "/api/notifications/settings", {
      email_kinds: ["nope"],
      webhook_kinds: [],
      digest: "immediate",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_request");
    expect(res.json().issues[0].path).toBe("email_kinds.0");
    expect(res.body).not.toContain("nope");
  });
});

describe("audience import", () => {
  const CSV = ["Item,Affinity,Type,Notes", "best shoes,60,Search keywords,x"].join("\n");

  it("lists ignored columns with a reason in the preview and the import result", async () => {
    const pv = await t.inject("admin", {
      method: "POST",
      url: "/api/signals/preview",
      ...multipartBody({}, { name: "file", filename: "a.csv", data: CSV }),
    });
    expect(pv.statusCode).toBe(200);
    expect(pv.json().ignored_columns).toEqual([
      { column: "Notes", reason: expect.stringContaining("Not used") },
    ]);
    const mapping = pv.json().proposed_mapping;
    const imp = await t.inject("admin", {
      method: "POST",
      url: "/api/signals/sources",
      ...multipartBody(
        { name: "Test import", mapping: JSON.stringify(mapping) },
        { name: "file", filename: "a.csv", data: CSV },
      ),
    });
    expect(imp.statusCode).toBe(201);
    expect(imp.json().ignored_columns.map((c: { column: string }) => c.column)).toEqual(["Notes"]);
  });

  it("says which grouping method the clusters used", async () => {
    const res = await t.request("editor", "GET", "/api/signals/clusters");
    expect(res.statusCode).toBe(200);
    expect(["embeddings", "text"]).toContain(res.json().mode);
  });
});

describe("setup status steps", () => {
  it("gives key, required, done and a hint for each step, and keeps the booleans", async () => {
    const res = await t.request("editor", "GET", "/api/site/setup-status");
    const body = res.json();
    expect(typeof body.profile_filled).toBe("boolean");
    const keys = body.steps.map((s: { key: string }) => s.key);
    expect(keys).toEqual([
      "profile",
      "model",
      "audience",
      "wordpress",
      "brief",
      "embeddings",
      "images",
      "performance",
      "limit",
    ]);
    const wp = body.steps.find((s: { key: string }) => s.key === "wordpress");
    expect(wp).toEqual({
      key: "wordpress",
      required: true,
      done: false,
      hint: "WordPress is not connected.",
    });
    const limit = body.steps.find((s: { key: string }) => s.key === "limit");
    expect(limit).toMatchObject({ required: false, done: false });
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null, monthly_tokens: 1000 });
    const after = (await t.request("editor", "GET", "/api/site/setup-status")).json();
    expect(after.steps.find((s: { key: string }) => s.key === "limit")).toMatchObject({
      done: true,
      hint: null,
    });
  });
});

describe("safe network causes", () => {
  it("names the cause of a failed connection and nothing else", () => {
    expect(
      networkCause({ code: "ECONNREFUSED", message: "connect ECONNREFUSED 10.0.0.1:80" }),
    ).toBe("connection refused");
    expect(networkCause({ code: "ENOTFOUND" })).toBe("host name not found (DNS failure)");
    expect(networkCause({ errors: [{ code: "ETIMEDOUT" }] })).toBe("connection timed out");
    expect(networkCause(new Error("secret detail"))).toBeNull();
  });
});
