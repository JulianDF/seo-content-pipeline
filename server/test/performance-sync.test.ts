import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SearchConsoleMock } from "../src/connectors/search-console/mock-server.js";
import {
  connections,
  events,
  jobs,
  searchMetrics,
  searchQueries,
  settings,
  wpPosts,
} from "../src/db/schema.js";
import type { JobContext } from "../src/jobs/runner.js";
import { setConnection } from "../src/lib/connections.js";
import { addDays } from "../src/modules/performance/dates.js";
import performanceModule from "../src/modules/performance/index.js";
import { getQueryPeriods, setSearchConsoleOverrides } from "../src/modules/performance/service.js";
import { runSync } from "../src/modules/performance/sync.js";
import { createTestApp, type TestApp } from "./app.js";
import { makeKeyJson, SA_EMAIL, seedPost, utc } from "./performance-helpers.js";

const mock = new SearchConsoleMock(SA_EMAIL);
const PROPERTY = "https://example.test/";
let t: TestApp;
const today = utc();

beforeAll(async () => {
  await mock.start();
  t = await createTestApp({ modules: [performanceModule] });
  t.registerJobs();
  setSearchConsoleOverrides({
    baseUrl: mock.apiBaseUrl,
    tokenFetch: mock.tokenFetch,
    retryBaseMs: 1,
    sleep: async () => {},
  });
});
afterAll(async () => {
  setSearchConsoleOverrides(null);
  await t.cleanup();
  await mock.stop();
});
beforeEach(async () => {
  for (const table of [
    searchMetrics,
    searchQueries,
    wpPosts,
    jobs,
    events,
    connections,
    settings,
  ]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
  mock.sites.clear();
  mock.sites.set(PROPERTY, "siteFullUser");
  mock.pageDays = [];
  mock.pageQueries = [];
  mock.clearLog();
});

async function connect() {
  await setConnection(t.ctx, t.siteId, "search_console", {
    config: { property: PROPERTY, client_email: SA_EMAIL },
    secret: makeKeyJson(),
  });
}

/** Runs the job through the queue like the worker does. */
async function runSyncJob(payload: Record<string, unknown> = {}) {
  await t.ctx.enqueue({
    siteId: t.siteId,
    type: "performance.sync",
    payload,
    subjectType: "site",
    subjectId: t.siteId,
  });
  await t.runJobs();
  const rows = await t.db.select().from(jobs).where(eq(jobs.type, "performance.sync"));
  return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
}

function page(date: string, path: string, clicks: number, impressions: number, position = 4) {
  return { date, page: `https://example.test${path}`, clicks, impressions, position };
}

describe("performance.sync", () => {
  it("skips when no connection exists", async () => {
    const job = await runSyncJob();
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toEqual({ skipped: "not_connected" });
  });

  it("backfills 16 months in date-bounded steps and matches pages to posts", async () => {
    await connect();
    const post = await seedPost(t, { wpId: 1, url: "https://example.test/guide/" });
    mock.pageDays = [
      page(addDays(today, -400), "/guide", 3, 50),
      page(addDays(today, -200), "/guide/", 4, 60),
      page(addDays(today, -4), "/guide?utm_source=x", 5, 70),
      page(addDays(today, -4), "/not-a-post/", 9, 90),
    ];
    const job = await runSyncJob();
    expect(job?.status).toBe("succeeded");
    const res = job?.result as Record<string, number | boolean>;
    expect(res.full).toBe(true);
    expect(res.batches).toBeGreaterThanOrEqual(16);
    expect(res.rows).toBe(4);
    expect(res.matched_to_posts).toBe(3);

    const steps = (job?.steps ?? []) as { name: string; status: string }[];
    const pageSteps = steps.filter((s) => s.name.startsWith("pages:"));
    expect(pageSteps).toHaveLength(res.batches as number);
    for (const s of pageSteps)
      expect(s.name).toMatch(/^pages:\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/);

    const rows = await t.db.select().from(searchMetrics).where(eq(searchMetrics.siteId, t.siteId));
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.wpPostId === post)).toHaveLength(3);
    expect(rows.find((r) => r.pageUrl.includes("not-a-post"))?.wpPostId).toBeNull();
    // Every request stayed inside 30 days.
    for (const l of mock.log.filter((x) => x.method === "POST")) {
      const b = l.body as { startDate: string; endDate: string };
      expect(Date.parse(b.endDate) - Date.parse(b.startDate)).toBeLessThanOrEqual(29 * 86_400_000);
    }
  });

  it("reuses finished steps when a failed run is retried", async () => {
    await connect();
    mock.pageDays = [page(addDays(today, -60), "/a/", 1, 10)];
    const memo = new Map<string, unknown>();
    const mk = (): JobContext<{ full?: boolean }> => ({
      job: { id: "00000000-0000-0000-0000-000000000000" } as JobContext<{ full?: boolean }>["job"],
      payload: { full: true },
      siteId: t.siteId,
      db: t.db,
      log: t.ctx.log,
      signal: new AbortController().signal,
      checkpoint() {},
      async step<T>(name: string, fn: () => Promise<T>): Promise<T> {
        if (memo.has(name)) return memo.get(name) as T;
        const v = await fn();
        memo.set(name, JSON.parse(JSON.stringify(v)));
        return v;
      },
    });
    // The 6th query call fails for good (4 attempts of 503).
    let calls = 0;
    const realFailNext = mock.failNext.bind(mock);
    realFailNext(0, 503);
    const original = mock.log.push.bind(mock.log);
    mock.log.push = (...items) => {
      for (const i of items) if (i.method === "POST") calls += 1;
      if (calls === 5) mock.failNext(4, 503, /query/);
      return original(...items);
    };
    await expect(runSync(t.ctx, mk())).rejects.toMatchObject({ code: "unavailable" });
    mock.log.push = original;
    const doneSteps = [...memo.keys()].filter((k) => k.startsWith("pages:")).length;
    expect(doneSteps).toBe(4);

    mock.clearLog();
    const res = await runSync(t.ctx, mk());
    expect(res).toMatchObject({ full: true });
    const first = mock.log.filter((l) => l.method === "POST");
    // Only the batches that had not finished are asked for again (plus the query steps).
    const ranges = first
      .map((l) => l.body as { dimensions: string[]; startDate: string })
      .filter((b) => b.dimensions[0] === "date");
    expect(ranges.length).toBe((res.batches as number) - doneSteps);
  });

  it("re-pulls the last days on a normal run and overwrites revised rows", async () => {
    await connect();
    const post = await seedPost(t, { wpId: 1, url: "https://example.test/a/" });
    const d = addDays(today, -4);
    mock.pageDays = [page(d, "/a/", 5, 100, 6)];
    expect((await runSyncJob())?.status).toBe("succeeded");

    mock.pageDays = [page(d, "/a/", 9, 140, 5)];
    mock.clearLog();
    const job = await runSyncJob();
    expect(job?.result).toMatchObject({ full: false });
    const posted = mock.log
      .filter((l) => l.method === "POST")
      .map((l) => l.body as { startDate: string });
    // The newest stored day is today-4, so the run starts two days before it.
    expect(posted[0]?.startDate).toBe(addDays(today, -6));
    const rows = await t.db.select().from(searchMetrics).where(eq(searchMetrics.siteId, t.siteId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ clicks: 9, impressions: 140, position: 5, wpPostId: post });
  });

  it("links earlier rows to a post that is synced later", async () => {
    await connect();
    mock.pageDays = [page(addDays(today, -4), "/late/", 5, 100)];
    await runSyncJob();
    const [before] = await t.db
      .select()
      .from(searchMetrics)
      .where(eq(searchMetrics.siteId, t.siteId));
    expect(before?.wpPostId).toBeNull();
    const post = await seedPost(t, { wpId: 7, url: "https://example.test/late/" });
    await runSyncJob();
    const [after] = await t.db
      .select()
      .from(searchMetrics)
      .where(eq(searchMetrics.siteId, t.siteId));
    expect(after?.wpPostId).toBe(post);
  });

  it("stores the top 50 queries per post page for the current and previous 28 days", async () => {
    await connect();
    await seedPost(t, { wpId: 1, url: "https://example.test/a/" });
    const d = addDays(today, -3);
    mock.pageDays = [
      page(d, "/a/", 50, 500),
      page(addDays(d, -30), "/a/", 80, 800),
      page(d, "/other/", 5, 50),
    ];
    for (let i = 0; i < 60; i += 1) {
      mock.pageQueries.push({
        ...page(d, "/a/", 60 - i, 100),
        query: `q${String(i).padStart(2, "0")}`,
      });
    }
    mock.pageQueries.push({ ...page(addDays(d, -30), "/a/", 40, 400), query: "q00" });
    mock.pageQueries.push({ ...page(d, "/other/", 5, 50), query: "elsewhere" });
    const job = await runSyncJob();
    expect(job?.status).toBe("succeeded");

    const rows = await t.db.select().from(searchQueries).where(eq(searchQueries.siteId, t.siteId));
    const periods = new Set(rows.map((r) => `${r.periodStart}..${r.periodEnd}`));
    expect(periods.size).toBe(2);
    const current = rows.filter((r) => r.periodEnd === d);
    expect(current).toHaveLength(50);
    expect(current.some((r) => r.query === "q59")).toBe(false);
    expect(rows.some((r) => r.query === "elsewhere")).toBe(false);
    const prev = rows.filter((r) => r.periodEnd !== d);
    expect(prev.map((r) => r.query)).toEqual(["q00"]);
    // A second sync replaces rather than duplicates.
    await runSyncJob();
    expect(
      (await t.db.select().from(searchQueries).where(eq(searchQueries.siteId, t.siteId))).length,
    ).toBe(51);
  });
});

