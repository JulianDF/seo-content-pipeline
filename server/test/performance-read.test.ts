import { and, eq, gte, lte } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  articles,
  connections,
  events,
  experiments,
  ideas,
  jobs,
  notifications,
  searchMetrics,
  searchQueries,
  wpPosts,
} from "../src/db/schema.js";
import { setConnection } from "../src/lib/connections.js";
import ideasModule from "../src/modules/ideas/index.js";
import { getBeforeAfter } from "../src/modules/performance/before-after.js";
import { addDays } from "../src/modules/performance/dates.js";
import { getExperimentResults, summariseGroups } from "../src/modules/performance/experiments.js";
import performanceModule from "../src/modules/performance/index.js";
import {
  findDecliningPosts,
  getArticleOutcomes,
  getPagePerformance,
  getRankingQueries,
} from "../src/modules/performance/service.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  makeKeyJson,
  SA_EMAIL,
  seedArticle,
  seedMetrics,
  seedPost,
  seedQuery,
  utc,
} from "./performance-helpers.js";

let t: TestApp;
/** The newest stored day. Windows end here. */
const E = addDays(utc(), -3);
const CUR = { start: addDays(E, -27), end: E };
const PREV = { start: addDays(E, -55), end: addDays(E, -28) };

beforeAll(async () => {
  t = await createTestApp({ modules: [performanceModule, ideasModule] });
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(articles).where(eq(articles.siteId, t.siteId));
  for (const table of [
    ideas,
    searchMetrics,
    searchQueries,
    wpPosts,
    jobs,
    events,
    experiments,
    connections,
  ]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
});

/** A post whose 28-day clicks went from `prev` to `cur`, with 100 impressions a day. */
async function seedTrend(
  wpId: number,
  prev: number,
  cur: number,
  o: { age?: number; impressions?: number; title?: string } = {},
): Promise<{ id: string; url: string }> {
  const url = `https://example.test/post-${wpId}/`;
  const id = await seedPost(t, {
    wpId,
    url,
    publishedDaysAgo: o.age ?? 400,
    ...(o.title ? { title: o.title } : {}),
  });
  const impressions = o.impressions ?? 100;
  await seedMetrics(t, {
    postId: id,
    url,
    start: PREV.start,
    days: 28,
    clicks: prev / 28,
    impressions,
  });
  await seedMetrics(t, {
    postId: id,
    url,
    start: CUR.start,
    days: 28,
    clicks: cur / 28,
    impressions,
  });
  return { id, url };
}

describe("getPagePerformance", () => {
  it("compares the last 28 days with the 28 before, weights position by impressions", async () => {
    const { id, url } = await seedTrend(1, 280, 112);
    // Make the current position uneven: one heavy day at position 2.
    await t.db.delete(searchMetrics).where(eq(searchMetrics.date, E));
    await seedMetrics(t, {
      postId: id,
      url,
      start: E,
      days: 1,
      clicks: 0,
      impressions: 900,
      position: 2,
    });
    const [p] = await getPagePerformance(t.db, t.siteId, { days: 28 });
    expect(p).toBeDefined();
    expect(p?.wp_post_id).toBe(id);
    expect(p?.previous.clicks).toBe(280);
    expect(p?.clicks).toBe(108);
    expect(p?.impressions).toBe(27 * 100 + 900);
    // (27*100*5 + 900*2) / 3600
    expect(p?.position).toBeCloseTo((27 * 100 * 5 + 900 * 2) / 3600, 2);
    expect(p?.change.clicks_abs).toBe(-172);
    expect(p?.change.clicks_rel).toBeCloseTo(-0.6143, 4);
    expect(p?.change.position_abs).toBeLessThan(0);
    expect(p?.days_with_data).toBe(28);
    expect(p?.period.current).toEqual(CUR);
    expect(p?.confidence).toBe("high");
  });

  it("returns posts without data, scopes by site and filters by id", async () => {
    const a = await seedTrend(1, 28, 28);
    await seedPost(t, { wpId: 2 });
    const all = await getPagePerformance(t.db, t.siteId);
    expect(all).toHaveLength(2);
    expect(all.find((x) => x.wp_id === 2)).toMatchObject({
      clicks: 0,
      position: null,
      confidence: "low",
      days_with_data: 0,
    });
    expect(await getPagePerformance(t.db, t.siteId, { postIds: [a.id] })).toHaveLength(1);
    expect(await getPagePerformance(t.db, t.siteId, { postIds: [] })).toEqual([]);
    expect(await getPagePerformance(t.db, "00000000-0000-0000-0000-000000000000")).toEqual([]);
  });

  it("supports a 90 day window", async () => {
    const { id, url } = await seedTrend(1, 28, 28);
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(E, -179),
      days: 124,
      clicks: 1,
      impressions: 10,
    });
    const [p] = await getPagePerformance(t.db, t.siteId, { days: 90 });
    expect(p?.period.days).toBe(90);
    expect(p?.period.current.start).toBe(addDays(E, -89));
  });

  it("sets low confidence under 200 impressions in either period", async () => {
    await seedTrend(1, 140, 28, { impressions: 10 });
    const [p] = await getPagePerformance(t.db, t.siteId);
    expect(p?.impressions).toBe(280);
    expect(p?.confidence).toBe("medium");
    await t.db.update(searchMetrics).set({ impressions: 5 });
    expect((await getPagePerformance(t.db, t.siteId))[0]?.confidence).toBe("low");
  });
});

