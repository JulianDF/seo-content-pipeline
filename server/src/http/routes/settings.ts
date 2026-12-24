import { PROVIDERS } from "@scp/shared";
import { and, count, eq, gte, isNull, lt, sql, sum } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { llmCalls } from "../../db/schema.js";
import { recordEvent } from "../../lib/events.js";
import { invalidRequest } from "../../lib/validation.js";
import { CapabilityError, LlmError, StoredKeyUnreadableError } from "../../llm/errors.js";
import { defaultAdapters } from "../../llm/registry.js";
import { clearRole, describeRoles, setRole } from "../../llm/roles.js";
import type { AdapterMap } from "../../llm/types.js";
import { unpricedNote } from "../../llm/usage-limit.js";
import { deleteKey, listKeys, resolveKey, storeKey } from "../../settings/credentials.js";
import {
  providerParamsSchema,
  putKeyBodySchema,
  putKeyQuerySchema,
  putModelRoleBodySchema,
  putSettingBodySchema,
  roleParamsSchema,
  settingKeyParamsSchema,
  USAGE_MAX_DAYS,
  usageQuerySchema,
} from "../../settings/schemas.js";
import { getSetting, InvalidSettingError, isSettingKey, setSetting } from "../../settings/store.js";

export type SettingsRouteDeps = {
  db: Db;
  config: Config;
  guards: { requireUser: preHandlerAsyncHookHandler; requireAdmin: preHandlerAsyncHookHandler };
  getSiteId: (db: Db) => Promise<string>;
  /** Replace the real provider adapters (tests). */
  adapters?: AdapterMap;
  /** Time limit for key tests and model listing. Default 15 seconds. */
  providerTimeoutMs?: number;
};

const PROVIDER_TIMEOUT_MS = 15_000;

class ProviderTimeoutError extends Error {}

/** Runs a provider call with an abort signal and a hard time limit, even if it ignores the signal. */
async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ProviderTimeoutError());
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

const timeoutReason = (ms: number) =>
  `The provider did not answer within ${Math.round(ms / 1000)} seconds (timed out). Try again later.`;