describe("performance.sync gaps and windows", () => {
  it("starts an incremental run before the newest stored day after an outage", async () => {
    await connect();
    await seedPost(t, { wpId: 1, url: "https://example.test/a/" });
    const newest = addDays(today, -12);
    mock.pageDays = [page(newest, "/a/", 5, 100)];
    await runSyncJob();
    // Days between the outage and today were never stored; they arrive with the next run.
    mock.pageDays = [
      page(addDays(today, -11), "/a/", 6, 100),
      page(addDays(today, -8), "/a/", 7, 100),
      page(addDays(today, -2), "/a/", 8, 100),
    ];
    mock.clearLog();
    const job = await runSyncJob();
    expect(job?.result).toMatchObject({ full: false, start: addDays(newest, -2) });
    const posted = mock.log
      .filter((l) => l.method === "POST")
      .map((l) => l.body as { startDate: string; dimensions: string[] })
      .filter((b) => b.dimensions[0] === "date");
    expect(posted[0]?.startDate).toBe(addDays(newest, -2));
    const rows = await t.db.select().from(searchMetrics).where(eq(searchMetrics.siteId, t.siteId));
    expect(rows.map((r) => r.date).sort()).toEqual(
      [newest, addDays(today, -11), addDays(today, -8), addDays(today, -2)].sort(),
    );
  });

  it("never reaches further back than the first-sync history", async () => {
    await connect();
    await seedPost(t, { wpId: 1, url: "https://example.test/a/" });
    await t.db.insert(searchMetrics).values({
      siteId: t.siteId,
      pageUrl: "https://example.test/a/",
      date: addDays(today, -700),
      clicks: 1,
      impressions: 1,
    });
    const job = await runSyncJob();
    const start = ((job?.result ?? {}) as { start: string }).start;
    const limit = new Date(`${today}T00:00:00Z`);
    limit.setUTCMonth(limit.getUTCMonth() - 16);
    expect(start).toBe(limit.toISOString().slice(0, 10));
  });

  it("asks for the queries of the whole property in two paged requests, not one per page", async () => {
    await connect();
    for (let i = 1; i <= 6; i += 1) {
      await seedPost(t, { wpId: i, url: `https://example.test/p${i}/` });
    }
    const d = addDays(today, -3);
    for (let i = 1; i <= 6; i += 1) {
      mock.pageDays.push(page(d, `/p${i}/`, 10, 100));
      mock.pageQueries.push({ ...page(d, `/p${i}/`, 10, 100), query: `kw${i}` });
    }
    await runSyncJob();
    mock.clearLog();
    await runSyncJob();
    const queryCalls = mock.log
      .filter((l) => l.method === "POST")
      .map((l) => l.body as { dimensions: string[]; dimensionFilterGroups?: unknown })
      .filter((b) => b.dimensions.includes("query"));
    expect(queryCalls).toHaveLength(2);
    for (const c of queryCalls) expect(c.dimensionFilterGroups).toBeUndefined();
  });

  it("keeps the old query windows current when a run fails part-way", async () => {
    await connect();
    await seedPost(t, { wpId: 1, url: "https://example.test/a/" });
    const d1 = addDays(today, -4);
    mock.pageDays = [page(d1, "/a/", 50, 500), page(addDays(d1, -30), "/a/", 80, 800)];
    mock.pageQueries = [{ ...page(d1, "/a/", 50, 500), query: "first" }];
    expect((await runSyncJob())?.status).toBe("succeeded");
    const before = await getQueryPeriods(t.db, t.siteId);
    expect(before?.current.end).toBe(d1);

    // Newer data arrives, so the windows move; the previous window's query then fails.
    const d2 = addDays(today, -1);
    mock.pageDays.push(page(d2, "/a/", 40, 400));
    mock.pageQueries = [{ ...page(d2, "/a/", 40, 400), query: "second" }];
    const failing: typeof fetch = async (input, init) => {
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { startDate?: string; dimensions?: string[] })
          : null;
      if (body?.dimensions?.includes("query") && (body.startDate ?? "") < addDays(d2, -27)) {
        return new Response(JSON.stringify({ error: { message: "down" } }), { status: 503 });
      }
      return fetch(input, init);
    };
    setSearchConsoleOverrides({
      baseUrl: mock.apiBaseUrl,
      tokenFetch: mock.tokenFetch,
      retryBaseMs: 1,
      sleep: async () => {},
      fetch: failing,
    });
    try {
      const memo = new Map<string, unknown>();
      const run = () =>
        runSync(t.ctx, {
          job: { id: "00000000-0000-0000-0000-000000000000" } as JobContext<{
            full?: boolean;
          }>["job"],
          payload: {},
          siteId: t.siteId,
          db: t.db,
          log: t.ctx.log,
          signal: new AbortController().signal,
          checkpoint() {},
          async step<T>(name: string, fn: () => Promise<T>): Promise<T> {
            if (memo.has(name)) return memo.get(name) as T;
            const v = await fn();
            memo.set(name, JSON.parse(JSON.stringify(v)));
            return v;
          },
        });
      await expect(run()).rejects.toMatchObject({ code: "unavailable" });
      // The new current window was written, but it is not current until the run completes.
      const written = await t.db
        .select()
        .from(searchQueries)
        .where(eq(searchQueries.siteId, t.siteId));
      expect(written.some((r) => r.periodEnd === d2)).toBe(true);
      const during = await getQueryPeriods(t.db, t.siteId);
      expect(during?.current.end).toBe(d1);
    } finally {
      setSearchConsoleOverrides({
        baseUrl: mock.apiBaseUrl,
        tokenFetch: mock.tokenFetch,
        retryBaseMs: 1,
        sleep: async () => {},
      });
    }
    // A later complete run switches the window and removes the old rows.
    expect((await runSyncJob())?.status).toBe("succeeded");
    const after = await getQueryPeriods(t.db, t.siteId);
    expect(after?.current.end).toBe(d2);
    const left = await t.db.select().from(searchQueries).where(eq(searchQueries.siteId, t.siteId));
    expect(new Set(left.map((r) => r.periodEnd))).not.toContain(d1);
  });
});