describe("findDecliningPosts", () => {
  it("applies the thresholds and every exclusion", async () => {
    await seedTrend(99, 28_000, 28_000); // the rest of the site is steady
    const a = await seedTrend(1, 280, 112); // qualifies
    await seedTrend(2, 280, 252); // only 10% down
    const small = await seedTrend(3, 28, 28); // 50% but only 14 clicks lost
    await t.db
      .update(searchMetrics)
      .set({ clicks: 0 })
      .where(
        and(
          eq(searchMetrics.wpPostId, small.id),
          gte(searchMetrics.date, CUR.start),
          lte(searchMetrics.date, addDays(CUR.start, 13)),
        ),
      );
    await seedTrend(4, 140, 56, { impressions: 5 }); // 60% but low confidence
    await seedTrend(5, 280, 112, { age: 30 }); // too young
    const open = await seedTrend(6, 280, 112); // open refresh idea
    const accepted = await seedTrend(7, 280, 112); // accepted refresh idea
    const writing = await seedTrend(8, 280, 112); // refresh article in progress
    const rejectedNow = await seedTrend(9, 280, 112); // rejected recently
    const rejectedOld = await seedTrend(10, 280, 112); // rejected long ago
    const done = await seedTrend(11, 280, 112); // refresh article pushed long ago (cooldown over)
    const doneRecently = await seedTrend(12, 280, 112); // refresh article pushed 10 days ago
    const acceptedDone = await seedTrend(13, 280, 112); // accepted idea, its article pushed long ago
    const archivedRecently = await seedTrend(14, 280, 112); // refresh article archived 5 days ago

    const idea = (postId: string, status: "open" | "accepted" | "rejected", daysAgo = 0) =>
      t.db.insert(ideas).values({
        siteId: t.siteId,
        title: "Update",
        kind: "refresh",
        refreshPostId: postId,
        status,
        targetKeyword: "",
        decidedAt: status === "open" ? null : new Date(Date.now() - daysAgo * 86_400_000),
      });
    await idea(open.id, "open");
    await idea(accepted.id, "accepted");
    await idea(rejectedNow.id, "rejected", 10);
    await idea(rejectedOld.id, "rejected", 200);
    const article = async (
      postId: string,
      status: "working" | "pushed" | "archived",
      daysAgo = 0,
      withIdea = false,
    ) => {
      let ideaId: string | undefined;
      if (withIdea) {
        const [i] = await t.db
          .insert(ideas)
          .values({
            siteId: t.siteId,
            title: "Update",
            kind: "refresh",
            refreshPostId: postId,
            status: "accepted",
            targetKeyword: "",
            decidedAt: new Date(Date.now() - daysAgo * 86_400_000),
          })
          .returning({ id: ideas.id });
        ideaId = i?.id;
      }
      const at = new Date(Date.now() - daysAgo * 86_400_000);
      await t.db.insert(articles).values({
        siteId: t.siteId,
        title: "r",
        kind: "refresh",
        refreshPostId: postId,
        status,
        ...(ideaId ? { ideaId } : {}),
        ...(status === "pushed" ? { pushedAt: at } : {}),
        updatedAt: at,
      });
    };
    await article(writing.id, "working");
    await article(done.id, "pushed", 200);
    await article(doneRecently.id, "pushed", 10);
    await article(acceptedDone.id, "pushed", 200, true);
    await article(archivedRecently.id, "archived", 5);

    const found = await findDecliningPosts(t.db, t.siteId);
    expect(found.map((p) => p.wp_post_id).sort()).toEqual(
      [a.id, rejectedOld.id, done.id, acceptedDone.id].sort(),
    );
    const top = found.find((p) => p.wp_post_id === a.id);
    expect(top).toMatchObject({ clicks_lost: 168, relative_drop: 0.6 });
  });
});

