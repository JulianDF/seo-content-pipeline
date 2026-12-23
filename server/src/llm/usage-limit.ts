import { and, eq, gte, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { llmCalls } from "../db/schema.js";
import { getSetting } from "../settings/store.js";
import { UsageLimitError } from "./errors.js";

const CACHE_TTL_MS = 30_000;

type Cached = { at: number; month: number; spent: number; tokens: number };
const cache = new Map<string, Cached>();

/** First instant of the UTC calendar month containing `now`. */
export function utcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Drops the cached month total of a site, or of every site. */
export function invalidateSpendCache(siteId?: string): void {
  if (siteId === undefined) cache.clear();
  else cache.delete(siteId);
}

/** Money and tokens of the current UTC month. Cached for 30 seconds per site. */
async function monthTotals(
  db: Db,
  siteId: string,
  now: Date,
): Promise<{ spent: number; tokens: number }> {
  const month = utcMonthStart(now).getTime();
  const hit = cache.get(siteId);
  if (hit && hit.month === month && Date.now() - hit.at < CACHE_TTL_MS) return hit;
  const [row] = await db
    .select({
      total: sql<string | null>`sum(${llmCalls.costUsd})`,
      tokens: sql<
        string | null
      >`sum(coalesce(${llmCalls.inputTokens}, 0) + coalesce(${llmCalls.outputTokens}, 0))`,
    })
    .from(llmCalls)
    .where(and(eq(llmCalls.siteId, siteId), gte(llmCalls.createdAt, new Date(month))));
  const entry = {
    at: Date.now(),
    month,
    spent: Number(row?.total ?? 0),
    tokens: Number(row?.tokens ?? 0),
  };
  cache.set(siteId, entry);
  return entry;
}

/** The recorded cost of the current UTC month (calls without a known cost count as 0). */
export async function monthSpendUsd(
  db: Db,
  siteId: string,
  now: Date = new Date(),
): Promise<number> {
  return (await monthTotals(db, siteId, now)).spent;
}

/** Input plus output tokens of every role in the current UTC month. */
export async function monthTokens(db: Db, siteId: string, now: Date = new Date()): Promise<number> {
  return (await monthTotals(db, siteId, now)).tokens;
}

/** Calls of the current UTC month whose cost is unknown. Not cached. */
export async function unknownCostCalls(
  db: Db,
  siteId: string,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(llmCalls)
    .where(
      and(
        eq(llmCalls.siteId, siteId),
        gte(llmCalls.createdAt, utcMonthStart(now)),
        isNull(llmCalls.costUsd),
      ),
    );
  return row?.n ?? 0;
}

/** Models used in the current UTC month, with the number of calls and whether they have a price. */
export async function modelsInUse(
  db: Db,
  siteId: string,
  now: Date = new Date(),
): Promise<{ model: string; calls: number; priced: boolean }[]> {
  const rows = await db
    .select({ model: llmCalls.model, calls: sql<number>`count(*)`.mapWith(Number) })
    .from(llmCalls)
    .where(and(eq(llmCalls.siteId, siteId), gte(llmCalls.createdAt, utcMonthStart(now))))
    .groupBy(llmCalls.model)
    .orderBy(llmCalls.model);
  const pricing = await getSetting(db, siteId, "pricing");
  return rows.map((r) => ({ ...r, priced: pricing[r.model] !== undefined }));
}

/** The error to raise when a limit is already reached, or null. Money limit first, then tokens. */
export async function reachedLimit(db: Db, siteId: string): Promise<UsageLimitError | null> {
  const limit = await getSetting(db, siteId, "usage_limit");
  const moneyLimit = limit.monthly_usd;
  const tokenLimit = limit.monthly_tokens ?? null;
  if (moneyLimit === null && tokenLimit === null) return null;
  const totals = await monthTotals(db, siteId, new Date());
  if (moneyLimit !== null && totals.spent >= moneyLimit) return new UsageLimitError(moneyLimit);
  if (tokenLimit !== null && totals.tokens >= tokenLimit) {
    return new UsageLimitError(tokenLimit, "tokens");
  }
  return null;
}

/** Throws UsageLimitError when a monthly limit (money or tokens) is set and has been reached. */
export async function assertUnderUsageLimit(db: Db, siteId: string): Promise<void> {
  const err = await reachedLimit(db, siteId);
  if (err) throw err;
}

export const UNPRICED_WARNING =
  "The spending limit does not count calls to these models until you enter their prices";

/**
 * Says which models have no price entered, so their calls carry no cost. Costs come only from
 * prices a person enters (Settings, Models, Prices); the app has no default prices.
 */
export function unpricedNote(models: readonly string[]): string | null {
  if (models.length === 0) return null;
  const list = [...new Set(models)].sort().join(", ");
  return `No price entered for ${models.length === 1 ? "model" : "models"} ${list}, so ${models.length === 1 ? "its" : "their"} calls show no cost. Enter prices in Settings, Models, Prices.`;
}

export async function usageLimitStatus(db: Db, siteId: string) {
  const limit = await getSetting(db, siteId, "usage_limit");
  const now = new Date();
  invalidateSpendCache(siteId);
  const totals = await monthTotals(db, siteId, now);
  const moneyLimit = limit.monthly_usd;
  const tokenLimit = limit.monthly_tokens ?? null;
  const models = await modelsInUse(db, siteId, now);
  const unpriced = models.filter((m) => !m.priced).map((m) => m.model);
  const moneyReached = moneyLimit !== null && totals.spent >= moneyLimit;
  const tokensReached = tokenLimit !== null && totals.tokens >= tokenLimit;
  return {
    // Flat fields, kept for existing clients. `reached` is true when either limit is reached.
    monthly_usd: moneyLimit,
    spent_usd: totals.spent,
    unknown_cost_calls: await unknownCostCalls(db, siteId, now),
    reached: moneyReached || tokensReached,
    monthly_tokens: tokenLimit,
    tokens_used: totals.tokens,
    // The same, per limit.
    money: { value: moneyLimit, used: totals.spent, reached: moneyReached },
    tokens: { value: tokenLimit, used: totals.tokens, reached: tokensReached },
    models_in_use: models,
    unpriced_models: unpriced,
    /** Set whenever a model in use this month has no price, with or without a limit. */
    cost_note: unpricedNote(unpriced),
    warning:
      moneyLimit !== null && unpriced.length > 0
        ? `${UNPRICED_WARNING}: ${unpriced.join(", ")}.`
        : null,
  };
}
