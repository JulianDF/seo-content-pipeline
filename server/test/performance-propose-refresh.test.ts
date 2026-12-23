import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  articles,
  ideas,
  notifications,
  searchMetrics,
  searchQueries,
  wpPosts,
} from "../src/db/schema.js";
import ideasModule from "../src/modules/ideas/index.js";
import { addDays } from "../src/modules/performance/dates.js";
import performanceModule from "../src/modules/performance/index.js";
import { findDecliningPosts } from "../src/modules/performance/service.js";
import { createTestApp, type TestApp } from "./app.js";
import { seedMetrics, seedPost, utc } from "./performance-helpers.js";

let t: TestApp;
const E = addDays(utc(), -3);
const CUR = addDays(E, -27);
const PREV = addDays(E, -55);

beforeAll(async () => {
  t = await createTestApp({ modules: [performanceModule, ideasModule] });
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(articles).where(eq(articles.siteId, t.siteId));
  for (const table of [ideas, notifications, searchMetrics, searchQueries, wpPosts]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
});

async function seedTrend(wpId: number, prev: number, cur: number, impressions = 100) {
  const url = `https://example.test/post-${wpId}/`;
  const id = await seedPost(t, { wpId, url });
  await seedMetrics(t, { postId: id, url, start: PREV, days: 28, clicks: prev / 28, impressions });
  await seedMetrics(t, { postId: id, url, start: CUR, days: 28, clicks: cur / 28, impressions });
  return id;
}

const propose = (id: string) =>
  t.request("editor", "POST", `/api/performance/pages/${id}/propose-refresh`);

describe("POST /api/performance/pages/:wpPostId/propose-refresh", () => {
  it("creates a refresh idea for a declining post and raises a notification", async () => {
    const id = await seedTrend(1, 560, 140);
    const res = await propose(id);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.kind).toBe("refresh");
    expect(body.status).toBe("open");
    const rows = await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.refreshPostId).toBe(id);
    const notes = await t.db.select().from(notifications).where(eq(notifications.siteId, t.siteId));
    expect(notes.filter((n) => n.kind === "refresh_proposed")).toHaveLength(1);
  });

  it("works for a post that is not in the declining list", async () => {
    const id = await seedTrend(2, 280, 308);
    expect((await findDecliningPosts(t.db, t.siteId)).map((p) => p.wp_post_id)).not.toContain(id);
    const res = await propose(id);
    expect(res.statusCode).toBe(201);
    expect(res.json().kind).toBe("refresh");
  });

  it("returns 409 when an open refresh idea exists", async () => {
    const id = await seedTrend(3, 560, 140);
    expect((await propose(id)).statusCode).toBe(201);
    const again = await propose(id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: "refresh_already_open" });
  });

  it("lets only one of two simultaneous requests create the idea", async () => {
    const id = await seedTrend(4, 560, 140);
    const results = await Promise.all([propose(id), propose(id), propose(id)]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 409, 409]);
    expect(await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId))).toHaveLength(1);
  });

  it("returns 409 while a refresh article for the post is in progress", async () => {
    const id = await seedTrend(5, 560, 140);
    await t.db.insert(articles).values({
      siteId: t.siteId,
      title: "r",
      kind: "refresh",
      refreshPostId: id,
      status: "review",
    });
    const res = await propose(id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "refresh_already_open" });
  });

  it("returns 404 for an unknown post and 400 for a bad id", async () => {
    const res = await propose("00000000-0000-4000-8000-000000000000");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    expect((await propose("nope")).statusCode).toBe(400);
  });

  it("requires a user", async () => {
    const id = await seedTrend(4, 560, 140);
    const res = await t.request("anon", "POST", `/api/performance/pages/${id}/propose-refresh`);
    expect(res.statusCode).toBe(401);
  });
});

describe("GET /api/performance/summary confidence", () => {
  it("is low without data", async () => {
    const res = await t.request("editor", "GET", "/api/performance/summary");
    expect(res.json().confidence).toBe("low");
  });

  it("is high with plenty of impressions and medium with some", async () => {
    await seedTrend(5, 560, 560, 100);
    await seedTrend(6, 560, 560, 100);
    let res = await t.request("editor", "GET", "/api/performance/summary");
    expect(res.json().confidence).toBe("high");
    await t.db.delete(searchMetrics).where(eq(searchMetrics.siteId, t.siteId));
    await t.db.delete(wpPosts).where(eq(wpPosts.siteId, t.siteId));
    await seedTrend(7, 28, 28, 10);
    res = await t.request("editor", "GET", "/api/performance/summary");
    expect(["low", "medium"]).toContain(res.json().confidence);
    expect(res.json().posts).toBe(1);
  });
});

describe("decline detection with gaps in the stored data", () => {
  it("proposes nothing while a day is missing for the whole site, and again once it is filled", async () => {
    const id = await seedTrend(6, 560, 140);
    expect((await findDecliningPosts(t.db, t.siteId)).map((p) => p.wp_post_id)).toContain(id);
    const gapDay = addDays(E, -5);
    await t.db.delete(searchMetrics).where(eq(searchMetrics.date, gapDay));
    expect(await findDecliningPosts(t.db, t.siteId)).toEqual([]);

    // The weekly job says why it did nothing.
    const { runProposeRefreshes } = await import("../src/modules/performance/refresh.js");
    const { setConnection } = await import("../src/lib/connections.js");
    await setConnection(t.ctx, t.siteId, "search_console", {
      config: { property: "sc-domain:example.test", client_email: "a@b.test" },
      secret: "{}",
    });
    const res = await runProposeRefreshes(t.ctx, {
      siteId: t.siteId,
      db: t.db,
      step: async (_n: string, fn: () => Promise<unknown>) => fn(),
    } as never);
    expect(res).toMatchObject({ skipped: "data_gaps", current_window_missing_days: 1 });
    expect(await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId))).toHaveLength(0);

    await seedMetrics(t, {
      postId: id,
      url: "https://example.test/post-6/",
      start: gapDay,
      days: 1,
      clicks: 5,
      impressions: 100,
    });
    expect((await findDecliningPosts(t.db, t.siteId)).map((p) => p.wp_post_id)).toContain(id);
  });
});