describe("getRankingQueries", () => {
  it("returns the current window's top queries with the previous clicks", async () => {
    const { id, url } = await seedTrend(1, 280, 112);
    await seedQuery(t, {
      url,
      query: "tomato guide",
      ...CUR,
      clicks: 30,
      impressions: 400,
      position: 6,
    });
    await seedQuery(t, {
      url,
      query: "tomato guide",
      ...PREV,
      clicks: 90,
      impressions: 500,
      position: 4,
    });
    await seedQuery(t, {
      url,
      query: "how to grow",
      ...CUR,
      clicks: 5,
      impressions: 50,
      position: 12,
    });
    await seedQuery(t, {
      url: "https://example.test/unknown/",
      query: "other",
      ...CUR,
      clicks: 99,
      impressions: 99,
      position: 1,
    });
    const q = await getRankingQueries(t.db, t.siteId, id);
    expect(q.map((x) => x.query)).toEqual(["tomato guide", "how to grow"]);
    expect(q[0]).toMatchObject({ clicks: 30, previous_clicks: 90, position: 6 });
    expect(await getRankingQueries(t.db, t.siteId, id, { limit: 1 })).toHaveLength(1);
  });
});

describe("getArticleOutcomes", () => {
  it("aligns windows on the first impression after the push and ignores earlier rows", async () => {
    const url = "https://example.test/post-1/";
    const id = await seedPost(t, { wpId: 1, url, publishedDaysAgo: 100 });
    // The published length counts, not the draft's.
    await t.db.update(wpPosts).set({ wordCount: 1900 }).where(eq(wpPosts.id, id));
    const pushDate = addDays(E, -70);
    await seedArticle(t, {
      wpId: 1,
      pushedAt: new Date(`${pushDate}T10:00:00Z`),
      keyword: "Tomato Guide",
      attributes: {
        cluster_name: "Garden",
        word_count: 2100,
        intent: "informational",
        playbook_version: 3,
        revised: true,
        sources_verified: 4,
        experiment: { x: "a" },
      },
    });
    // Before the push: must be ignored. Between the push and the first impression: no impressions.
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(pushDate, -5),
      days: 3,
      clicks: 9,
      impressions: 90,
    });
    await seedMetrics(t, { postId: id, url, start: pushDate, days: 5, clicks: 0, impressions: 0 });
    const first = addDays(pushDate, 5);
    await seedMetrics(t, { postId: id, url, start: first, days: 28, clicks: 2, impressions: 20 });
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(first, 28),
      days: 28,
      clicks: 3,
      impressions: 30,
    });
    await seedQuery(t, {
      url,
      query: "tomato guide",
      ...CUR,
      clicks: 4,
      impressions: 100,
      position: 7.5,
    });

    const [o] = await getArticleOutcomes(t.db, t.siteId);
    expect(o).toMatchObject({
      wp_post_id: id,
      kind: "new",
      first_impression_date: first,
      clicks_28: 56,
      impressions_28: 560,
      clicks_29_56: 84,
      impressions_29_56: 840,
      window_28_complete: true,
      window_29_56_complete: true,
      keyword_position: 7.5,
      days_since_push: 73,
      confidence: "medium",
    });
    expect(o?.attributes).toEqual({
      cluster: "Garden",
      word_count: 1900,
      intent: "informational",
      playbook_version: 3,
      revised: true,
      sources_verified: 4,
      experiment: { x: "a" },
    });
  });

  it("marks immature windows and skips articles that are not matched to a post", async () => {
    const url = "https://example.test/post-1/";
    const id = await seedPost(t, { wpId: 1, url });
    const pushDate = addDays(E, -12);
    await seedArticle(t, { wpId: 1, pushedAt: new Date(`${pushDate}T00:00:00Z`) });
    await seedArticle(t, { wpId: 999, pushedAt: new Date() });
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(pushDate, 2),
      days: 11,
      clicks: 1,
      impressions: 20,
    });
    const rows = await getArticleOutcomes(t.db, t.siteId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      window_28_complete: false,
      window_29_56_complete: false,
      clicks_28: 11,
    });
  });
});

