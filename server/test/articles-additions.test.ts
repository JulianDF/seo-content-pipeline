import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { articles, events, experiments, jobs, sites } from "../src/db/schema.js";
import { sanitizeArticleHtml } from "../src/lib/html.js";
import { addVersion } from "../src/modules/articles/service.js";
import { createTestApp, type TestApp } from "./app.js";
import { insertArticle } from "./articles-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

async function newExperiment(name = "Length test"): Promise<string> {
  const [row] = await t.db
    .insert(experiments)
    .values({ siteId: t.siteId, name, dimension: "custom", variants: ["a", "b"] })
    .returning({ id: experiments.id });
  if (!row) throw new Error("no experiment");
  return row.id;
}

describe("PATCH /api/articles/:id/experiment-tag", () => {
  it("sets, replaces and removes a tag and records an event", async () => {
    const a = await insertArticle(t, { attributes: { cluster_name: "Soil" } });
    const e1 = await newExperiment();
    const e2 = await newExperiment("Other");
    const url = `/api/articles/${a.id}/experiment-tag`;

    const set = await t.request("admin", "PATCH", url, { experiment_id: e1, value: "short" });
    expect(set.statusCode).toBe(200);
    expect(set.json().attributes).toEqual({ cluster_name: "Soil", experiment: { [e1]: "short" } });

    await t.request("admin", "PATCH", url, { experiment_id: e2, value: "long" });
    const replace = await t.request("admin", "PATCH", url, { experiment_id: e1, value: "tall" });
    expect(replace.json().attributes.experiment).toEqual({ [e1]: "tall", [e2]: "long" });

    const cleared = await t.request("admin", "PATCH", url, { experiment_id: e1, value: null });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().attributes.experiment).toEqual({ [e2]: "long" });
    const [row] = await t.db.select().from(articles).where(eq(articles.id, a.id));
    expect(row?.attributes).toEqual({ cluster_name: "Soil", experiment: { [e2]: "long" } });

    const evs = await t.db.select().from(events).where(eq(events.subjectId, a.id));
    expect(evs.filter((e) => e.type === "article.experiment_tagged")).toHaveLength(4);
  });

  it("is admin only and validates the body", async () => {
    const a = await insertArticle(t);
    const e = await newExperiment();
    const url = `/api/articles/${a.id}/experiment-tag`;
    expect(
      (await t.request("editor", "PATCH", url, { experiment_id: e, value: "x" })).statusCode,
    ).toBe(403);
    expect(
      (await t.request("anon", "PATCH", url, { experiment_id: e, value: "x" })).statusCode,
    ).toBe(401);
    for (const body of [
      {},
      { experiment_id: "nope", value: "x" },
      { experiment_id: e },
      { experiment_id: e, value: "" },
      { experiment_id: e, value: 5 },
    ]) {
      const res = await t.request("admin", "PATCH", url, body);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "invalid_request" });
    }
  });

  it("returns 404 for an unknown article or experiment", async () => {
    const a = await insertArticle(t);
    const e = await newExperiment();
    const unknown = "00000000-0000-4000-8000-000000000000";
    const noArticle = await t.request("admin", "PATCH", `/api/articles/${unknown}/experiment-tag`, {
      experiment_id: e,
      value: "x",
    });
    expect(noArticle.statusCode).toBe(404);
    expect(noArticle.json()).toEqual({ error: "not_found" });
    const noExp = await t.request("admin", "PATCH", `/api/articles/${a.id}/experiment-tag`, {
      experiment_id: unknown,
      value: "x",
    });
    expect(noExp.statusCode).toBe(404);
    expect(noExp.json()).toEqual({ error: "not_found" });
  });

  it("does not accept an experiment of another site", async () => {
    const a = await insertArticle(t);
    const [other] = await t.db.insert(sites).values({ name: "Other" }).returning({ id: sites.id });
    if (!other) throw new Error("no site");
    const [foreign] = await t.db
      .insert(experiments)
      .values({ siteId: other.id, name: "Foreign", dimension: "custom" })
      .returning({ id: experiments.id });
    const res = await t.request("admin", "PATCH", `/api/articles/${a.id}/experiment-tag`, {
      experiment_id: foreign?.id,
      value: "x",
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    const [row] = await t.db.select().from(articles).where(eq(articles.id, a.id));
    expect(row?.attributes).toEqual({});
    await t.db.delete(experiments).where(eq(experiments.siteId, other.id));
    await t.db.delete(sites).where(eq(sites.id, other.id));
  });
});

describe("GET /api/articles additions", () => {
  it("shows pushed_at, wp_post_id, last_edited_by and the job's started_at", async () => {
    const pushedAt = new Date("2026-03-01T10:00:00.000Z");
    const a = await insertArticle(t, {
      title: "Pushed one",
      status: "pushed",
      wpPostId: 4242,
      pushedAt,
    });
    await addVersion(t.db, {
      siteId: t.siteId,
      articleId: a.id,
      html: sanitizeArticleHtml("<p>Hi</p>"),
      source: "human_edit",
      createdBy: t.editor.userId,
    });
    const startedAt = new Date("2026-03-01T09:00:00.000Z");
    await t.db.insert(jobs).values({
      siteId: t.siteId,
      type: "article.write",
      payload: {},
      subjectType: "article",
      subjectId: a.id,
      status: "succeeded",
      startedAt,
    });
    const plain = await insertArticle(t, { title: "Plain draft", status: "review" });

    const res = await t.request("admin", "GET", "/api/articles?status=pushed");
    expect(res.statusCode).toBe(200);
    const item = res.json().articles.find((x: { id: string }) => x.id === a.id);
    expect(item.pushed_at).toBe(pushedAt.toISOString());
    expect(item.wp_post_id).toBe(4242);
    expect(item.last_edited_by).toBe(t.editor.username);
    expect(item.latest_job.started_at).toBe(startedAt.toISOString());
    expect(item.title).toBe("Pushed one");
    expect(item.status).toBe("pushed");

    const all = (await t.request("admin", "GET", "/api/articles")).json();
    const p = all.articles.find((x: { id: string }) => x.id === plain.id);
    expect(p.pushed_at).toBeNull();
    expect(p.wp_post_id).toBeNull();
    expect(p.last_edited_by).toBeNull();
    expect(p.latest_job).toBeNull();
  });

  it("accepts several statuses, comma separated", async () => {
    await insertArticle(t, { title: "Zq review", status: "review" });
    await insertArticle(t, { title: "Zq failed", status: "failed" });
    await insertArticle(t, { title: "Zq archived", status: "archived" });
    const both = (
      await t.request("admin", "GET", "/api/articles?status=review,failed&q=Zq%20")
    ).json();
    expect(both.articles.map((x: { title: string }) => x.title).sort()).toEqual([
      "Zq failed",
      "Zq review",
    ]);
    const one = (await t.request("admin", "GET", "/api/articles?status=archived&q=Zq%20")).json();
    expect(one.articles.map((x: { title: string }) => x.title)).toEqual(["Zq archived"]);
    const spaced = await t.request("admin", "GET", "/api/articles?status=review, failed");
    expect(spaced.statusCode).toBe(200);
  });

  it("rejects an unknown status in the list", async () => {
    for (const s of ["review,bogus", "bogus", ",", "review,"]) {
      const res = await t.request("admin", "GET", `/api/articles?status=${s}`);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "invalid_request" });
    }
  });
});
