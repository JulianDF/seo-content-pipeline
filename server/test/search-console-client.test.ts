import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createJwtTokenProvider,
  parseServiceAccountKey,
  type TokenProvider,
} from "../src/connectors/search-console/auth.js";
import {
  SearchConsoleClient,
  SearchConsoleError,
} from "../src/connectors/search-console/client.js";
import { SearchConsoleMock } from "../src/connectors/search-console/mock-server.js";
import { makeKeyJson, SA_EMAIL } from "./performance-helpers.js";

const mock = new SearchConsoleMock(SA_EMAIL);
const PROPERTY = "https://example.test/";
const staticAuth: TokenProvider = { getAccessToken: async () => "mock-access-token" };

function client(over: Partial<ConstructorParameters<typeof SearchConsoleClient>[0]> = {}) {
  return new SearchConsoleClient({
    property: PROPERTY,
    clientEmail: SA_EMAIL,
    auth: staticAuth,
    baseUrl: mock.apiBaseUrl,
    retryBaseMs: 1,
    sleep: async () => {},
    ...over,
  });
}

beforeAll(async () => {
  await mock.start();
});
afterAll(async () => {
  await mock.stop();
});
beforeEach(() => {
  mock.sites.clear();
  mock.sites.set(PROPERTY, "siteFullUser");
  mock.pageDays = [];
  mock.pageQueries = [];
  mock.clearLog();
});

describe("service account key", () => {
  it("accepts a key file and keeps only the fields it uses", () => {
    const k = parseServiceAccountKey(makeKeyJson());
    expect(k.client_email).toBe(SA_EMAIL);
    expect(Object.keys(k).sort()).toEqual(["client_email", "private_key", "private_key_id"]);
  });

  it("rejects bad JSON, other key types and missing fields without echoing them", () => {
    const secret = "SUPERSECRETVALUE";
    for (const text of [
      `{not json ${secret}`,
      JSON.stringify({ type: "authorized_user", client_email: "a@b.c", private_key: secret }),
      JSON.stringify({ type: "service_account", client_email: "a@b.c" }),
      JSON.stringify({ type: "service_account", private_key: secret }),
    ]) {
      try {
        parseServiceAccountKey(text);
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(SearchConsoleError);
        expect((err as SearchConsoleError).code).toBe("invalid_key");
        expect((err as Error).message).not.toContain(secret);
      }
    }
  });
});

describe("token flow", () => {
  it("signs a JWT for the read-only scope and exchanges it at the token endpoint", async () => {
    const provider = createJwtTokenProvider(parseServiceAccountKey(makeKeyJson()), {
      fetchImplementation: mock.tokenFetch,
    });
    expect(await provider.getAccessToken()).toBe("mock-access-token");
    expect(mock.tokens.at(-1)).toEqual({
      assertionIss: SA_EMAIL,
      scope: "https://www.googleapis.com/auth/webmasters.readonly",
    });
    mock.sites.set("sc-domain:example.test", "siteOwner");
    const c = client({ auth: provider });
    expect((await c.listSites()).map((s) => s.siteUrl)).toContain("sc-domain:example.test");
  });

  it("reports a rejected key as auth_failed with a safe message", async () => {
    const provider = createJwtTokenProvider(
      parseServiceAccountKey(makeKeyJson("someone-else@project.iam.gserviceaccount.com")),
      { fetchImplementation: mock.tokenFetch },
    );
    await expect(provider.getAccessToken()).rejects.toMatchObject({ code: "auth_failed" });
  });
});