describe("performance.propose_refreshes", () => {
  async function run() {
    await t.ctx.enqueue({
      siteId: t.siteId,
      type: "performance.propose_refreshes",
      payload: {},
      subjectType: "site",
      subjectId: t.siteId,
    });
    await t.runJobs();
    const rows = await t.db
      .select()
      .from(jobs)
      .where(eq(jobs.type, "performance.propose_refreshes"));
    return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  }
  const connect = () =>
    setConnection(t.ctx, t.siteId, "search_console", {
      config: { property: "sc-domain:example.test", client_email: SA_EMAIL },
      secret: makeKeyJson(),
    });

  it("is skipped without a connection", async () => {
    expect((await run())?.result).toEqual({ skipped: "not_connected" });
  });

  it("creates refresh ideas that state the numbers, and none twice", async () => {
    await connect();
    const a = await seedTrend(1, 280, 112, { title: "Tomato guide" });
    await seedQuery(t, {
      url: a.url,
      query: "tomato guide",
      ...CUR,
      clicks: 10,
      impressions: 400,
      position: 8,
    });
    await seedQuery(t, {
      url: a.url,
      query: "tomato guide",
      ...PREV,
      clicks: 70,
      impressions: 450,
      position: 4,
    });
    await seedQuery(t, {
      url: a.url,
      query: "stable query",
      ...CUR,
      clicks: 20,
      impressions: 100,
      position: 3,
    });
    await seedQuery(t, {
      url: a.url,
      query: "stable query",
      ...PREV,
      clicks: 20,
      impressions: 100,
      position: 3,
    });

    const job = await run();
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toMatchObject({ declining_found: 1, created: 1 });
    const rows = await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId));
    expect(rows).toHaveLength(1);
    const raised = await t.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.siteId, t.siteId), eq(notifications.kind, "refresh_proposed")));
    expect(raised.map((n) => [n.channel, n.subjectType, n.subjectId])).toEqual([
      ["in_app", "idea", rows[0]?.id],
    ]);
    const idea = rows[0];
    expect(idea).toMatchObject({
      kind: "refresh",
      refreshPostId: a.id,
      status: "open",
      title: "Update: Tomato guide",
      targetKeyword: "tomato guide",
    });
    const ev = idea?.evidence as { rationale: string; performance: Record<string, unknown> };
    expect(ev.rationale).toContain("from 280 to 112");
    expect(ev.rationale).toContain("down 60%");
    expect(ev.rationale).toContain('"tomato guide" (70 to 10)');
    expect(ev.rationale).not.toContain("stable query");
    expect(ev.performance).toMatchObject({
      clicks_before: 280,
      clicks_after: 112,
      confidence: "high",
      losing_queries: [{ query: "tomato guide", clicks_before: 70, clicks_after: 10 }],
    });
    const [event] = await t.db
      .select()
      .from(events)
      .where(eq(events.type, "performance.refreshes_proposed"));
    expect(event?.data).toMatchObject({ declining: 1, created: 1 });

    // The API shows the numbers too.
    const view = await t.request("editor", "GET", `/api/ideas/${idea?.id}`);
    expect(view.json().idea.evidence.performance.clicks_after).toBe(112);

    // A second run finds the open idea and creates nothing.
    expect((await run())?.result).toMatchObject({ declining_found: 0, created: 0 });
    expect(await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId))).toHaveLength(1);
  });

  it("creates at most five a run and the rest the next time", async () => {
    await connect();
    await seedTrend(99, 28_000, 28_000);
    for (let i = 1; i <= 7; i += 1) await seedTrend(i, 280 + i * 28, 112);
    expect((await run())?.result).toMatchObject({
      declining_found: 7,
      created: 5,
      not_proposed_this_run: 2,
    });
    expect((await run())?.result).toMatchObject({ declining_found: 2, created: 2 });
    expect(await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId))).toHaveLength(7);
  });
});

