import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SearchConsoleMock } from "../src/connectors/search-console/mock-server.js";
import {
  articles,
  connections,
  events,
  type experiments,
  ideas,
  jobs,
  searchMetrics,
  searchQueries,
  settings,
  wpPosts,
} from "../src/db/schema.js";
import ideasModule from "../src/modules/ideas/index.js";
import { lastAiText } from "../src/modules/learning/observe.js";
import { getBeforeAfter } from "../src/modules/performance/before-after.js";
import { addDays } from "../src/modules/performance/dates.js";
import { summariseGroups } from "../src/modules/performance/experiments.js";
import performanceModule from "../src/modules/performance/index.js";
import {
  type ArticleOutcome,
  findDecliningPosts,
  getArticleOutcomes,
  getPagePerformance,
  setSearchConsoleOverrides,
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

/** Small data sets where the right answer is obvious, and the app must not say anything else. */

const mock = new SearchConsoleMock(SA_EMAIL);
const PREFIX = "https://example.test/";
const DOMAIN = "sc-domain:example.test";
const E = addDays(utc(), -3);
const CUR = { start: addDays(E, -27), end: E };
const PREV = { start: addDays(E, -55), end: addDays(E, -28) };
let t: TestApp;

beforeAll(async () => {
  await mock.start();
  t = await createTestApp({ modules: [performanceModule, ideasModule] });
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
  await t.db.delete(articles);
  for (const table of [
    ideas,
    searchMetrics,
    searchQueries,
    wpPosts,
    jobs,
    events,
    connections,
    settings,
  ]) {
    await t.db.delete(table);
  }
  mock.sites.clear();
  mock.sites.set(PREFIX, "siteFullUser");
  mock.sites.set(DOMAIN, "siteFullUser");
  mock.pageDays = [];
  mock.pageQueries = [];
  mock.clearLog();
});

const days = (n: number, end = E) => Array.from({ length: n }, (_, i) => addDays(end, i - n + 1));
const report = (dates: string[], url: string, clicks: number, impressions = clicks * 20) =>
  dates.map((date) => ({ date, page: url, clicks, impressions, position: 5 }));

const connect = (property: string) =>
  t.request("admin", "PUT", "/api/performance/connection", {
    property,
    service_account_json: makeKeyJson(),
  });

async function sync(payload: Record<string, unknown> = {}) {
  await t.db.delete(jobs);
  await t.ctx.enqueue({
    siteId: t.siteId,
    type: "performance.sync",
    payload,
    subjectType: "site",
    subjectId: t.siteId,
  });
  await t.runJobs();
  const [job] = await t.db.select().from(jobs).where(eq(jobs.type, "performance.sync"));
  return job;
}

async function clicksOf(id: string) {
  const [p] = await getPagePerformance(t.db, t.siteId, { postIds: [id] });
  return p && [p.previous.clicks, p.clicks];
}

async function trend(wpId: number, prev: number, cur: number) {
  const url = `${PREFIX}post-${wpId}/`;
  const postId = await seedPost(t, { wpId, url });
  const m = { postId, url, days: 28, impressions: 100 };
  await seedMetrics(t, { ...m, start: PREV.start, clicks: prev / 28 });
  await seedMetrics(t, { ...m, start: CUR.start, clicks: cur / 28 });
  return { id: postId, url };
}

describe("a changed post address", () => {
  const OLD = `${PREFIX}old/`;
  const NEW = `${PREFIX}new/`;

  it("keeps one history through normal and full syncs", async () => {
    await connect(PREFIX);
    const id = await seedPost(t, { wpId: 1, url: OLD });
    // Steady 10 clicks a day. Google reports the old address until 8 days before the end.
    const all = days(56);
    mock.pageDays = report(all.slice(0, 36), OLD, 10);
    expect((await sync())?.status).toBe("succeeded");

    await t.db.update(wpPosts).set({ url: NEW }).where(eq(wpPosts.id, id));
    mock.pageDays = [...report(all.slice(0, 48), OLD, 10), ...report(all.slice(48), NEW, 10)];
    await sync();
    expect(await clicksOf(id)).toEqual([280, 280]);
    await sync({ full: true });
    expect(await clicksOf(id)).toEqual([280, 280]);
    expect(await findDecliningPosts(t.db, t.siteId)).toEqual([]);
  });

  it("links rows again that an earlier version left without a post", async () => {
    await connect(PREFIX);
    const id = await seedPost(t, { wpId: 1, url: NEW });
    const all = days(56);
    const row = { url: OLD, clicks: 10, impressions: 200 };
    await seedMetrics(t, { ...row, postId: id, start: all[0] as string, days: 28 });
    await seedMetrics(t, { ...row, postId: null, start: all[28] as string, days: 28 });
    expect(await clicksOf(id)).toEqual([280, 0]);
    await sync();
    expect(await clicksOf(id)).toEqual([280, 280]);
  });
});

describe("another Search Console property", () => {
  it("never mixes the numbers of two properties", async () => {
    const url = `${PREFIX}a/`;
    const id = await seedPost(t, { wpId: 1, url });
    await connect(PREFIX);
    mock.pageDays = report(days(56), url, 10);
    await sync();
    expect(await clicksOf(id)).toEqual([280, 280]);

    // The domain property counts 30 a day for the same page.
    mock.pageDays = report(days(56), url, 30);
    await t.db.delete(jobs);
    const put = await connect(DOMAIN);
    // Until the sync ran, the stored data is still the old property's, and the form can say so.
    expect(put.json().data_property).toBe(PREFIX);
    await t.runJobs();
    const [job] = await t.db.select().from(jobs).where(eq(jobs.type, "performance.sync"));
    expect(job?.status).toBe("succeeded");
    expect(await clicksOf(id)).toEqual([840, 840]);
    const get = await t.request("admin", "GET", "/api/performance/connection");
    expect(get.json().data_property).toBe(DOMAIN);
  });

  it("notices the change after the connection was removed, and keeps former addresses", async () => {
    const old = `${PREFIX}old/`;
    const id = await seedPost(t, { wpId: 1, url: old });
    await connect(PREFIX);
    mock.pageDays = report(days(56), old, 10);
    await sync();
    await t.db
      .update(wpPosts)
      .set({ url: `${PREFIX}new/` })
      .where(eq(wpPosts.id, id));
    await t.request("admin", "DELETE", "/api/performance/connection");
    mock.pageDays = report(days(56), old, 30);
    await connect(DOMAIN);
    await sync();
    expect(await clicksOf(id)).toEqual([840, 840]);
  });

  it("keeps the stored data when the new property cannot be read", async () => {
    const url = `${PREFIX}a/`;
    const id = await seedPost(t, { wpId: 1, url });
    await connect(PREFIX);
    mock.pageDays = report(days(56), url, 10);
    await sync();
    await t.request("admin", "PUT", "/api/performance/connection?skip_test=true", {
      property: "sc-domain:typo.test",
    });
    expect((await sync())?.status).not.toBe("succeeded");
    expect(await clicksOf(id)).toEqual([280, 280]);
  });
});

describe("periods without stored data", () => {
  it("gives no before and after change when most of the before window has no data", async () => {
    // Steady 10 clicks a day, but only 7 stored days before the date.
    const url = `${PREFIX}a/`;
    const postId = await seedPost(t, { wpId: 1, url });
    const date = CUR.start;
    const m = { postId, url, clicks: 10, impressions: 200 };
    await seedMetrics(t, { ...m, start: addDays(date, -7), days: 35 });
    const r = await getBeforeAfter(t.db, t.siteId, postId, date, 28);
    expect([r.before.clicks, r.after.clicks]).toEqual([70, 280]);
    expect(r.change).toBeNull();
    expect(r.confidence).toBe("low");
    expect(r.notes).toEqual([expect.stringContaining("21 of its 28 days")]);
    // The same period in the posts list: no trusted growth either.
    const [p] = await getPagePerformance(t.db, t.siteId);
    expect(p?.confidence).toBe("low");

    const covered = await getBeforeAfter(t.db, t.siteId, postId, date, 7);
    expect(covered.change).toMatchObject({ clicks_abs: 0 });
  });

  it("gives no change when a day of the after window is missing", async () => {
    const url = `${PREFIX}a/`;
    const postId = await seedPost(t, { wpId: 1, url });
    await seedMetrics(t, {
      postId,
      url,
      start: PREV.start,
      days: 56,
      clicks: 10,
      impressions: 200,
    });
    await t.db.delete(searchMetrics).where(eq(searchMetrics.date, addDays(CUR.start, 5)));
    const r = await getBeforeAfter(t.db, t.siteId, postId, CUR.start, 28);
    expect(r.change).toBeNull();
    expect(r.notes).toEqual([expect.stringContaining("1 day of the after window")]);
  });
});

describe("declining posts", () => {
  it("does not blame single posts for a drop of the whole site", async () => {
    for (let i = 1; i <= 6; i += 1) await trend(i, 280, 168); // all down 40%
    expect(await findDecliningPosts(t.db, t.siteId)).toEqual([]);
    const list = await t.request("editor", "GET", "/api/performance/pages");
    expect(list.json().pages.some((p: { declining: boolean }) => p.declining)).toBe(false);

    // One post that lost far more than the others is still found.
    const worse = await trend(7, 280, 28);
    const found = await findDecliningPosts(t.db, t.siteId);
    expect(found.map((p) => p.wp_post_id)).toEqual([worse.id]);
    expect(found[0]?.site_trend).toEqual({ clicks_before: 1680, clicks_after: 1008 });
  });

  it("names the query that lost everything and targets it", async () => {
    await connect(PREFIX);
    const { id, url } = await trend(1, 280, 112);
    const q = (query: string, period: typeof CUR, clicks: number) =>
      seedQuery(t, { url, query, ...period, clicks, impressions: 500, position: 4 });
    await q("main money query", PREV, 140);
    await q("side query", PREV, 140);
    await q("side query", CUR, 112);
    await t.db.delete(jobs);
    await t.ctx.enqueue({
      siteId: t.siteId,
      type: "performance.propose_refreshes",
      payload: {},
      subjectType: "site",
      subjectId: t.siteId,
    });
    await t.runJobs();
    const [idea] = await t.db.select().from(ideas).where(eq(ideas.refreshPostId, id));
    expect(idea?.targetKeyword).toBe("main money query");
    const rationale = String((idea?.evidence as { rationale?: string } | undefined)?.rationale);
    expect(rationale).toContain(
      '"main money query" (140 to none reported), "side query" (140 to 112)',
    );
    // This post is the whole site, so there is no trend to compare with, and that is said.
    expect(rationale).toContain("too few clicks to show whether the whole site fell");
  });
});

describe("comparing articles", () => {
  const experiment = (dimension: string) =>
    ({
      id: "e",
      name: "E",
      dimension,
      notes: "",
      status: "active",
      createdAt: new Date(),
    }) as unknown as typeof experiments.$inferSelect;
  const outcome = (cluster: string, clicks: number | null): ArticleOutcome => ({
    article_id: crypto.randomUUID(),
    kind: "new",
    wp_post_id: "p",
    title: "x",
    attributes: {
      cluster,
      word_count: null,
      intent: null,
      playbook_version: null,
      revised: null,
      sources_verified: null,
      experiment: {},
    },
    target_keyword: "k",
    pushed_at: "2026-01-01T00:00:00Z",
    days_since_push: 120,
    first_impression_date: clicks === null ? null : "2026-01-02",
    clicks_28: clicks ?? 0,
    impressions_28: clicks === null ? 0 : 1000,
    clicks_29_56: 0,
    impressions_29_56: 0,
    window_28_complete: clicks !== null,
    window_29_56_complete: clicks !== null,
    never_appeared: clicks === null,
    comparable: true,
    keyword_position: null,
    confidence: clicks === null ? "low" : "high",
  });
  const group = (name: string, n: number, clicks: (i: number) => number | null) =>
    Array.from({ length: n }, (_, i) => outcome(name, clicks(i)));
  const judge = (outcomes: ArticleOutcome[], dimension = "cluster") =>
    summariseGroups(experiment(dimension), outcomes, { seed: 1 });

  it("counts articles that never appeared, which reverses the winner", () => {
    // Long: 10 articles with 40 to 49 clicks and 20 that never appeared. Short: 30 with 20 to 29.
    const r = judge([
      ...group("long", 30, (i) => (i < 10 ? 40 + i : null)),
      ...group("short", 30, (i) => 20 + (i % 10)),
    ]);
    expect(r.groups.find((g) => g.value === "long")).toMatchObject({
      articles: 30,
      never_appeared: 20,
      clicks: { median: 0 },
    });
    // The base is "long" (first of two equal groups): short gets more.
    expect(r.verdict).toBe("likely_higher");
    expect(r.reading).toMatch(/^"short" likely gets more clicks/);
  });

  it("judges an article without impressions only after 60 days online", async () => {
    await seedMetrics(t, {
      postId: null,
      url: PREFIX,
      start: addDays(E, -99),
      days: 100,
      clicks: 1,
      impressions: 10,
    });
    const pushedAt = new Date(`${addDays(E, -90)}T12:00:00Z`);
    await seedPost(t, { wpId: 1, publishedDaysAgo: 90 });
    await seedArticle(t, { wpId: 1, pushedAt });
    // Pushed at the same time, but published a month ago.
    await seedPost(t, { wpId: 2, publishedDaysAgo: 30 });
    await seedArticle(t, { wpId: 2, pushedAt });
    // Never published.
    const draft = await seedPost(t, { wpId: 3, publishedDaysAgo: 90 });
    await t.db.update(wpPosts).set({ status: "draft" }).where(eq(wpPosts.id, draft));
    await seedArticle(t, { wpId: 3, pushedAt });
    const by = new Map((await getArticleOutcomes(t.db, t.siteId)).map((o) => [o.title, o]));
    expect(by.get("Article 1")).toMatchObject({ never_appeared: true, comparable: true });
    expect(by.get("Article 2")).toMatchObject({ never_appeared: false, comparable: false });
    expect(by.get("Article 3")).toMatchObject({ never_appeared: false, comparable: false });
  });

  it("compares the large groups although one group has a single article", () => {
    const r = judge([
      ...group("A", 40, (i) => 118 + i),
      ...group("B", 40, (i) => i % 15),
      ...group("C", 1, () => 5),
    ]);
    expect(r.verdict).toBe("likely_lower");
    expect(r.reading).toMatch(/^"B" likely gets fewer clicks .* than "A"/);
    expect(r.reading).toContain("1 group has fewer than 8 articles and is not compared");
    expect(r.groups.find((g) => g.value === "C")).toMatchObject({
      too_small: true,
      vs_reference: null,
    });
  });

  it("widens the intervals for the number of groups and names each clear difference", () => {
    const r = judge([
      ...group("base", 12, (i) => 50 + (i % 3)),
      ...group("high", 10, (i) => 90 + (i % 3)),
      ...group("low", 9, (i) => 5 + (i % 3)),
      ...group("same", 8, (i) => 50 + (i % 3)),
    ]);
    expect(r.level).toBeCloseTo(98.33, 1);
    expect(r.verdict).toBe("mixed");
    expect(r.reading).toContain('"high" likely gets more clicks');
    expect(r.reading).toContain('"low" likely gets fewer clicks');
    expect(r.reading).toContain('For "same" the difference is within what chance');
  });

  it("says why playbook versions rarely give a result", () => {
    const version = (v: number) =>
      group("x", 3, () => 10).map((o) => ({
        ...o,
        attributes: { ...o.attributes, playbook_version: v },
      }));
    const r = judge([...version(1), ...version(2)], "playbook_version");
    expect(r.verdict).toBe("not_enough_data");
    expect(r.reading).toContain("Every accepted playbook change starts a new version");
  });
});

describe("learning only from a person's own changes", () => {
  type Version = Parameters<typeof lastAiText>[1];
  const version = (number: number, source: Version["source"], html: string): Version => ({
    id: `v${number}`,
    number,
    source,
    html,
    note: "",
    created_by: null,
    created_at: "2026-01-01T00:00:00Z",
    word_count: 1,
  });
  const text = (a: string, b: string) => `<h2>One</h2><p>${a}</p><h2>Two</h2><p>${b}</p>`;

  it("takes the wording of an accepted rewrite as AI text", () => {
    const versions = [
      version(1, "ai_draft", text("Draft one.", "Draft two.")),
      version(2, "human_edit", text("Draft one.", "Edited two.")),
      version(3, "ai_rewrite", text("Rewritten as bullets.", "Edited two.")),
    ];
    const [first, , last] = versions as [Version, Version, Version];
    // Section one was only rewritten by the AI, section two only edited by a person.
    expect(lastAiText(versions, first, last)).toBe(text("Rewritten as bullets.", "Draft two."));
  });

  it("still shows what a person changed in a rewritten section", () => {
    const versions = [
      version(1, "ai_draft", text("Draft one.", "Two.")),
      version(2, "ai_rewrite", text("Rewritten.", "Two.")),
      version(3, "human_edit", text("Rewritten and fixed.", "Two.")),
    ];
    const [first, , last] = versions as [Version, Version, Version];
    expect(lastAiText(versions, first, last)).toBe(text("Rewritten.", "Two."));
  });
});
