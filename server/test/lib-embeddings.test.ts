import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embeddings } from "../src/db/schema.js";
import { cosine, embeddingsAvailable, nearest, upsertEmbeddings } from "../src/lib/embeddings.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  // Vector by first letter: "a..." -> [1,0], "b..." -> [0,1], anything else -> [1,1].
  t.fake.openai.setResponder((r) => {
    if (r.op !== "embed") return { text: "ok" };
    return {
      vectors: r.texts.map((x) =>
        x.startsWith("a") ? [1, 0] : x.startsWith("b") ? [0, 1] : [1, 1],
      ),
    };
  });
});
afterAll(async () => {
  await t.cleanup();
});

const embedCalls = () => t.fake.openai.requests.filter((r) => r.op === "embed");

describe("cosine", () => {
  it("computes similarity", () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosine([1, 0], [-1, 0])).toBeCloseTo(-1);
    expect(cosine([0, 0], [1, 1])).toBe(0);
    expect(cosine(new Float32Array([1, 1]), [1, 1])).toBeCloseTo(1);
  });
  it("throws on different lengths", () => {
    expect(() => cosine([1], [1, 2])).toThrow();
  });
});

describe("embeddingsAvailable", () => {
  it("is true with a configured provider and false without one, without throwing", async () => {
    expect(await embeddingsAvailable(t.ctx, t.siteId)).toBe(true);
    const bare = await createTestApp({ providerKeys: false });
    try {
      expect(await embeddingsAvailable(bare.ctx, bare.siteId)).toBe(false);
    } finally {
      await bare.cleanup();
    }
  });

  it("is false when the role is switched off", async () => {
    const res = await t.request("admin", "PUT", "/api/settings/models/embeddings", {
      provider: "openai",
      model: "fake",
      enabled: false,
    });
    expect(res.statusCode).toBe(200);
    expect(await embeddingsAvailable(t.ctx, t.siteId)).toBe(false);
    await t.request("admin", "DELETE", "/api/settings/models/embeddings");
    expect(await embeddingsAvailable(t.ctx, t.siteId)).toBe(true);
  });
});

describe("upsertEmbeddings and nearest", () => {
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();

  it("stores vectors and skips unchanged text", async () => {
    const items = [
      { subjectType: "idea", subjectId: a, text: "apples" },
      { subjectType: "idea", subjectId: b, text: "bananas" },
      { subjectType: "idea", subjectId: c, text: "  " },
    ];
    const before = embedCalls().length;
    const first = await upsertEmbeddings(t.ctx, t.siteId, items);
    expect(first).toMatchObject({ embedded: 2, skipped: 1 });
    expect(embedCalls().length).toBeGreaterThan(before);

    const callsAfterFirst = embedCalls().length;
    const second = await upsertEmbeddings(t.ctx, t.siteId, items);
    expect(second).toMatchObject({ embedded: 0, skipped: 3 });
    // Only the zero-text availability probe may run; no text is sent.
    const sent = embedCalls()
      .slice(callsAfterFirst)
      .flatMap((r) => (r.op === "embed" ? r.texts : []));
    expect(sent).toEqual([]);

    const changed = await upsertEmbeddings(t.ctx, t.siteId, [
      { subjectType: "idea", subjectId: a, text: "apricots" },
    ]);
    expect(changed.embedded).toBe(1);
    const rows = await t.db.select().from(embeddings).where(eq(embeddings.subjectId, a));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.dims).toBe(2);
    expect(rows[0]?.vector).toEqual([1, 0]);
  });

  it("batches large inputs", async () => {
    const many = Array.from({ length: 130 }, (_, i) => ({
      subjectType: "bulk",
      subjectId: randomUUID(),
      text: `x${i}`,
    }));
    const before = embedCalls().length;
    const res = await upsertEmbeddings(t.ctx, t.siteId, many);
    expect(res.embedded).toBe(130);
    // 64 + 64 + 2 texts, plus the probe calls with no text.
    const withText = embedCalls()
      .slice(before)
      .filter((r) => r.op === "embed" && r.texts.length > 0);
    expect(withText.length).toBe(3);
  });

  it("finds nearest by text and by vector, scoped to subject types", async () => {
    const byText = await nearest(t.ctx, t.siteId, {
      subjectTypes: ["idea"],
      text: "avocado",
      k: 5,
    });
    expect(byText[0]).toMatchObject({ subjectType: "idea", subjectId: a });
    expect(byText[0]?.score).toBeCloseTo(1);
    expect(byText.map((x) => x.subjectId)).toEqual([a, b]);

    const limited = await nearest(t.ctx, t.siteId, {
      subjectTypes: ["idea"],
      text: "avocado",
      k: 1,
    });
    expect(limited).toHaveLength(1);

    const min = await nearest(t.ctx, t.siteId, {
      subjectTypes: ["idea"],
      text: "avocado",
      k: 5,
      minScore: 0.5,
    });
    expect(min.map((x) => x.subjectId)).toEqual([a]);

    const none = await nearest(t.ctx, t.siteId, { subjectTypes: ["other"], text: "a", k: 5 });
    expect(none).toEqual([]);

    const model = (await t.db.select().from(embeddings).where(eq(embeddings.subjectId, b)))[0]
      ?.model;
    const byVector = await nearest(t.ctx, t.siteId, {
      subjectTypes: ["idea"],
      vector: [0, 1],
      model,
      k: 1,
    });
    expect(byVector[0]?.subjectId).toBe(b);
  });

  it("does not return rows of another site", async () => {
    const other = randomUUID();
    const res = await nearest(t.ctx, other, {
      subjectTypes: ["idea"],
      vector: [1, 0],
      model: "x",
      k: 5,
    });
    expect(res).toEqual([]);
  });

  it("requires a model for vector search", async () => {
    await expect(
      nearest(t.ctx, t.siteId, { subjectTypes: ["idea"], vector: [1, 0], k: 1 }),
    ).rejects.toThrow(/model/);
  });
});
