import { DEFAULT_SITE_PROFILE } from "@scp/shared/site-profile";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ideas, searchMetrics, searchQueries } from "../src/db/schema.js";
import { applyRankingOverlap, type Decision } from "../src/modules/ideas/dedupe.js";
import ideasModule from "../src/modules/ideas/index.js";
import { addDays } from "../src/modules/performance/dates.js";
import {
  findRankingOverlap,
  loadRankingIndex,
  type RankingOverlap,
} from "../src/modules/performance/service.js";
import { saveSiteProfile } from "../src/modules/site/profile.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  generate,
  installFakes,
  plan,
  reset,
  seedCluster,
  seedIdea,
  seedPost,
} from "./ideas-helpers.js";
import { seedMetrics, seedQuery, utc } from "./performance-helpers.js";

let t: TestApp;
const E = addDays(utc(), -3);
const CUR = { start: addDays(E, -27), end: E };

beforeAll(async () => {
  t = await createTestApp({ modules: [ideasModule] });
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  for (const table of [searchMetrics, searchQueries]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
  await reset(t);
  installFakes(t);
  await saveSiteProfile(t.db, t.siteId, { ...DEFAULT_SITE_PROFILE, site_name: "Well site" });
});

/** A post that ranks for `query` at `position`. */
async function postRanking(
  wpId: number,
  title: string,
  query: string,
  position: number,
  impressions = 300,
) {
  const id = await seedPost(t, { title, wpId, embed: false });
  const url = `https://example.test/${wpId}`;
  await seedMetrics(t, { postId: id, url, start: CUR.start, days: 28, clicks: 1, impressions: 10 });
  await seedQuery(t, { url, query, ...CUR, clicks: 12, impressions, position });
  return { id, url };
}

describe("ranking overlap helper", () => {
  it("matches the keyword Unicode-normalised, within position 20, with impressions", async () => {
    const p = await postRanking(1, "Tomato feeding", "Best Tomato Fertilizer", 8);
    const index = await loadRankingIndex(t.db, t.siteId);
    expect(findRankingOverlap(index, "best tomato fertilizer!")).toMatchObject({
      wp_post_id: p.id,
      query: "Best Tomato Fertilizer",
      position: 8,
      clicks: 12,
      impressions: 300,
    });
    expect(findRankingOverlap(index, "tomato fertilizer")).toBeNull();
    expect(findRankingOverlap(index, "")).toBeNull();
  });

  it("ignores positions worse than 20, and costs nothing without data", async () => {
    await postRanking(1, "Tomato feeding", "tomato soil", 20.5);
    await postRanking(2, "Pepper feeding", "pepper soil", 20);
    const index = await loadRankingIndex(t.db, t.siteId);
    expect(findRankingOverlap(index, "tomato soil")).toBeNull();
    expect(findRankingOverlap(index, "pepper soil")).not.toBeNull();
    await t.db.delete(searchQueries).where(eq(searchQueries.siteId, t.siteId));
    const empty = await loadRankingIndex(t.db, t.siteId);
    expect(empty.periods).toBeNull();
    expect(findRankingOverlap(empty, "pepper soil")).toBeNull();
  });

  it("converts only new decisions, once per post, and drops the rest", () => {
    const o: RankingOverlap = {
      wp_post_id: "p1",
      post_title: "T",
      post_url: "u",
      query: "q",
      position: 5,
      clicks: 1,
      impressions: 10,
    };
    const newD: Decision = { action: "new", similarPosts: [] };
    const out = applyRankingOverlap([newD, newD, newD], [o, o, null], {
      refreshPostIds: new Set(),
      knownPostIds: new Set(["p1"]),
    });
    expect(out[0]).toMatchObject({ action: "refresh", overlap: o, post: { id: "p1" } });
    expect(out[1]).toMatchObject({ action: "drop", reason: "refresh_exists" });
    expect(out[2]).toEqual(newD);
    const blocked = applyRankingOverlap([newD], [o], {
      refreshPostIds: new Set(["p1"]),
      knownPostIds: new Set(["p1"]),
    });
    expect(blocked[0]).toMatchObject({ action: "drop" });
    const unknown = applyRankingOverlap([newD], [o], {
      refreshPostIds: new Set(),
      knownPostIds: new Set(),
    });
    expect(unknown[0]).toEqual(newD);
  });
});

describe("idea generation", () => {
  beforeEach(async () => {
    await seedCluster(t, { name: "Garden", score: 0.9, terms: ["yoga mat", "running shoes"] });
  });

  it("turns a candidate into a refresh of the post that already ranks for its keyword", async () => {
    const p = await postRanking(1, "Yoga mats", "best yoga mat", 8);
    plan.items = [
      { title: "Choosing a yoga mat", keyword: "Best Yoga Mat", cluster: "Garden" },
      { title: "Running shoes basics", keyword: "running shoes", cluster: "Garden" },
    ];
    const job = await generate(t, 2);
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ converted_to_refresh: 1, stored: 2 });
    const rows = await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId));
    const refresh = rows.find((r) => r.kind === "refresh");
    expect(refresh).toMatchObject({ refreshPostId: p.id, title: "Update: Yoga mats" });
    const ev = refresh?.evidence as { ranking_overlap: Record<string, unknown>; rationale: string };
    expect(ev.ranking_overlap).toMatchObject({
      query: "best yoga mat",
      position: 8,
      clicks: 12,
      impressions: 300,
      post_title: "Yoga mats",
    });
    expect(ev.rationale).toContain("average position 8");
    expect(rows.find((r) => r.kind === "new")?.title).toBe("Running shoes basics");
  });

  it("leaves candidates alone when the post ranks worse than 20, and without any data", async () => {
    await postRanking(1, "Yoga mats", "best yoga mat", 31);
    plan.items = [{ title: "Choosing a yoga mat", keyword: "best yoga mat", cluster: "Garden" }];
    expect((await generate(t, 1)).result).toMatchObject({ converted_to_refresh: 0, stored: 1 });
    await t.db.delete(ideas).where(eq(ideas.siteId, t.siteId));
    await t.db.delete(searchQueries).where(eq(searchQueries.siteId, t.siteId));
    expect((await generate(t, 1)).result).toMatchObject({ converted_to_refresh: 0, stored: 1 });
  });

  it("drops the candidate when that post already has an open refresh idea", async () => {
    const p = await postRanking(1, "Yoga mats", "best yoga mat", 8);
    await seedIdea(t, { title: "Update: Yoga mats", kind: "refresh", refreshPostId: p.id });
    plan.items = [{ title: "Choosing a yoga mat", keyword: "best yoga mat", cluster: "Garden" }];
    const res = (await generate(t, 1)).result as { dropped_duplicate: number; stored: number };
    expect(res.dropped_duplicate).toBe(1);
    expect(res.stored).toBe(0);
  });
});

