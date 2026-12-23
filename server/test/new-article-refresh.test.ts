import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  articles,
  articleVersions,
  events,
  ideas,
  jobs,
  searchMetrics,
  searchQueries,
  wpPosts,
} from "../src/db/schema.js";
import articlesModule from "../src/modules/articles/index.js";
import ideasModule from "../src/modules/ideas/index.js";
import { addDays } from "../src/modules/performance/dates.js";
import { createTestApp, type TestApp } from "./app.js";
import { seedMetrics, seedPost, seedQuery, utc } from "./performance-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ modules: [articlesModule, ideasModule] });
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  for (const table of [articles, ideas, searchMetrics, searchQueries, wpPosts, jobs]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
});

const post = (url: string, body?: unknown) => t.request("editor", "POST", url, body ?? {});
const get = (url: string) => t.request("editor", "GET", url);
const allArticles = () => t.db.select().from(articles).where(eq(articles.siteId, t.siteId));

async function rankingPost(wpId: number): Promise<string> {
  const id = await seedPost(t, { wpId, title: "Tomato feeding" });
  const end = addDays(utc(), -3);
  await seedMetrics(t, {
    postId: id,
    url: `https://example.test/post-${wpId}/`,
    start: addDays(end, -27),
    days: 28,
    clicks: 1,
    impressions: 10,
  });
  await seedQuery(t, {
    url: `https://example.test/post-${wpId}/`,
    query: "tomato fertilizer",
    start: addDays(end, -27),
    end,
    clicks: 12,
    impressions: 300,
    position: 8,
  });
  return id;
}

async function refreshIdea(postId: string) {
  const [row] = await t.db
    .insert(ideas)
    .values({
      siteId: t.siteId,
      title: "Update: Tomato feeding",
      angle: "Add this year's advice.",
      targetKeyword: "tomato fertilizer",
      kind: "refresh",
      refreshPostId: postId,
      evidence: {
        cluster: null,
        terms: [],
        questions: [],
        similar_posts: [],
        rationale: "Clicks fell.",
        estimated: false,
        editor_inputs: { target_words: 700, writer_notes: "Idea notes." },
      },
    })
    .returning();
  if (!row) throw new Error("no idea");
  return row;
}

describe("POST /api/articles (write now)", () => {
  it("hands length, notes and language to the writer", async () => {
    const res = await post("/api/articles", {
      title: "Growing basil",
      target_words: 700,
      writer_notes: "I grow it on a balcony.",
      language: "de",
    });
    expect(res.statusCode).toBe(202);
    const [a] = await allArticles();
    expect(a).toMatchObject({ language: "de" });
    expect(a?.attributes).toMatchObject({
      target_word_count: 700,
      writer_notes: "I grow it on a balcony.",
      language_override: "de",
    });
  });

  it("applies the shared title and length limits", async () => {
    for (const body of [
      { title: "ab" },
      { title: "Valid title", target_words: 149 },
      { title: "Valid title", target_words: 8001 },
    ]) {
      expect((await post("/api/articles", body)).statusCode).toBe(400);
    }
    for (const target_words of [150, 8000]) {
      const res = await post("/api/articles", { title: "Valid title", target_words });
      expect(res.statusCode).toBe(202);
    }
  });

  it("does not write a second article for a ranking keyword unless told to", async () => {
    const id = await rankingPost(1);
    const body = { title: "Feeding tomatoes", target_keyword: "Tomato Fertilizer" };
    const res = await post("/api/articles", body);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: "keyword_ranks",
      overlap: { wp_post_id: id, post_title: "Tomato feeding" },
    });
    expect(await allArticles()).toHaveLength(0);
    expect((await post("/api/articles", { ...body, allow_overlap: true })).statusCode).toBe(202);
  });
});