describe("experiments", () => {
  /** An article whose first 28 days after the push had `perDay` clicks a day. */
  async function seedOutcome(n: number, perDay: number, attrs: Record<string, unknown>) {
    const url = `https://example.test/exp-${n}/`;
    const id = await seedPost(t, { wpId: n, url });
    if (typeof attrs.word_count === "number") {
      await t.db.update(wpPosts).set({ wordCount: attrs.word_count }).where(eq(wpPosts.id, id));
    }
    const pushDate = addDays(E, -70);
    await seedArticle(t, {
      wpId: n,
      pushedAt: new Date(`${pushDate}T00:00:00Z`),
      attributes: attrs,
    });
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(pushDate, 1),
      days: 28,
      clicks: perDay,
      impressions: perDay * 20,
    });
  }
  /** Another page with data every day, so the site has stored days for the whole period. */
  const seedSiteDays = () =>
    seedMetrics(t, {
      postId: null,
      url: "https://example.test/other/",
      start: addDays(E, -70),
      days: 71,
      clicks: 1,
      impressions: 10,
    });
  async function experiment(dimension: string) {
    const res = await t.request("admin", "POST", "/api/experiments", { name: "Test", dimension });
    expect(res.statusCode).toBe(201);
    return res.json().experiment as { id: string };
  }

  it("reports a clear difference between two groups with a likely direction", async () => {
    await seedSiteDays();
    const short = [1, 1, 2, 2, 2, 3, 3, 3];
    const long = [5, 6, 6, 7, 7, 8, 8, 9];
    const mid = [3, 4, 4, 5, 5, 5, 6, 6];
    for (const [i, c] of short.entries()) await seedOutcome(i + 1, c, { word_count: 300 + i });
    for (const [i, c] of mid.entries()) await seedOutcome(i + 40, c, { word_count: 1000 + i });
    for (const [i, c] of long.entries()) await seedOutcome(i + 20, c, { word_count: 2000 + i });
    const exp = await experiment("length_band");
    const [row] = await t.db.select().from(experiments).where(eq(experiments.id, exp.id));
    const a = await getExperimentResults(t.db, t.siteId, row as typeof row & object, { seed: 11 });
    const b = await getExperimentResults(t.db, t.siteId, row as typeof row & object, { seed: 11 });
    expect(a).toEqual(b);
    expect(a.groups.map((g) => g.value).sort()).toEqual(["long", "medium", "short"]);
    const reference = a.groups.find((g) => g.is_reference);
    expect(reference?.value).toBe("long");
    const shortGroup = a.groups.find((g) => g.value === "short");
    expect(shortGroup?.articles).toBe(8);
    expect(shortGroup?.clicks.median).toBe(56);
    expect(shortGroup?.vs_reference?.clicks.high).toBeLessThan(0);
    expect(a.verdict).toBe("likely_lower");
    expect(a.reading).toContain("not that the tested choice caused it");

    const res = await t.request("editor", "GET", `/api/experiments/${exp.id}/results`);
    expect(res.statusCode).toBe(200);
    expect(res.json().verdict).toBe("likely_lower");
    expect(res.json()).toEqual(
      (await t.request("editor", "GET", `/api/experiments/${exp.id}/results`)).json(),
    );
  });

  it("never names a winner from thin data or an interval that spans zero", async () => {
    await seedSiteDays();
    for (let i = 0; i < 7; i += 1) await seedOutcome(i + 1, 1, { word_count: 300 + i });
    for (let i = 0; i < 7; i += 1) await seedOutcome(i + 40, 5, { word_count: 1000 + i });
    for (let i = 0; i < 7; i += 1) await seedOutcome(i + 20, 9, { word_count: 2000 + i });
    const exp = await experiment("length_band");
    const thin = await t.request("editor", "GET", `/api/experiments/${exp.id}/results`);
    expect(thin.json().verdict).toBe("not_enough_data");
    expect(thin.json().reading).toContain("7 articles");
    expect(thin.json().reading).toContain("at least 8");

    await t.db.delete(articles).where(eq(articles.siteId, t.siteId));
    await t.db.delete(searchMetrics).where(eq(searchMetrics.siteId, t.siteId));
    await t.db.delete(wpPosts).where(eq(wpPosts.siteId, t.siteId));
    await seedSiteDays();
    const mixed = [3, 9, 5, 12, 4, 10, 6, 8];
    const mixed2 = [4, 8, 6, 11, 5, 9, 7, 7];
    const mixed3 = [5, 7, 6, 9, 5, 8, 7, 8];
    for (const [i, c] of mixed.entries()) await seedOutcome(i + 1, c, { word_count: 300 + i });
    for (const [i, c] of mixed3.entries()) await seedOutcome(i + 40, c, { word_count: 1000 + i });
    for (const [i, c] of mixed2.entries()) await seedOutcome(i + 20, c, { word_count: 2000 + i });
    const same = await t.request("editor", "GET", `/api/experiments/${exp.id}/results`);
    expect(same.json().verdict).toBe("not_enough_data");
    expect(same.json().reading).toContain("chance");
  });

  it("groups by the custom tag, and leaves out refreshes, untagged and immature articles", async () => {
    await seedSiteDays();
    const exp = await experiment("custom");
    for (let i = 0; i < 8; i += 1) await seedOutcome(i + 1, 2, { experiment: { [exp.id]: "a" } });
    for (let i = 0; i < 8; i += 1) await seedOutcome(i + 20, 8, { experiment: { [exp.id]: "b" } });
    await seedOutcome(50, 8, {});
    const [row] = await t.db.select().from(experiments).where(eq(experiments.id, exp.id));
    const outcomes = await getArticleOutcomes(t.db, t.siteId);
    const refresh = outcomes[0];
    const results = summariseGroups(
      row as NonNullable<typeof row>,
      [
        ...outcomes,
        ...(refresh ? [{ ...refresh, kind: "refresh" as const }] : []),
        ...(refresh ? [{ ...refresh, comparable: false }] : []),
      ],
      { seed: 1 },
    );
    expect(results.groups.map((g) => [g.value, g.articles]).sort()).toEqual([
      ["a", 8],
      ["b", 8],
    ]);
    expect(results.excluded).toEqual({ refresh_articles: 1, waiting_for_data: 1, not_tagged: 1 });
    expect(results.verdict).toBe("likely_higher");
  });

  it("is admin only to create, validates input, and 404s for unknown ids", async () => {
    expect(
      (await t.request("editor", "POST", "/api/experiments", { name: "x", dimension: "intent" }))
        .statusCode,
    ).toBe(403);
    expect(
      (await t.request("admin", "POST", "/api/experiments", { name: "x", dimension: "colour" }))
        .statusCode,
    ).toBe(400);
    await experiment("intent");
    expect((await t.request("editor", "GET", "/api/experiments")).json().experiments).toHaveLength(
      1,
    );
    expect(
      (
        await t.request(
          "editor",
          "GET",
          "/api/experiments/00000000-0000-4000-8000-000000000000/results",
        )
      ).statusCode,
    ).toBe(404);
    expect((await t.request("editor", "GET", "/api/experiments/nope/results")).statusCode).toBe(
      400,
    );
  });
});

