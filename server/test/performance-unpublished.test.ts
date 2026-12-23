import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { articles, wpPosts } from "../src/db/schema.js";
import performanceModule from "../src/modules/performance/index.js";
import { createTestApp, type TestApp } from "./app.js";
import { seedPost } from "./performance-helpers.js";

let t: TestApp;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

beforeAll(async () => {
  t = await createTestApp({ modules: [performanceModule] });
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(articles).where(eq(articles.siteId, t.siteId));
  await t.db.delete(wpPosts).where(eq(wpPosts.siteId, t.siteId));
});

async function article(title: string, over: Partial<typeof articles.$inferInsert> = {}) {
  await t.db.insert(articles).values({
    siteId: t.siteId,
    title,
    status: "pushed",
    wpPostId: 1,
    pushedAt: ago(5),
    ...over,
  });
}

async function post(wpId: number, over: Partial<typeof wpPosts.$inferInsert> = {}) {
  const id = await seedPost(t, { wpId });
  await t.db
    .update(wpPosts)
    .set({ modifiedAt: ago(30), ...over })
    .where(eq(wpPosts.id, id));
  return id;
}

async function list() {
  const res = await t.request("editor", "GET", "/api/performance/unpublished");
  expect(res.statusCode).toBe(200);
  return res.json().articles as { title: string; state: string; url: string | null }[];
}
const states = async () => Object.fromEntries((await list()).map((a) => [a.title, a.state]));

describe("GET /api/performance/unpublished", () => {
  it("needs a signed-in user", async () => {
    const res = await t.request("anon", "GET", "/api/performance/unpublished");
    expect(res.statusCode).toBe(401);
  });

  it("lists pushed articles without a published post", async () => {
    await post(1);
    await post(3, { status: "removed" });
    await article("live", { wpPostId: 1 });
    await article("never synced", { wpPostId: 2, wpEditUrl: "https://example.test/edit/2" });
    await article("unpublished again", { wpPostId: 3 });
    await article("still a draft here", { wpPostId: 4, status: "review" });
    expect(await states()).toEqual({
      "never synced": "not_published",
      "unpublished again": "removed",
    });
    expect((await list()).find((a) => a.title === "never synced")?.url).toBe(
      "https://example.test/edit/2",
    );
  });

  it("lists a refresh revision only while the post is unchanged since the push", async () => {
    const waiting = await post(1);
    const changed = await post(2, { modifiedAt: ago(1) });
    const refresh = (refreshPostId: string, wpPostId: number) => ({
      kind: "refresh" as const,
      refreshPostId,
      wpPostId,
    });
    await article("older refresh", { ...refresh(waiting, 1), pushedAt: ago(9) });
    await article("newer refresh", refresh(waiting, 1));
    await article("maybe applied", refresh(changed, 2));
    await article("separate draft", refresh(waiting, 50));
    expect(await states()).toEqual({
      "newer refresh": "refresh_waiting",
      "separate draft": "refresh_draft",
    });
  });

  it("returns more than one page of articles", async () => {
    for (let i = 0; i < 60; i++) await article(`a${i}`, { wpPostId: 100 + i });
    expect(await list()).toHaveLength(60);
  });
});