describe("refresh of a post", () => {
  it("starts a draft for a post with no article, which the writer imports", async () => {
    const id = await seedPost(t, { wpId: 2, title: "Old post" });
    const options = await get(`/api/posts/${id}/refresh`);
    expect(options.json()).toMatchObject({
      state: "ready",
      writer_ready: true,
      default_words: 1000,
      notes: "",
    });
    const res = await post(`/api/posts/${id}/refresh`, { target_words: 900, notes: "New data." });
    expect(res.statusCode).toBe(202);
    const [a] = await allArticles();
    expect(a).toMatchObject({ id: res.json().id, kind: "refresh", refreshPostId: id });
    expect(a?.title).toBe("Old post");
    expect(a?.attributes).toMatchObject({ target_word_count: 900, writer_notes: "New data." });
    const versions = await t.db
      .select()
      .from(articleVersions)
      .where(eq(articleVersions.articleId, res.json().id));
    expect(versions).toHaveLength(0);
    const queued = await t.db.select().from(jobs).where(eq(jobs.subjectId, res.json().id));
    expect(queued.map((j) => j.type)).toEqual(["article.write"]);
  });

  it("takes over the open refresh idea and marks it accepted", async () => {
    const id = await seedPost(t, { wpId: 3 });
    const idea = await refreshIdea(id);
    expect((await get(`/api/posts/${id}/refresh`)).json()).toMatchObject({
      default_words: 700,
      notes: "Idea notes.",
    });
    const res = await post(`/api/posts/${id}/refresh`);
    expect(res.statusCode).toBe(202);
    const [a] = await allArticles();
    expect(a).toMatchObject({ ideaId: idea.id, targetKeyword: "tomato fertilizer" });
    expect(a?.attributes).toMatchObject({ target_word_count: 700, writer_notes: "Idea notes." });
    const [after] = await t.db.select().from(ideas).where(eq(ideas.id, idea.id));
    expect(after?.status).toBe("accepted");
    const accepted = await t.db.select().from(events).where(eq(events.subjectId, idea.id));
    expect(accepted.map((e) => e.type)).toContain("idea.accepted");
  });

  it("keeps one open refresh when asked several times at once", async () => {
    const id = await seedPost(t, { wpId: 4 });
    const url = `/api/posts/${id}/refresh`;
    const results = await Promise.all([post(url), post(url), post(url)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([202, 409, 409]);
    const [a] = await allArticles();
    expect(await allArticles()).toHaveLength(1);
    expect((await get(url)).json()).toMatchObject({ state: "open", open_article_id: a?.id });
  });

  it("refuses an unpublished post, an unknown post and a signed-out request", async () => {
    const id = await seedPost(t, { wpId: 5 });
    await t.db.update(wpPosts).set({ status: "draft" }).where(eq(wpPosts.id, id));
    expect((await get(`/api/posts/${id}/refresh`)).json().state).toBe("post_not_published");
    expect((await post(`/api/posts/${id}/refresh`)).json()).toEqual({
      error: "post_not_published",
    });
    const unknown = "00000000-0000-4000-8000-000000000000";
    expect((await post(`/api/posts/${unknown}/refresh`)).statusCode).toBe(404);
    expect((await get("/api/posts/nope/refresh")).statusCode).toBe(404);
    expect((await t.request("anon", "POST", `/api/posts/${id}/refresh`, {})).statusCode).toBe(401);
    expect(await allArticles()).toHaveLength(0);
  });
});

describe("without a usable writing model", () => {
  it("starts nothing and says why, and ideas can still be saved", async () => {
    const bare = await createTestApp({
      modules: [articlesModule, ideasModule],
      providerKeys: false,
    });
    try {
      const write = await bare.request("editor", "POST", "/api/articles", { title: "Basil" });
      expect(write.json()).toMatchObject({ error: "writing_not_configured" });
      const id = await seedPost(bare, { wpId: 6 });
      const url = `/api/posts/${id}/refresh`;
      expect((await bare.request("editor", "GET", url)).json().writer_ready).toBe(false);
      const refresh = await bare.request("editor", "POST", url, {});
      expect(refresh.json()).toMatchObject({ error: "writing_not_configured" });
      const idea = await bare.request("editor", "POST", "/api/ideas", { title: "Basil" });
      expect(idea.statusCode).toBe(201);
    } finally {
      await bare.cleanup();
    }
  });
});