describe("before and after", () => {
  it("compares the windows around a date and notes gaps and incomplete windows", async () => {
    const url = "https://example.test/post-1/";
    const id = await seedPost(t, { wpId: 1, url });
    const D = addDays(E, -20);
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(D, -14),
      days: 14,
      clicks: 1,
      impressions: 100,
      position: 8,
    });
    await seedMetrics(t, {
      postId: id,
      url,
      start: D,
      days: 21,
      clicks: 3,
      impressions: 100,
      position: 6,
    });
    // Another page keeps the site-wide days present, except two days that are missing everywhere.
    await t.db.delete(searchMetrics).where(eq(searchMetrics.date, addDays(D, -3)));
    await t.db.delete(searchMetrics).where(eq(searchMetrics.date, addDays(D, -4)));

    const r = await getBeforeAfter(t.db, t.siteId, id, D, 14);
    expect(r.before).toMatchObject({
      start: addDays(D, -14),
      end: addDays(D, -1),
      clicks: 12,
      impressions: 1200,
    });
    expect(r.after).toMatchObject({
      start: D,
      end: addDays(D, 13),
      clicks: 42,
      impressions: 1400,
      position: 6,
    });
    // Two days of the before window are missing for the whole site: no difference is reported.
    expect(r.change).toBeNull();
    expect(r.confidence).toBe("low");
    expect(r.notes.join(" ")).toContain("2 days of the before window");
    expect(r.notes.join(" ")).not.toContain("after window");

    // Filling the gap makes the comparison trustworthy again.
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(D, -4),
      days: 2,
      clicks: 1,
      impressions: 100,
      position: 8,
    });
    const filled = await getBeforeAfter(t.db, t.siteId, id, D, 14);
    expect(filled.change).toMatchObject({ position_abs: -2 });
    expect(filled.confidence).toBe("high");

    const long = await getBeforeAfter(t.db, t.siteId, id, D, 28);
    expect(long.notes.some((n) => n.startsWith("The after window is not complete"))).toBe(true);
    expect(long.change).toBeNull();
    expect(long.confidence).toBe("low");
  });

  it("serves the route with validation", async () => {
    const url = "https://example.test/post-1/";
    const id = await seedPost(t, { wpId: 1, url });
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(E, -40),
      days: 41,
      clicks: 1,
      impressions: 50,
    });
    // More clicks from the day compared: 7 against 21.
    await t.db
      .update(searchMetrics)
      .set({ clicks: 3 })
      .where(gte(searchMetrics.date, addDays(E, -10)));
    const ok = await t.request(
      "editor",
      "GET",
      `/api/performance/pages/${id}/before-after?date=${addDays(E, -10)}&window=7`,
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.json().window_days).toBe(7);
    expect(ok.json().confidence).toBe("medium");
    for (const q of ["date=2025-13-40", "date=yesterday", "window=7", `date=${E}&window=3`]) {
      expect(
        (await t.request("editor", "GET", `/api/performance/pages/${id}/before-after?${q}`))
          .statusCode,
      ).toBe(400);
    }
    expect(
      (
        await t.request(
          "editor",
          "GET",
          `/api/performance/pages/00000000-0000-4000-8000-000000000000/before-after?date=${E}`,
        )
      ).statusCode,
    ).toBe(404);
  });
});