describe("manual ideas", () => {
  it("become a refresh when the keyword is already ranked by a post", async () => {
    const p = await postRanking(1, "Tomato feeding", "best tomato fertilizer", 8);
    const res = await t.request("editor", "POST", "/api/ideas", {
      title: "My tomato feeding idea",
      target_keyword: "Best tomato fertilizer",
    });
    expect(res.statusCode).toBe(201);
    const idea = res.json().idea;
    expect(idea).toMatchObject({
      kind: "refresh",
      refresh_post_id: p.id,
      title: "Update: Tomato feeding",
    });
    expect(idea.evidence.ranking_overlap).toMatchObject({
      query: "best tomato fertilizer",
      position: 8,
    });
    expect(idea.evidence.rationale).toContain("My tomato feeding idea");

    // The same keyword again: an update is already planned, so the editor's idea stays new.
    const again = await t.request("editor", "POST", "/api/ideas", {
      title: "Another take",
      target_keyword: "best tomato fertilizer",
    });
    expect(again.json().idea).toMatchObject({ kind: "new", title: "Another take" });
    expect(again.json().idea.evidence.ranking_overlap.post_title).toBe("Tomato feeding");
  });

  it("stay as they were without a keyword or without a match", async () => {
    await postRanking(1, "Tomato feeding", "best tomato fertilizer", 8);
    const a = await t.request("editor", "POST", "/api/ideas", { title: "No keyword here" });
    expect(a.json().idea.kind).toBe("new");
    const b = await t.request("editor", "POST", "/api/ideas", {
      title: "Other",
      target_keyword: "garden hose",
    });
    expect(b.json().idea).toMatchObject({
      kind: "new",
      evidence: { rationale: "Added by an editor" },
    });
  });
});