describe("testConnection", () => {
  it("returns the permission level of the configured property", async () => {
    expect(await client().testConnection()).toMatchObject({
      ok: true,
      property: PROPERTY,
      permissionLevel: "siteFullUser",
    });
  });

  it("says which account to add when the property is not visible", async () => {
    mock.sites.clear();
    mock.sites.set("sc-domain:other.test", "siteOwner");
    const r = await client().testConnection();
    expect(r).toMatchObject({ ok: false, code: "property_not_visible" });
    if (!r.ok) {
      expect(r.error).toBe(
        `The service account cannot see this property. Add ${SA_EMAIL} as a user in Search Console.`,
      );
      expect(r.availableProperties).toEqual(["sc-domain:other.test"]);
    }
  });

  it("flags an unverified user", async () => {
    mock.sites.set(PROPERTY, "siteUnverifiedUser");
    expect(await client().testConnection()).toMatchObject({
      ok: false,
      code: "property_unverified",
    });
  });

  it("maps a 403 from the query endpoint to the same user message", async () => {
    mock.sites.delete(PROPERTY);
    await expect(
      client().queryPages({ startDate: "2025-01-01", endDate: "2025-01-02" }),
    ).rejects.toMatchObject({
      code: "property_not_visible",
      message: expect.stringContaining(SA_EMAIL),
    });
  });
});

describe("queries", () => {
  it("encodes the property in the path and pages through all rows", async () => {
    mock.sites.set("sc-domain:example.test", "siteOwner");
    for (let d = 1; d <= 5; d += 1) {
      mock.pageDays.push({
        date: `2025-01-0${d}`,
        page: "https://example.test/a/",
        clicks: d,
        impressions: 10 * d,
        position: 3,
      });
    }
    const c = client({ property: "sc-domain:example.test", rowLimit: 2 });
    const rows = await c.queryPages({ startDate: "2025-01-01", endDate: "2025-01-31" });
    expect(rows.map((r) => r.date)).toEqual([
      "2025-01-01",
      "2025-01-02",
      "2025-01-03",
      "2025-01-04",
      "2025-01-05",
    ]);
    const posts = mock.log.filter((l) => l.method === "POST");
    expect(posts).toHaveLength(3);
    expect(posts.map((p) => (p.body as { startRow: number }).startRow)).toEqual([0, 2, 4]);
    expect(posts[0]?.path).toBe(
      "/webmasters/v3/sites/sc-domain%3Aexample.test/searchAnalytics/query",
    );
    expect(posts[0]?.body).toMatchObject({
      dimensions: ["date", "page"],
      dataState: "final",
      rowLimit: 2,
    });
  });

  it("returns queries per page, capped by the row limit, with an exact page filter", async () => {
    for (const [i, q] of ["a", "b", "c"].entries()) {
      mock.pageQueries.push({
        date: "2025-01-01",
        page: "https://example.test/a/",
        query: q,
        clicks: 10 - i,
        impressions: 100,
        position: 4,
      });
    }
    mock.pageQueries.push({
      date: "2025-01-01",
      page: "https://example.test/b/",
      query: "z",
      clicks: 50,
      impressions: 100,
      position: 4,
    });
    const rows = await client().queryPageQueries({
      startDate: "2025-01-01",
      endDate: "2025-01-02",
      pages: ["https://example.test/a/"],
      rowLimit: 2,
    });
    expect(rows.map((r) => r.query)).toEqual(["a", "b"]);
    expect(mock.log.filter((l) => l.method === "POST")).toHaveLength(1);
  });

  it("retries 429 and 5xx with backoff, then gives typed errors", async () => {
    const sleeps: number[] = [];
    const c = client({ sleep: async (ms) => void sleeps.push(ms), retryBaseMs: 100 });
    mock.failNext(2, 503, /sites$/);
    expect(await c.listSites()).toHaveLength(1);
    expect(sleeps).toEqual([100, 200]);

    mock.failNext(1, 429, /sites$/, 7);
    sleeps.length = 0;
    await c.listSites();
    expect(sleeps).toEqual([7000]);

    mock.failNext(4, 429, /sites$/);
    await expect(c.listSites()).rejects.toMatchObject({ code: "rate_limited" });
    mock.failNext(4, 500, /sites$/);
    await expect(c.listSites()).rejects.toMatchObject({ code: "unavailable" });
  });

  it("times out", async () => {
    const slow: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
        );
      });
    await expect(
      client({ fetch: slow, timeoutMs: 20, maxRetries: 0 }).listSites(),
    ).rejects.toMatchObject({ code: "timeout" });
  });
});
