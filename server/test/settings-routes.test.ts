import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { providerCredentials } from "../src/db/schema.js";
import { registerSettingsRoutes } from "../src/http/routes/settings.js";
import { createLlm } from "../src/llm/client.js";
import { createTestDb } from "./db.js";
import { fakeAdapters, insertSite, testConfig } from "./llm-helpers.js";

const ENV_KEY = "sk-env-openai-key-4444";
const NEW_KEY = "sk-ant-settings-key-5555";

let t: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
let siteId: string;
let fakes: ReturnType<typeof fakeAdapters>;
const bodies: string[] = [];

function guard(role: "user" | "admin") {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const who = req.headers["x-test-role"];
    if (!who) return reply.code(401).send({ error: "unauthenticated" });
    if (role === "admin" && who !== "admin") return reply.code(403).send({ error: "forbidden" });
  };
}

async function call(
  method: "GET" | "PUT" | "POST" | "DELETE",
  url: string,
  payload?: unknown,
  role = "admin",
) {
  const res = await app.inject({
    method,
    url,
    headers: role ? { "x-test-role": role } : {},
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
  bodies.push(res.body);
  return res;
}

beforeAll(async () => {
  t = await createTestDb();
  siteId = await insertSite(t.db);
  fakes = fakeAdapters();
  app = Fastify({ logger: false });
  registerSettingsRoutes(app, {
    db: t.db,
    config: testConfig(t.url, { OPENAI_API_KEY: ENV_KEY }),
    guards: { requireUser: guard("user"), requireAdmin: guard("admin") },
    getSiteId: async () => siteId,
    adapters: fakes.adapters,
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await t.cleanup();
});

describe("settings routes", () => {
  it("are admin-only", async () => {
    const urls: [string, string][] = [
      ["GET", "/api/settings/providers"],
      ["PUT", "/api/settings/providers/anthropic"],
      ["DELETE", "/api/settings/providers/anthropic"],
      ["POST", "/api/settings/providers/anthropic/test"],
      ["GET", "/api/settings/providers/anthropic/models"],
      ["GET", "/api/settings/models"],
      ["PUT", "/api/settings/models/writing"],
      ["DELETE", "/api/settings/models/writing"],
      ["GET", "/api/settings/pricing"],
      ["PUT", "/api/settings/pricing"],
      ["GET", "/api/usage"],
    ];
    for (const [method, url] of urls) {
      const asEditor = await call(
        method as "GET",
        url,
        method === "GET" ? undefined : {},
        "editor",
      );
      expect(asEditor.statusCode, `${method} ${url}`).toBe(403);
      const anon = await call(method as "GET", url, method === "GET" ? undefined : {}, "");
      expect(anon.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("lists providers with key source and last4", async () => {
    const res = await call("GET", "/api/settings/providers");
    expect(res.statusCode).toBe(200);
    const { providers } = res.json() as {
      providers: { provider: string; implemented: boolean; key: unknown }[];
    };
    expect(providers.map((p) => p.provider)).toEqual(["anthropic", "openai", "google"]);
    expect(providers[0]?.key).toEqual({
      present: false,
      source: null,
      last4: null,
      updated_at: null,
      problem: null,
    });
    expect(providers[1]?.key).toMatchObject({ present: true, source: "env", last4: "4444" });
    expect(providers[2]?.implemented).toBe(true);
  });

  it("tests a key before saving and rejects with the safe reason", async () => {
    fakes.anthropic.setKeyTest({ ok: false, reason: "Anthropic rejected the API key." });
    const res = await call("PUT", "/api/settings/providers/anthropic", { key: `  ${NEW_KEY}  ` });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "key_test_failed",
      message: "Anthropic rejected the API key.",
    });
    expect(await t.db.select().from(providerCredentials)).toHaveLength(0);

    const short = await call("PUT", "/api/settings/providers/anthropic", { key: "abc" });
    expect(short.statusCode).toBe(400);
    const unknown = await call("PUT", "/api/settings/providers/fake", { key: NEW_KEY });
    expect(unknown.statusCode).toBe(400);
  });

  it("stores a key (trimmed), with skip_test or a passing test", async () => {
    const skipped = await call("PUT", "/api/settings/providers/anthropic?skip_test=true", {
      key: NEW_KEY,
    });
    expect(skipped.statusCode).toBe(200);
    fakes.anthropic.setKeyTest({ ok: true });
    const res = await call("PUT", "/api/settings/providers/anthropic", { key: `  ${NEW_KEY}\n` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      provider: "anthropic",
      key: { source: "settings", last4: "5555" },
    });
    const rows = await t.db.select().from(providerCredentials);
    expect(rows).toHaveLength(1);
    bodies.push(rows[0]?.ciphertext ?? "");

    const test = await call("POST", "/api/settings/providers/anthropic/test");
    expect(test.json()).toEqual({ source: "settings", ok: true });
    const models = await call("GET", "/api/settings/providers/anthropic/models");
    expect(models.json()).toEqual({ models: [{ id: "fake-model", name: "Fake model" }] });
    const google = await call("GET", "/api/settings/providers/google/models");
    // Google is built (image only); with no Google key saved the model list is not found.
    expect(google.statusCode).toBe(404);
  });

  it("describes roles, validates capability when setting, and resets to default", async () => {
    const list = await call("GET", "/api/settings/models");
    const roles = (
      list.json() as {
        roles: {
          role: string;
          source: string;
          provider: string | null;
          available_providers: string[];
        }[];
      }
    ).roles;
    const writing = roles.find((r) => r.role === "writing");
    expect(writing).toMatchObject({ source: "default", provider: "anthropic" });
    expect(roles.find((r) => r.role === "embeddings")?.available_providers).toEqual(["openai"]);

    const bad = await call("PUT", "/api/settings/models/embeddings", {
      provider: "anthropic",
      model: "m",
      enabled: true,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: "capability_missing" });

    const ok = await call("PUT", "/api/settings/models/writing", {
      provider: "openai",
      model: "picked-model",
      enabled: false,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      role: {
        role: "writing",
        provider: "openai",
        model: "picked-model",
        enabled: false,
        source: "settings",
      },
    });
    expect((ok.json() as { role: { problem: string } }).role.problem).toContain("switched off");

    const del = await call("DELETE", "/api/settings/models/writing");
    expect(del.statusCode).toBe(204);
    const after = (await call("GET", "/api/settings/models")).json() as {
      roles: { role: string; source: string }[];
    };
    expect(after.roles.find((r) => r.role === "writing")?.source).toBe("default");
  });

  it("reads and writes registered generic settings only", async () => {
    expect((await call("GET", "/api/settings/outline_review")).json()).toEqual({
      key: "outline_review",
      value: { enabled: false },
    });
    const put = await call("PUT", "/api/settings/outline_review", { value: { enabled: true } });
    expect(put.json()).toEqual({ key: "outline_review", value: { enabled: true } });
    const bad = await call("PUT", "/api/settings/usage_limit", { value: { monthly_usd: "a lot" } });
    expect(bad.statusCode).toBe(400);
    expect((await call("GET", "/api/settings/nope")).statusCode).toBe(404);
    expect((await call("PUT", "/api/settings/nope", { value: 1 })).statusCode).toBe(404);
  });

  it("reports usage grouped by role and model, with unknown-cost counts", async () => {
    await call("PUT", "/api/settings/pricing", {
      value: { "fake-priced": { input_per_mtok: 1, output_per_mtok: 1 } },
    });
    const llm = createLlm({
      db: t.db,
      config: testConfig(t.url, { OPENAI_API_KEY: ENV_KEY }),
      siteId,
      adapters: fakes.adapters,
    });
    await call("PUT", "/api/settings/models/fast", {
      provider: "anthropic",
      model: "fake-priced",
      enabled: true,
    });
    await llm.generateText({ role: "fast", messages: [{ role: "user", content: "a" }] });
    await llm.generateText({ role: "fast", messages: [{ role: "user", content: "b" }] });
    await llm.embed({ texts: ["x"] });

    const res = await call("GET", "/api/usage");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      groups: {
        role: string;
        model: string;
        calls: number;
        cost_usd: number;
        unknown_cost_calls: number;
      }[];
      totals: { calls: number; input_tokens: number; unknown_cost_calls: number; cost_usd: number };
    };
    expect(body.groups.find((g) => g.role === "fast")).toMatchObject({
      model: "fake-priced",
      calls: 2,
      unknown_cost_calls: 0,
      cost_usd: 0.00003,
    });
    expect(body.totals).toMatchObject({ calls: 3, input_tokens: 30, unknown_cost_calls: 1 });

    const future = await call(
      "GET",
      `/api/usage?from=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`,
    );
    expect((future.json() as { totals: { calls: number } }).totals.calls).toBe(0);
    expect((await call("GET", "/api/usage?from=notadate")).statusCode).toBe(400);
  });

  it("deletes a Settings key", async () => {
    expect((await call("DELETE", "/api/settings/providers/anthropic")).statusCode).toBe(204);
    expect((await call("DELETE", "/api/settings/providers/anthropic")).statusCode).toBe(404);
  });

  it("never returned a key or ciphertext in any response body", () => {
    const ciphertexts = bodies.filter((b) => b.startsWith("v1."));
    const responses = bodies.filter((b) => !b.startsWith("v1."));
    expect(responses.length).toBeGreaterThan(20);
    for (const b of responses) {
      expect(b).not.toContain(NEW_KEY);
      expect(b).not.toContain(ENV_KEY);
      for (const c of ciphertexts) expect(b).not.toContain(c);
      expect(b).not.toContain("ciphertext");
    }
  });
});