/** Settings API. Every route is admin-only. No response contains a key or ciphertext. */
export function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRouteDeps): void {
  const { db, config, guards, getSiteId } = deps;
  const adapters = deps.adapters ?? defaultAdapters();
  const credDeps = { db, config };
  const roleDeps = { db, config, adapters };
  const admin = { preHandler: guards.requireAdmin };
  const invalid = { error: "invalid_request" } as const;
  const timeoutMs = deps.providerTimeoutMs ?? PROVIDER_TIMEOUT_MS;

  /** Audit log entry: what was changed and by whom, never the key or the value. */
  const audit = (
    req: FastifyRequest,
    siteId: string,
    type: string,
    data: Record<string, string | boolean>,
  ) => recordEvent(db, { siteId, type, actorUserId: req.user?.id ?? null, data });

  /** testKey with the time limit; a timeout is reported as a failed test, never thrown. */
  const testKeyLimited = async (provider: (typeof PROVIDERS)[number], key: string) => {
    try {
      return await withTimeout(timeoutMs, (signal) => adapters[provider].testKey(key, signal));
    } catch (err) {
      if (err instanceof ProviderTimeoutError) {
        return { ok: false, reason: timeoutReason(timeoutMs) } as const;
      }
      throw err;
    }
  };

  app.get("/api/settings/providers", admin, async () => {
    const siteId = await getSiteId(db);
    const keys = await listKeys(credDeps, siteId);
    return {
      providers: PROVIDERS.map((provider) => {
        const a = adapters[provider];
        const k = keys.find((x) => x.provider === provider);
        return {
          provider,
          implemented: a.implemented,
          capabilities: a.capabilities,
          key: k
            ? {
                present: true,
                source: k.source,
                last4: k.last4,
                updated_at: k.updated_at,
                problem: k.problem,
              }
            : { present: false, source: null, last4: null, updated_at: null, problem: null },
        };
      }),
    };
  });

  app.put("/api/settings/providers/:provider", admin, async (req, reply) => {
    const params = providerParamsSchema.safeParse(req.params);
    const query = putKeyQuerySchema.safeParse(req.query);
    if (!params.success || !query.success)
      return reply.code(400).send(invalidRequest(params, query));
    const body = putKeyBodySchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "invalid_key",
        message: `The key ${body.error.issues[0]?.message ?? "is invalid"}.`,
      });
    }
    const { provider } = params.data;
    if (query.data.skip_test !== "true") {
      const test = await testKeyLimited(provider, body.data.key);
      if (!test.ok) return reply.code(400).send({ error: "key_test_failed", message: test.reason });
    }
    const siteId = await getSiteId(db);
    await storeKey(credDeps, siteId, provider, body.data.key);
    await audit(req, siteId, "settings.provider_key_saved", {
      provider,
      tested: query.data.skip_test !== "true",
    });
    const summary = (await listKeys(credDeps, siteId)).find((k) => k.provider === provider);
    return { provider, key: summary ?? null };
  });

  app.delete("/api/settings/providers/:provider", admin, async (req, reply) => {
    const params = providerParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(400).send(invalidRequest(params));
    const siteId = await getSiteId(db);
    const removed = await deleteKey(credDeps, siteId, params.data.provider);
    if (!removed) return reply.code(404).send({ error: "not_found" });
    await audit(req, siteId, "settings.provider_key_removed", { provider: params.data.provider });
    return reply.code(204).send();
  });

  app.post("/api/settings/providers/:provider/test", admin, async (req, reply) => {
    const params = providerParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(400).send(invalidRequest(params));
    try {
      const key = await resolveKey(credDeps, await getSiteId(db), params.data.provider);
      if (!key) return reply.code(404).send({ error: "no_key", message: "No key is set." });
      const result = await testKeyLimited(params.data.provider, key.key);
      return { source: key.source, ...result };
    } catch (err) {
      if (err instanceof StoredKeyUnreadableError) {
        return reply.code(409).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get("/api/settings/providers/:provider/models", admin, async (req, reply) => {
    const params = providerParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(400).send(invalidRequest(params));
    const adapter = adapters[params.data.provider];
    if (!adapter.implemented) {
      return reply
        .code(409)
        .send({ error: "not_implemented", message: "This provider is not built yet." });
    }
    try {
      const key = await resolveKey(credDeps, await getSiteId(db), params.data.provider);
      if (!key) return reply.code(404).send({ error: "no_key", message: "No key is set." });
      return {
        models: await withTimeout(timeoutMs, (signal) => adapter.listModels(key.key, signal)),
      };
    } catch (err) {
      if (err instanceof ProviderTimeoutError) {
        return reply.code(504).send({ error: "timeout", message: timeoutReason(timeoutMs) });
      }
      if (err instanceof StoredKeyUnreadableError) {
        return reply.code(409).send({ error: err.code, message: err.message });
      }
      if (err instanceof LlmError) {
        return reply.code(502).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get("/api/settings/models", admin, async () => {
    return { roles: await describeRoles(roleDeps, await getSiteId(db)) };
  });

  app.put("/api/settings/models/:role", admin, async (req, reply) => {
    const params = roleParamsSchema.safeParse(req.params);
    const body = putModelRoleBodySchema.safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send(invalidRequest(params, body));
    const siteId = await getSiteId(db);
    try {
      await setRole(roleDeps, siteId, params.data.role, body.data);
    } catch (err) {
      if (err instanceof CapabilityError) {
        return reply.code(400).send({ error: err.code, message: err.message });
      }
      throw err;
    }
    await audit(req, siteId, "settings.model_role_saved", { role: params.data.role });
    const roles = await describeRoles(roleDeps, siteId);
    return { role: roles.find((r) => r.role === params.data.role) };
  });

  app.delete("/api/settings/models/:role", admin, async (req, reply) => {
    const params = roleParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(400).send(invalidRequest(params));
    const siteId = await getSiteId(db);
    await clearRole(roleDeps, siteId, params.data.role);
    await audit(req, siteId, "settings.model_role_reset", { role: params.data.role });
    return reply.code(204).send();
  });

  app.get("/api/usage", admin, async (req, reply) => {
    const query = usageQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send(invalidRequest(query));
    const siteId = await getSiteId(db);
    if (query.data.group === "day") {
      const DAY = 86_400_000;
      const startOfDay = (d: Date) => Math.floor(d.getTime() / DAY) * DAY;
      const now = new Date();
      // `to` is exclusive, like the ungrouped form. Default: the last 30 UTC days including today.
      const toMs = query.data.to ? query.data.to.getTime() : startOfDay(now) + DAY;
      const fromMs = query.data.from ? query.data.from.getTime() : toMs - 30 * DAY;
      const first = startOfDay(new Date(fromMs));
      const last = Math.ceil(toMs / DAY) * DAY; // exclusive
      if (last <= first) return reply.code(400).send(invalid);
      if ((last - first) / DAY > USAGE_MAX_DAYS) {
        return reply.code(400).send({ error: "range_too_large", max_days: USAGE_MAX_DAYS });
      }
      const dayExpr = sql<string>`to_char(date_trunc('day', ${llmCalls.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
      const dayRows = await db
        .select({
          day: dayExpr,
          calls: count(),
          input_tokens: sum(llmCalls.inputTokens).mapWith(Number),
          output_tokens: sum(llmCalls.outputTokens).mapWith(Number),
          cached_input_tokens: sum(llmCalls.cachedInputTokens).mapWith(Number),
          cost_usd: sum(llmCalls.costUsd).mapWith(Number),
        })
        .from(llmCalls)
        .where(
          and(
            eq(llmCalls.siteId, siteId),
            gte(llmCalls.createdAt, new Date(first)),
            lt(llmCalls.createdAt, new Date(last)),
          ),
        )
        .groupBy(dayExpr);
      const byDay = new Map(dayRows.map((r) => [r.day, r]));
      const days = [];
      for (let t = first; t < last; t += DAY) {
        const key = new Date(t).toISOString().slice(0, 10);
        const r = byDay.get(key);
        days.push({
          day: key,
          calls: r?.calls ?? 0,
          input_tokens: r?.input_tokens ?? 0,
          output_tokens: r?.output_tokens ?? 0,
          cached_input_tokens: r?.cached_input_tokens ?? 0,
          cost_usd: Number((r?.cost_usd ?? 0).toFixed(6)),
        });
      }
      return {
        from: new Date(first).toISOString(),
        to: new Date(last).toISOString(),
        days,
      };
    }
    const conds = [eq(llmCalls.siteId, siteId)];
    if (query.data.from) conds.push(gte(llmCalls.createdAt, query.data.from));
    if (query.data.to) conds.push(lt(llmCalls.createdAt, query.data.to));
    const where = and(...conds);
    const rows = await db
      .select({
        role: llmCalls.role,
        model: llmCalls.model,
        calls: count(),
        errors: sql<number>`count(*) filter (where ${llmCalls.status} = 'error')`.mapWith(Number),
        input_tokens: sum(llmCalls.inputTokens).mapWith(Number),
        output_tokens: sum(llmCalls.outputTokens).mapWith(Number),
        cached_input_tokens: sum(llmCalls.cachedInputTokens).mapWith(Number),
        cost_usd: sum(llmCalls.costUsd).mapWith(Number),
        unknown_cost_calls:
          sql<number>`count(*) filter (where ${llmCalls.costUsd} is null)`.mapWith(Number),
      })
      .from(llmCalls)
      .where(where)
      .groupBy(llmCalls.role, llmCalls.model)
      .orderBy(llmCalls.role, llmCalls.model);
    const [unknown] = await db
      .select({ n: count() })
      .from(llmCalls)
      .where(and(where, isNull(llmCalls.costUsd)));
    const groups = rows.map((r) => ({
      ...r,
      input_tokens: r.input_tokens ?? 0,
      output_tokens: r.output_tokens ?? 0,
      cached_input_tokens: r.cached_input_tokens ?? 0,
      cost_usd: r.cost_usd ?? 0,
    }));
    const total = (
      k: "calls" | "input_tokens" | "output_tokens" | "cached_input_tokens" | "cost_usd",
    ) => groups.reduce((acc, g) => acc + g[k], 0);
    const unpriced = [
      ...new Set(groups.filter((g) => g.unknown_cost_calls > 0).map((g) => g.model)),
    ];
    return {
      from: query.data.from?.toISOString() ?? null,
      to: query.data.to?.toISOString() ?? null,
      groups,
      /** Models with calls that carry no cost because no price is entered for them. */
      unpriced_models: unpriced,
      cost_note: unpricedNote(unpriced),
      totals: {
        calls: total("calls"),
        input_tokens: total("input_tokens"),
        output_tokens: total("output_tokens"),
        cached_input_tokens: total("cached_input_tokens"),
        cost_usd: Number(total("cost_usd").toFixed(6)),
        unknown_cost_calls: unknown?.n ?? 0,
      },
    };
  });

  // Generic registered keys. Static routes above take precedence over this parametric one.
  app.get("/api/settings/:key", admin, async (req, reply) => {
    const params = settingKeyParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(400).send(invalidRequest(params));
    const key = params.data.key;
    if (!isSettingKey(key)) return reply.code(404).send({ error: "unknown_setting" });
    return { key, value: await getSetting(db, await getSiteId(db), key) };
  });

  app.put("/api/settings/:key", admin, async (req, reply) => {
    const params = settingKeyParamsSchema.safeParse(req.params);
    const body = putSettingBodySchema.safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send(invalidRequest(params, body));
    const key = params.data.key;
    if (!isSettingKey(key)) return reply.code(404).send({ error: "unknown_setting" });
    try {
      const siteId = await getSiteId(db);
      const value = await setSetting(db, siteId, key, body.data.value);
      await audit(req, siteId, "settings.setting_saved", { key });
      return { key, value };
    } catch (err) {
      if (err instanceof InvalidSettingError) {
        return reply.code(400).send({ error: "invalid_setting", issues: err.issues });
      }
      throw err;
    }
  });
}
