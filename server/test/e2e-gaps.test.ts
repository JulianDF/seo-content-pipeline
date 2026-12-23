import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { images, jobs } from "../src/db/schema.js";
import { rankPostsByWords } from "../src/modules/articles/links.js";
import { REWRITE_JOB } from "../src/modules/articles/service.js";
import { createTestApp, type TestApp } from "./app.js";
import { reviewArticle } from "./articles-helpers.js";
import { png } from "./images-helpers.js";

// Gaps found in the end-to-end run of 2026-12-20.

let t: TestApp;
let off: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  off = await createTestApp({ providerKeys: false });
});
afterAll(async () => {
  await t.cleanup();
  await off.cleanup();
});

async function rewriteJobs(app: TestApp) {
  return app.db.select().from(jobs).where(eq(jobs.type, REWRITE_JOB));
}

describe("rewrite refuses up front when a role it needs cannot run", () => {
  it("answers 409 writing_not_configured without a writing model and queues nothing", async () => {
    const { article } = await reviewArticle(off);
    const res = await off.request("editor", "POST", `/api/articles/${article.id}/rewrite`, {
      targets: [{ section_key: "intro", instruction: "Shorter." }],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "writing_not_configured", role: "writing" });
    expect(res.json().message).toMatch(/Settings/);
    expect(await rewriteJobs(off)).toHaveLength(0);
  });

  it("answers 409 review_not_configured for a whole-article instruction when review is off", async () => {
    const off2 = await t.request("admin", "PUT", "/api/settings/models/review", {
      provider: "anthropic",
      model: "review-model",
      enabled: false,
    });
    expect(off2.statusCode).toBe(200);
    try {
      const { article } = await reviewArticle(t);
      const general = await t.request("editor", "POST", `/api/articles/${article.id}/rewrite`, {
        general_instruction: "Make it friendlier.",
      });
      expect(general.statusCode).toBe(409);
      expect(general.json()).toMatchObject({ error: "review_not_configured", role: "review" });
      expect(await rewriteJobs(t)).toHaveLength(0);
      // Named sections do not need the review role.
      const targeted = await t.request("editor", "POST", `/api/articles/${article.id}/rewrite`, {
        targets: [{ section_key: "intro", instruction: "Shorter." }],
      });
      expect(targeted.statusCode).toBe(202);
      expect(await rewriteJobs(t)).toHaveLength(1);
    } finally {
      await t.request("admin", "DELETE", "/api/settings/models/review");
    }
  });
});

describe("image generation targets a slot", () => {
  it("accepts and echoes the article and slot, in the POST and in the job result", async () => {
    const { article } = await reviewArticle(t);
    const res = await t.request("editor", "POST", "/api/images/generate", {
      prompt: "raised bed in spring",
      article_id: article.id,
      slot: "featured",
    });
    expect(res.statusCode).toBe(202);
    const target = { article_id: article.id, slot: "featured", section_key: null };
    expect(res.json().target).toEqual(target);

    const inline = await t.request("editor", "POST", "/api/images/generate", {
      prompt: "a watering can",
      article_id: article.id,
      section_key: "intro",
    });
    expect(inline.json().target).toEqual({
      article_id: article.id,
      slot: "inline",
      section_key: "intro",
    });

    t.fake.openai.enqueue({
      image: {
        bytes: await png([20, 160, 40], 72),
        mediaType: "image/png",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    });
    t.registerJobs();
    await t.runJobs();
    const done = await t.request("editor", "GET", `/api/images/generate/${res.json().job.id}`);
    expect(done.statusCode).toBe(200);
    expect(done.json().target).toEqual(target);
  });

  it("refuses a slot without an article, an inline slot without a section and an unknown article", async () => {
    const bad = [
      { prompt: "x x x", slot: "featured" },
      { prompt: "x x x", article_id: "00000000-0000-4000-8000-000000000000", slot: "inline" },
    ];
    for (const body of bad) {
      expect((await t.request("editor", "POST", "/api/images/generate", body)).statusCode).toBe(
        400,
      );
    }
    const missing = await t.request("editor", "POST", "/api/images/generate", {
      prompt: "x x x",
      article_id: "00000000-0000-4000-8000-000000000000",
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error).toBe("article_not_found");
  });

  it("an accepted proposal goes into a slot before its catalogue job has run", async () => {
    const { article } = await reviewArticle(t);
    t.fake.openai.enqueue({
      image: {
        bytes: await png([200, 30, 30], 80),
        mediaType: "image/png",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    });
    const gen = await t.request("editor", "POST", "/api/images/generate", {
      prompt: "tomato seedlings",
      article_id: article.id,
    });
    t.registerJobs();
    await t.runJobs();
    const result = await t.request("editor", "GET", `/api/images/generate/${gen.json().job.id}`);
    const id = result.json().proposal_id as string;
    expect(id).toBeTruthy();

    // A proposal that was not accepted cannot be used.
    const early = await t.request("editor", "PUT", `/api/articles/${article.id}/images`, {
      featured: id,
      inline: [],
    });
    expect(early.statusCode).toBe(422);
    expect(early.json().error).toBe("image_not_ready");

    expect((await t.request("editor", "POST", `/api/images/${id}/accept`)).statusCode).toBe(200);
    const [row] = await t.db.select().from(images).where(eq(images.id, id));
    expect(row?.status).toBe("pending");
    const put = await t.request("editor", "PUT", `/api/articles/${article.id}/images`, {
      featured: id,
      inline: [],
    });
    expect(put.statusCode).toBe(200);
    const slots = await t.request("editor", "GET", `/api/articles/${article.id}/images`);
    expect(slots.json().featured.id).toBe(id);
  });
});

describe("internal link candidates without embeddings", () => {
  const posts = [
    {
      title: "How to Build a Raised Bed That Lasts",
      contentText: "How we built cedar beds and filled them with topsoil and compost.",
    },
    {
      title: "Watering Vegetables Without Wasting Water",
      contentText:
        "Deep watering, soaker hoses and mulch. Uneven watering is a common cause of blossom end rot in tomatoes.",
    },
    {
      title: "Mulching Vegetable Beds",
      contentText: "Straw around tomatoes keeps moisture in. How to mulch after the soil warms.",
    },
    { title: "Growing Herbs in Containers", contentText: "Thyme, rosemary and mint in pots." },
  ];

  it("ranks by shared words in title and text, and a common word alone does not qualify", () => {
    const ranked = rankPostsByWords(
      "Tomato Blossom End Rot: Causes and How to Stop It. Link to our watering and mulching posts.",
      posts,
      "en",
    ).map((p) => p.title);
    expect(ranked[0]).toBe("Watering Vegetables Without Wasting Water");
    expect(ranked).toContain("Mulching Vegetable Beds");
    expect(ranked).not.toContain("Growing Herbs in Containers");
    // "how" is in the title of the raised bed post, but it is a word most posts use.
    expect(ranked.indexOf("How to Build a Raised Bed That Lasts")).not.toBe(0);
  });

  it("returns nothing for an empty query or no posts", () => {
    expect(rankPostsByWords("", posts, "en")).toEqual([]);
    expect(rankPostsByWords("tomato", [], "en")).toEqual([]);
  });
});
