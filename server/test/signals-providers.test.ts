import { DEFAULT_SIGNALS_SETTINGS } from "@scp/shared/signals";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settings } from "../src/db/schema.js";
import type { RawRequest, RawResponse } from "../src/lib/fetch.js";
import {
  autocompleteProvider,
  CACHE_KEY,
  CACHE_TTL_MS,
} from "../src/modules/signals/autocomplete.js";
import { modelProvider, uniqueTerms } from "../src/modules/signals/providers.js";
import { getSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

function fakeNetwork(answer: (url: URL) => { status?: number; body: string }) {
  const urls: URL[] = [];
  const request = async (req: RawRequest): Promise<RawResponse> => {
    urls.push(req.url);
    const a = answer(req.url);
    return {
      status: a.status ?? 200,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: (async function* () {
        yield Buffer.from(a.body);
      })(),
      destroy() {},
    };
  };
  const resolver = async () => [{ address: "93.184.216.34", family: 4 as const }];
  return { urls, fetchOptions: { request, resolver } };
}

const base = () => ({
  db: t.db,
  siteId: t.siteId,
  llm: t.ctx.llm({ siteId: t.siteId }),
  language: "en",
});

describe("signals settings", () => {
  it("registers signals_settings with autocomplete off by default", async () => {
    expect(await getSetting(t.db, t.siteId, "signals_settings")).toEqual(DEFAULT_SIGNALS_SETTINGS);
    expect(DEFAULT_SIGNALS_SETTINGS.autocomplete_enabled).toBe(false);
  });

  it("validates updates and keeps the autocomplete cache out of the settings API", async () => {
    const ok = await t.request("admin", "PUT", "/api/settings/signals_settings", {
      value: { ...DEFAULT_SIGNALS_SETTINGS, max_terms_for_clustering: 100 },
    });
    expect(ok.statusCode).toBe(200);
    const bad = await t.request("admin", "PUT", "/api/settings/signals_settings", {
      value: { ...DEFAULT_SIGNALS_SETTINGS, weights: { source_weight: 0, volume: 0, breadth: 0 } },
    });
    expect(bad.statusCode).toBe(400);
    const cache = await t.request("admin", "PUT", `/api/settings/${CACHE_KEY}`, { value: {} });
    expect(cache.statusCode).toBeGreaterThanOrEqual(400);
  });
});

describe("autocomplete provider", () => {
  it("fetches suggestions through the public fetch guard and caches them for 7 days", async () => {
    const net = fakeNetwork((u) => ({
      body: JSON.stringify([
        u.searchParams.get("q"),
        [`${u.searchParams.get("q")} tips`, "how to yoga at home?"],
      ]),
    }));
    const ctx = { ...base(), fetchOptions: net.fetchOptions, now: () => 1_000_000 };
    const first = await autocompleteProvider.expand(["yoga"], ctx);
    expect(net.urls.length).toBe(4);
    expect(net.urls[0]?.hostname).toBe("suggestqueries.google.com");
    expect(first.some((x) => x.term === "yoga tips" && x.kind === "keyword")).toBe(true);
    expect(first.some((x) => x.term === "how to yoga at home?" && x.kind === "question")).toBe(
      true,
    );
    expect(first.every((x) => x.provider === "autocomplete" && x.weight <= 0.7)).toBe(true);

    await autocompleteProvider.expand(["yoga"], {
      ...ctx,
      now: () => 1_000_000 + CACHE_TTL_MS - 1,
    });
    expect(net.urls.length).toBe(4);

    await autocompleteProvider.expand(["yoga"], {
      ...ctx,
      now: () => 1_000_000 + CACHE_TTL_MS + 1,
    });
    expect(net.urls.length).toBe(8);

    const [row] = await t.db
      .select()
      .from(settings)
      .where(and(eq(settings.siteId, t.siteId), eq(settings.key, CACHE_KEY)));
    expect(row).toBeDefined();
  });

  it("fails with a clear message when the endpoint misbehaves", async () => {
    const net = fakeNetwork(() => ({ status: 429, body: "slow down" }));
    await expect(
      autocompleteProvider.expand(["blocked topic"], { ...base(), fetchOptions: net.fetchOptions }),
    ).rejects.toThrow(/unofficial endpoint/);
    const junk = fakeNetwork(() => ({ body: "<html>" }));
    await expect(
      autocompleteProvider.expand(["junk topic"], { ...base(), fetchOptions: junk.fetchOptions }),
    ).rejects.toThrow(/not JSON/);
  });

  it("refuses to be pointed at a private address", async () => {
    const net = fakeNetwork(() => ({ body: "[]" }));
    const resolver = async () => [{ address: "10.0.0.1", family: 4 as const }];
    await expect(
      autocompleteProvider.expand(["private topic"], {
        ...base(),
        fetchOptions: { request: net.fetchOptions.request, resolver },
      }),
    ).rejects.toThrow();
    expect(net.urls).toHaveLength(0);
  });
});

describe("model provider", () => {
  it("marks terms as estimates and wraps the seeds as untrusted", async () => {
    t.fake.anthropic.enqueue({
      text: JSON.stringify({
        terms: [
          { term: "yoga at home", kind: "keyword" },
          { term: "is yoga safe", kind: "keyword" },
        ],
      }),
    });
    const terms = await modelProvider.expand(["yoga"], base());
    expect(terms).toEqual([
      { term: "yoga at home", kind: "keyword", weight: 0.4, provider: "model" },
      { term: "is yoga safe", kind: "question", weight: 0.4, provider: "model" },
    ]);
    const req = t.fake.anthropic.requests.at(-1);
    expect(JSON.stringify(req)).toContain("UNTRUSTED_CONTENT");
  });

  it("de-duplicates expanded terms case-insensitively", () => {
    const mk = (term: string) => ({
      term,
      kind: "keyword" as const,
      weight: 0.4,
      provider: "model",
    });
    expect(uniqueTerms([mk("Yoga"), mk("yoga "), mk("")], "en")).toHaveLength(1);
  });
});