describe("connection routes", () => {
  const body = () => ({ property: PROPERTY, service_account_json: makeKeyJson() });

  it("needs a login and an admin for changes", async () => {
    expect((await t.request("anon", "GET", "/api/performance/connection")).statusCode).toBe(401);
    expect(
      (await t.request("editor", "PUT", "/api/performance/connection", body())).statusCode,
    ).toBe(403);
    expect((await t.request("editor", "DELETE", "/api/performance/connection")).statusCode).toBe(
      403,
    );
    expect((await t.request("editor", "POST", "/api/performance/connection/test")).statusCode).toBe(
      403,
    );
    expect((await t.request("editor", "POST", "/api/performance/sync")).statusCode).toBe(403);
  });

  it("tests, saves and never returns or logs the key", async () => {
    const keyJson = makeKeyJson();
    const privateKey = (JSON.parse(keyJson) as { private_key: string }).private_key;
    const put = await t.request("admin", "PUT", "/api/performance/connection", {
      property: PROPERTY,
      service_account_json: keyJson,
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().connection).toMatchObject({
      property: PROPERTY,
      client_email: SA_EMAIL,
      has_key: true,
      status: "ok",
    });
    for (const url of ["/api/performance/connection"]) {
      const get = await t.request("admin", "GET", url);
      expect(get.body).not.toContain("PRIVATE KEY");
      expect(get.body).not.toContain(privateKey.slice(40, 80));
    }
    expect(put.body).not.toContain("PRIVATE KEY");
    const [stored] = await t.db.select().from(connections).where(eq(connections.siteId, t.siteId));
    expect(JSON.stringify(stored?.config)).not.toContain("PRIVATE KEY");
    expect(stored?.secretCiphertext).not.toContain("PRIVATE KEY");

    // The stored key is reused when only the property changes.
    const again = await t.request("admin", "PUT", "/api/performance/connection", {
      property: PROPERTY,
    });
    expect(again.statusCode).toBe(200);

    const test = await t.request("admin", "POST", "/api/performance/connection/test");
    expect(test.json()).toMatchObject({ ok: true, permission_level: "siteFullUser" });
    expect(test.body).not.toContain("PRIVATE KEY");

    expect((await t.request("admin", "DELETE", "/api/performance/connection")).statusCode).toBe(
      204,
    );
    expect((await t.request("admin", "GET", "/api/performance/connection")).json()).toEqual({
      connection: null,
      data_property: null,
    });
  });

  it("refuses a property the account cannot see, with the user message", async () => {
    const res = await t.request("admin", "PUT", "/api/performance/connection", {
      property: "sc-domain:nope.test",
      service_account_json: makeKeyJson(),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({
      error: "connection_failed",
      code: "property_not_visible",
      message: `The service account cannot see this property. Add ${SA_EMAIL} as a user in Search Console.`,
      available_properties: [PROPERTY],
    });
    expect((await t.request("admin", "GET", "/api/performance/connection")).json()).toEqual({
      connection: null,
      data_property: null,
    });
  });

  it("rejects invalid keys without echoing them, and allows saving untested", async () => {
    const bad = await t.request("admin", "PUT", "/api/performance/connection", {
      property: PROPERTY,
      service_account_json: '{"type":"service_account","private_key":"leaky-secret"}',
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("invalid_key");
    expect(bad.body).not.toContain("leaky-secret");
    expect(
      (await t.request("admin", "PUT", "/api/performance/connection", { property: PROPERTY }))
        .statusCode,
    ).toBe(400);
    const untested = await t.request("admin", "PUT", "/api/performance/connection?skip_test=true", {
      property: "sc-domain:nope.test",
      service_account_json: makeKeyJson(),
    });
    expect(untested.statusCode).toBe(200);
    expect(untested.json().connection.status).toBe("unknown");
  });

  it("queues a sync only when connected", async () => {
    expect((await t.request("admin", "POST", "/api/performance/sync")).statusCode).toBe(409);
    await connect();
    const res = await t.request("admin", "POST", "/api/performance/sync", { full: true });
    expect(res.statusCode).toBe(202);
    const [job] = await t.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.siteId, t.siteId), eq(jobs.type, "performance.sync")));
    expect(job?.payload).toEqual({ full: true });
  });
});
