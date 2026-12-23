import { DEFAULT_WRITER_SETTINGS, writerSettingsSchema } from "@scp/shared/articles";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { articles, wpPosts } from "../src/db/schema.js";
import { startingWords } from "../src/modules/articles/service.js";
import { getDecisionFeedback } from "../src/modules/ideas/service.js";
import { setSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";
import { reset, seedIdea } from "./ideas-helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await reset(t);
  await t.db.delete(wpPosts);
  await setSetting(t.db, t.siteId, "writer_settings", DEFAULT_WRITER_SETTINGS);
});

let nextWpId = 9000;
async function post(wordCount: number) {
  nextWpId += 1;
  const [row] = await t.db
    .insert(wpPosts)
    .values({
      siteId: t.siteId,
      wpId: nextWpId,
      url: `https://example.com/${nextWpId}`,
      slug: `p-${nextWpId}`,
      title: "A post",
      wordCount,
      status: "publish",
    })
    .returning();
  if (!row) throw new Error("no post");
  return row;
}
async function targetOf(articleId: string) {
  const [row] = await t.db.select().from(articles).where(eq(articles.id, articleId));
  return row?.attributes.target_word_count;
}
async function accept(ideaId: string) {
  const res = await t.request("editor", "POST", `/api/ideas/${ideaId}/accept`, {});
  expect(res.statusCode).toBe(200);
  return targetOf(res.json().article_id);
}

describe("startingWords", () => {
  it("is the default, or a longer post's own length to the nearest 50", () => {
    expect(startingWords(1000)).toBe(1000);
    expect(startingWords(1000, 640)).toBe(1000);
    expect(startingWords(1000, 1838)).toBe(1850);
    expect(startingWords(1010, 1015)).toBe(1010);
    expect(startingWords(1000, 9200)).toBe(8000);
    expect(startingWords(6000, 5200)).toBe(6000);
  });
});

describe("the default length", () => {
  it("is 1000 for settings stored before it, within the idea's limits", () => {
    const { default_words: _new, ...old } = DEFAULT_WRITER_SETTINGS;
    expect(writerSettingsSchema.parse(old).default_words).toBe(1000);
    for (const default_words of [149, 8001])
      expect(writerSettingsSchema.safeParse({ ...old, default_words }).success).toBe(false);
  });

  it("goes to an idea accepted without a length and to an article from scratch", async () => {
    await setSetting(t.db, t.siteId, "writer_settings", {
      ...DEFAULT_WRITER_SETTINGS,
      default_words: 750,
    });
    expect(await accept(await seedIdea(t, { title: "No length set" }))).toBe(750);
    const res = await t.request("editor", "POST", "/api/articles", { title: "From scratch" });
    expect(await targetOf(res.json().id)).toBe(750);
  });

  it("gives way to the idea's own length, also for a refresh", async () => {
    const id = await seedIdea(t, {
      title: "Shorter please",
      kind: "refresh",
      refreshPostId: (await post(1838)).id,
    });
    const list = await t.request("editor", "GET", "/api/ideas");
    expect(list.json().ideas[0]).toMatchObject({ target_words: null, default_words: 1850 });
    await t.request("editor", "PATCH", `/api/ideas/${id}`, { target_words: 600 });
    expect(await accept(id)).toBe(600);
  });

  it("keeps the length of a longer post in a refresh", async () => {
    const refresh = async (words: number) =>
      accept(
        await seedIdea(t, {
          title: `Refresh ${words}`,
          kind: "refresh",
          refreshPostId: (await post(words)).id,
        }),
      );
    expect(await refresh(1838)).toBe(1850);
    expect(await refresh(400)).toBe(1000);
  });
});

describe("learning from adjusted ideas", () => {
  it("still sees a changed title after many ideas only had their length set", async () => {
    const renamed = await seedIdea(t, { title: "Before the change" });
    await t.request("editor", "PATCH", `/api/ideas/${renamed}`, { title: "After the change" });
    const other = await seedIdea(t, { title: "Another idea" });
    for (let i = 0; i < 31; i += 1)
      await t.request("editor", "PATCH", `/api/ideas/${other}`, { target_words: 300 + i });
    expect(await getDecisionFeedback(t.db, t.siteId)).toContain("After the change");
  });
});
