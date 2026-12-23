import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { articleImages, images } from "../src/db/schema.js";
import { ingestImage, suggestImages } from "../src/modules/images/service.js";
import { createTestApp, type TestApp } from "./app.js";
import { insertArticle, uniquePng } from "./images-helpers.js";

let t: TestApp;
beforeAll(async () => {
  // No provider keys: no vision model, no embeddings. Suggestions use word overlap.
  t = await createTestApp({ providerKeys: false });
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});

async function readyImage(description: string, tags: string[] = [], width = 64) {
  const row = await ingestImage(t.ctx, t.siteId, { bytes: await uniquePng(), origin: "upload" });
  const [u] = await t.db
    .update(images)
    .set({ description, tags, status: "ready", width })
    .where(eq(images.id, row.id))
    .returning();
  if (!u) throw new Error("update failed");
  return u;
}

describe("suggestImages without embeddings", () => {
  it("marks images without a vision model as needing a description", async () => {
    const row = await ingestImage(t.ctx, t.siteId, { bytes: await uniquePng(), origin: "upload" });
    await t.runJobs();
    const [after] = await t.db.select().from(images).where(eq(images.id, row.id));
    expect(after?.status).toBe("ready");
    expect(after?.description).toBe("");
    expect(after?.tags).toEqual(["needs-description"]);
  });

  it("ranks by word overlap, only ready images, honouring exclude and minWidth", async () => {
    const beach = await readyImage(
      "Best beach holidays: waves on a sandy beach",
      ["beach", "sea"],
      800,
    );
    await readyImage("Busy city street with taxis", ["city", "traffic"], 800);
    const small = await readyImage("Tiny beach icon", ["beach"], 50);
    const pending = await ingestImage(t.ctx, t.siteId, {
      bytes: await uniquePng(),
      origin: "upload",
    });
    await t.db
      .update(images)
      .set({ description: "beach beach beach" })
      .where(eq(images.id, pending.id));

    const res = await suggestImages(t.ctx, t.siteId, {
      text: "A guide to the best beach holidays",
    });
    expect(res[0]?.image.id).toBe(beach.id);
    expect(res.map((r) => r.image.id)).not.toContain(pending.id);
    expect(res.every((r) => r.score > 0)).toBe(true);
    expect(res[0]?.reason).toMatch(/words/i);

    const wide = await suggestImages(t.ctx, t.siteId, { text: "beach holidays", minWidth: 400 });
    expect(wide.map((r) => r.image.id)).not.toContain(small.id);
    const excl = await suggestImages(t.ctx, t.siteId, {
      text: "beach holidays",
      excludeIds: [beach.id],
    });
    expect(excl.map((r) => r.image.id)).not.toContain(beach.id);
  });

  it("matches non-Latin text with Intl.Segmenter", async () => {
    const jp = await readyImage("海辺の夕日", ["海", "夕日"]);
    const res = await suggestImages(t.ctx, t.siteId, { text: "夕日 の 海辺 旅行" });
    expect(res.map((r) => r.image.id)).toContain(jp.id);
  });

  it("penalises recently used images but never excludes them", async () => {
    const used = await readyImage("Mountain lake with pine trees at dawn", ["lake", "mountain"]);
    const fresh = await readyImage("Mountain lake with pine trees at dusk", ["lake", "mountain"]);
    const older = await readyImage("Mountain lake with pine trees at noon", ["lake", "mountain"]);
    const old = await insertArticle(t, "old", new Date("2020-01-01"));
    for (let i = 0; i < 5; i += 1)
      await insertArticle(t, `recent ${i}`, new Date(Date.now() + i * 1000));
    const recent = await insertArticle(t, "latest", new Date(Date.now() + 60_000));
    await t.db.insert(articleImages).values([
      { siteId: t.siteId, articleId: recent.id, imageId: used.id, slot: "featured" },
      { siteId: t.siteId, articleId: old.id, imageId: older.id, slot: "featured" },
    ]);
    const res = await suggestImages(t.ctx, t.siteId, { text: "mountain lake pine trees", k: 10 });
    const order = res.map((r) => r.image.id);
    expect(order.indexOf(fresh.id)).toBeLessThan(order.indexOf(older.id));
    expect(order.indexOf(older.id)).toBeLessThan(order.indexOf(used.id));
    expect(order).toContain(used.id);
    expect(res.find((r) => r.image.id === used.id)?.reason).toMatch(/last 5 articles/);
  });
});
