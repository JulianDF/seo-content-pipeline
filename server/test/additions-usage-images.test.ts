import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { articleImages, llmCalls } from "../src/db/schema.js";
import { createTestApp, multipartBody, type TestApp } from "./app.js";
import { insertArticle, multipartFiles, uniquePng } from "./images-helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

type Day = {
  day: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cost_usd: number;
};

async function addCall(at: string, tokens: number, cost: string | null) {
  await t.db.insert(llmCalls).values({
    siteId: t.siteId,
    role: "fast",
    provider: "anthropic",
    model: "m",
    inputTokens: tokens,
    outputTokens: tokens * 2,
    cachedInputTokens: 1,
    costUsd: cost,
    status: "ok",
    createdAt: new Date(at),
  });
}

describe("GET /api/usage?group=day", () => {
  it("returns zero-filled UTC days with totals", async () => {
    await addCall("2026-03-01T23:59:59Z", 10, "0.5");
    await addCall("2026-03-03T00:00:00Z", 5, "0.25");
    await addCall("2026-03-03T12:00:00Z", 5, null);
    const res = await t.request(
      "admin",
      "GET",
      "/api/usage?group=day&from=2026-03-01&to=2026-03-05",
    );
    expect(res.statusCode).toBe(200);
    const body = res.json() as { days: Day[]; from: string; to: string };
    expect(body.days.map((d) => d.day)).toEqual([
      "2026-03-01",
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
    ]);
    expect(body.days[0]).toMatchObject({
      calls: 1,
      input_tokens: 10,
      output_tokens: 20,
      cached_input_tokens: 1,
      cost_usd: 0.5,
    });
    expect(body.days[1]).toMatchObject({ calls: 0, input_tokens: 0, cost_usd: 0 });
    expect(body.days[2]).toMatchObject({ calls: 2, input_tokens: 10, cost_usd: 0.25 });
    expect(body.days[3]?.calls).toBe(0);
  });

  it("defaults to the last 30 days, caps the range and validates", async () => {
    const def = (await t.request("admin", "GET", "/api/usage?group=day")).json() as {
      days: Day[];
    };
    expect(def.days).toHaveLength(30);
    expect(def.days[29]?.day).toBe(new Date().toISOString().slice(0, 10));
    const big = await t.request(
      "admin",
      "GET",
      "/api/usage?group=day&from=2024-01-01&to=2026-01-01",
    );
    expect(big.statusCode).toBe(400);
    expect(big.json()).toMatchObject({ error: "range_too_large" });
    expect((await t.request("admin", "GET", "/api/usage?group=day&from=nope")).statusCode).toBe(
      400,
    );
    expect((await t.request("admin", "GET", "/api/usage?group=week")).statusCode).toBe(400);
    expect(
      (await t.request("admin", "GET", "/api/usage?group=day&from=2026-03-05&to=2026-03-01"))
        .statusCode,
    ).toBe(400);
    expect((await t.request("editor", "GET", "/api/usage?group=day")).statusCode).toBe(403);
  });

  it("keeps the ungrouped shape without group", async () => {
    const body = (await t.request("admin", "GET", "/api/usage")).json() as Record<string, unknown>;
    expect(body).toHaveProperty("groups");
    expect(body).toHaveProperty("totals");
    expect(body).not.toHaveProperty("days");
  });
});

describe("GET /api/images used_in_count and unused", () => {
  it("counts articles using each image and filters unused ones", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await t.inject("admin", {
        method: "POST",
        url: "/api/images",
        ...multipartFiles([
          { filename: `u${i}.png`, data: await uniquePng(), contentType: "image/png" },
        ]),
      });
      const r = res.json() as { results: { image: { id: string } }[] };
      ids.push(r.results[0]?.image.id ?? "");
    }
    const [a, b, c] = ids as [string, string, string];
    const art1 = await insertArticle(t, "One");
    const art2 = await insertArticle(t, "Two");
    const link = (articleId: string, imageId: string, slot: "featured" | "inline", pos = 0) =>
      t.db.insert(articleImages).values({
        siteId: t.siteId,
        articleId,
        imageId,
        slot,
        sectionKey: slot === "inline" ? `s${pos}` : null,
        position: pos,
      });
    await link(art1.id, a, "featured");
    await link(art1.id, a, "inline", 1); // same article twice counts once
    await link(art2.id, a, "inline", 2);
    await link(art2.id, b, "inline", 3);

    const all = (await t.request("editor", "GET", "/api/images")).json() as {
      items: { id: string; used_in_count: number }[];
      total: number;
    };
    const count = (id: string) => all.items.find((i) => i.id === id)?.used_in_count;
    expect(count(a)).toBe(2);
    expect(count(b)).toBe(1);
    expect(count(c)).toBe(0);

    const unused = (await t.request("editor", "GET", "/api/images?unused=1")).json() as {
      items: { id: string; used_in_count: number }[];
      total: number;
    };
    expect(unused.items.map((i) => i.id)).toEqual([c]);
    expect(unused.total).toBe(1);
    expect((await t.request("editor", "GET", "/api/images?unused=2")).statusCode).toBe(400);
  });
});

const MAPPING = {
  term: "Item",
  kind: { column: "Type", value_map: { "search keywords": "keyword" } },
  weight: { column: "Affinity", scale: "auto" },
};

describe("POST /api/signals/sources rebuild_job_id", () => {
  it("returns the rebuild job id, or null without a usable model", async () => {
    const csv = "Item,Affinity,Type\nbest running shoes,60,Search keywords\n";
    const mapping = JSON.stringify(MAPPING);
    const res = await t.inject("admin", {
      method: "POST",
      url: "/api/signals/sources",
      ...multipartBody({ name: "s1", mapping }, { name: "file", filename: "a.csv", data: csv }),
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { rebuild: string; rebuild_job_id: string | null };
    expect(body.rebuild).toBe("queued");
    expect(body.rebuild_job_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("returns null when no model is configured", async () => {
    const off = await createTestApp({ providerKeys: false });
    try {
      const csv = "Item,Affinity,Type\nbest running shoes,60,Search keywords\n";
      const mapping = JSON.stringify(MAPPING);
      const res = await off.inject("admin", {
        method: "POST",
        url: "/api/signals/sources",
        ...multipartBody({ name: "s1", mapping }, { name: "file", filename: "a.csv", data: csv }),
      });
      expect(res.statusCode).toBe(201);
      const body = res.json() as { rebuild: string; rebuild_job_id: string | null };
      expect(body.rebuild).toBe("skipped_no_model");
      expect(body.rebuild_job_id).toBeNull();
    } finally {
      await off.cleanup();
    }
  });
});
