import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerErrorHandler } from "../src/http/error-handler.js";
import { registerSettingsRoutes } from "../src/http/routes/settings.js";
import { StoredKeyUnreadableError } from "../src/llm/errors.js";
import { resolveRole } from "../src/llm/roles.js";
import type { AdapterMap, ProviderAdapter } from "../src/llm/types.js";
import { storeKey } from "../src/settings/credentials.js";
import { createTestDb } from "./db.js";
import { fakeAdapters, insertSite, testConfig } from "./llm-helpers.js";

let t: Awaited<ReturnType<typeof createTestDb>>;
let siteId: string;
beforeAll(async () => {
  t = await createTestDb();
  siteId = await insertSite(t.db);
});
afterAll(async () => {
  await t.cleanup();
});

const allow = async (_req: FastifyRequest, _reply: FastifyReply) => undefined;

async function makeApp(
  adapters: AdapterMap,
  extra: { providerTimeoutMs?: number; appSecret?: string } = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  registerErrorHandler(app);
  const config = testConfig(t.url);
  registerSettingsRoutes(app, {
    db: t.db,
    config: extra.appSecret ? { ...config, appSecret: extra.appSecret } : config,
    guards: { requireUser: allow, requireAdmin: allow },
    getSiteId: async () => siteId,
    adapters,
    ...(extra.providerTimeoutMs ? { providerTimeoutMs: extra.providerTimeoutMs } : {}),
  });
  await app.ready();
  return app;
}

describe("a stored key that cannot be decrypted", () => {
  it("is reported as a problem instead of a 500, and throws a typed error for real calls", async () => {
    // Stored under the original APP_SECRET, read under a different one.
    await storeKey(
      { db: t.db, config: testConfig(t.url) },
      siteId,
      "anthropic",
      "sk-ant-old-secret-1234",
    );
    const { adapters } = fakeAdapters();
    const app = await makeApp(adapters, { appSecret: "q".repeat(40) });
    const message = "The stored key for Anthropic cannot be read. Enter it again in Settings.";

    const providers = await app.inject({ method: "GET", url: "/api/settings/providers" });
    expect(providers.statusCode).toBe(200);
    const anthropic = providers
      .json()
      .providers.find((p: { provider: string }) => p.provider === "anthropic");
    expect(anthropic.key).toMatchObject({ present: true, problem: message });

    const models = await app.inject({ method: "GET", url: "/api/settings/models" });
    expect(models.statusCode).toBe(200);
    const roles = models.json().roles as { provider: string | null; problem: string | null }[];
    expect(roles.some((r) => r.problem === message)).toBe(true);

    for (const url of ["/api/settings/providers/anthropic/models"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe(message);
    }
    const test = await app.inject({
      method: "POST",
      url: "/api/settings/providers/anthropic/test",
    });
    expect(test.statusCode).toBe(409);

    const deps = {
      db: t.db,
      config: { ...testConfig(t.url), appSecret: "q".repeat(40) },
      adapters,
    };
    await expect(resolveRole(deps, siteId, "writing")).rejects.toBeInstanceOf(
      StoredKeyUnreadableError,
    );
    await app.close();
  });
});

describe("provider call time limit", () => {
  const hanging = (base: ProviderAdapter): ProviderAdapter => ({
    ...base,
    testKey: () => new Promise(() => undefined),
    listModels: () => new Promise(() => undefined),
  });

  it("reports a timed out key test and model listing", async () => {
    const fakes = fakeAdapters();
    const adapters: AdapterMap = { ...fakes.adapters, openai: hanging(fakes.openai) };
    const app = await makeApp(adapters, { providerTimeoutMs: 60 });

    const put = await app.inject({
      method: "PUT",
      url: "/api/settings/providers/openai",
      payload: { key: "sk-openai-new-key-9999" },
    });
    expect(put.statusCode).toBe(400);
    expect(put.json().error).toBe("key_test_failed");
    expect(put.json().message).toContain("timed out");

    await app.inject({
      method: "PUT",
      url: "/api/settings/providers/openai?skip_test=true",
      payload: { key: "sk-openai-new-key-9999" },
    });
    const test = await app.inject({ method: "POST", url: "/api/settings/providers/openai/test" });
    expect(test.json()).toMatchObject({ ok: false });
    expect(test.json().reason).toContain("timed out");

    const models = await app.inject({
      method: "GET",
      url: "/api/settings/providers/openai/models",
    });
    expect(models.statusCode).toBe(504);
    expect(models.json().error).toBe("timeout");
    await app.close();
  });
});