describe("read routes", () => {
  it("lists the Published table with article links, sorted and paged", async () => {
    const a = await seedTrend(1, 280, 112, { title: "Alpha" });
    await seedTrend(2, 28, 280, { title: "Beta" });
    await seedArticle(t, {
      wpId: 1,
      pushedAt: new Date(),
      attributes: { playbook_version: 2, word_count: 1500 },
    });
    // With fewer than six pushed articles there are no length bands.
    expect(
      (await t.request("editor", "GET", "/api/performance/pages")).json().pages[1].length_band,
    ).toBeNull();
    await t.db.update(wpPosts).set({ wordCount: 1500 }).where(eq(wpPosts.id, a.id));
    for (const [i, w] of [800, 1000, 2000, 2500, 3000].entries()) {
      await seedArticle(t, {
        wpId: 100 + i,
        pushedAt: new Date(),
      });
      const id = await seedPost(t, { wpId: 100 + i });
      await t.db.update(wpPosts).set({ wordCount: w, status: "draft" }).where(eq(wpPosts.id, id));
    }
    const res = await t.request("editor", "GET", "/api/performance/pages?sort=clicks&dir=desc");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.pages.map((p: { title: string }) => p.title)).toEqual(["Beta", "Alpha"]);
    const alpha = body.pages[1];
    expect(alpha).toMatchObject({
      wp_post_id: a.id,
      playbook_version: 2,
      length_band: "medium",
      confidence: "high",
    });
    expect(alpha.article_id).toBeTruthy();
    expect(body.pages[0].article_id).toBeNull();
    expect(body.note).toContain("Google Search");
    const asc = await t.request("editor", "GET", "/api/performance/pages?sort=change&dir=asc");
    expect(asc.json().pages[0].title).toBe("Alpha");
    expect((await t.request("editor", "GET", "/api/performance/pages?days=7")).statusCode).toBe(
      400,
    );
    expect((await t.request("editor", "GET", "/api/performance/pages?sort=bogus")).statusCode).toBe(
      400,
    );
    expect((await t.request("editor", "GET", "/api/performance/pages?days=90")).statusCode).toBe(
      200,
    );
    expect((await t.request("anon", "GET", "/api/performance/pages")).statusCode).toBe(401);
  });

  it("serves a post's daily series with its ranking queries", async () => {
    const a = await seedTrend(1, 280, 112);
    await seedQuery(t, {
      url: a.url,
      query: "tomato guide",
      ...CUR,
      clicks: 10,
      impressions: 400,
      position: 8,
    });
    const res = await t.request("editor", "GET", `/api/performance/pages/${a.id}`);
    expect(res.statusCode).toBe(200);
    const b = res.json();
    expect(b.series).toHaveLength(56);
    expect(b.series[0].date).toBe(PREV.start);
    expect(b.queries[0].query).toBe("tomato guide");
    expect(b.page.wp_post_id).toBe(a.id);
    expect(
      (
        await t.request(
          "editor",
          "GET",
          "/api/performance/pages/00000000-0000-4000-8000-000000000000",
        )
      ).statusCode,
    ).toBe(404);
  });

  it("summarises totals, connection state and what is not measured", async () => {
    await seedTrend(1, 280, 112);
    await seedTrend(2, 28, 56);
    const res = await t.request("editor", "GET", "/api/performance/summary");
    const b = res.json();
    expect(b.connected).toBe(false);
    expect(b.totals).toMatchObject({ clicks: 168, change: { clicks_abs: -(308 - 168) } });
    expect(b.data_end).toBe(E);
    expect(b.note).toContain("AI answer engines");
    expect(b.last_synced_at).toBeNull();
  });
});

describe("article outcomes and Search Console dates", () => {
  it("aligns the push date to the Pacific calendar date", async () => {
    const url = "https://example.test/post-77/";
    const id = await seedPost(t, { wpId: 77, url });
    // Pushed at 02:00 UTC: still the previous day in Pacific Time.
    const day = addDays(E, -40);
    const pushedAt = new Date(`${day}T02:00:00Z`);
    await seedArticle(t, { wpId: 77, pushedAt });
    await seedMetrics(t, {
      postId: id,
      url,
      start: addDays(day, -1),
      days: 3,
      clicks: 2,
      impressions: 50,
    });
    const [o] = await getArticleOutcomes(t.db, t.siteId);
    expect(o?.first_impression_date).toBe(addDays(day, -1));
    expect(o?.clicks_28).toBe(6);
  });
});
