import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { articles, events, jobs } from "../src/db/schema.js";
import { emptyReport } from "../src/modules/articles/service.js";
import { createTestApp, type TestApp } from "./app.js";
import { articleRow, insertArticle, reviewArticle } from "./articles-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

const point = (problem: string) => ({
  id: "",
  kind: "broken_promise",
  section_key: "intro",
  quote: "",
  problem,
  suggestion: "",
  rule_key: null,
  claim_id: null,
  status: "open",
});

const report = () => ({
  ...emptyReport(),
  verdict: "needs_person" as const,
  blocking: [point("The title promises a list."), point("No answer is given.")],
});

async function eventTypes(id: string) {
  const rows = await t.db.select().from(events).where(eq(events.subjectId, id));
  return rows.map((e) => e.type);
}

describe("PATCH /api/articles/:id/blocking", () => {
  async function setup() {
    const rep = report();
    const { article } = await reviewArticle(t, undefined, { editorialReport: rep });
    const url = `/api/articles/${article.id}/blocking`;
    const body = (index: number, status: "open" | "handled", over: object = {}) => ({
      index,
      id: "",
      problem: rep.blocking[index]?.problem ?? "",
      quote: "",
      generated_at: rep.generated_at,
      status,
      ...over,
    });
    return { article, url, body };
  }

  async function openCount(id: string) {
    const list = await t.request("editor", "GET", "/api/articles?view=drafts");
    return list.json().articles.find((a: { id: string }) => a.id === id)?.open_comments;
  }

  it("marks one point handled and reopens it, without touching the rest", async () => {
    const { article, url, body } = await setup();
    expect(await openCount(article.id)).toBe(2);
    const res = await t.request("editor", "PATCH", url, body(1, "handled"));
    expect(res.statusCode).toBe(200);
    expect(await openCount(article.id)).toBe(1);
    const detail = await t.request("editor", "GET", `/api/articles/${article.id}`);
    expect(
      detail.json().editorial_report.blocking.map((b: { status: string }) => b.status),
    ).toEqual(["open", "handled"]);
    expect((await articleRow(t, article.id)).revision).toBe(article.revision);

    expect((await t.request("editor", "PATCH", url, body(1, "open"))).statusCode).toBe(200);
    expect(await openCount(article.id)).toBe(2);
    expect(await eventTypes(article.id)).toEqual(
      expect.arrayContaining(["article.point_handled", "article.point_reopened"]),
    );
  });

  it("refuses a point that no longer matches, and a locked article", async () => {
    const { article, url, body } = await setup();
    for (const over of [
      { problem: "Something else" },
      { generated_at: "2000-01-01" },
      { index: 9 },
    ]) {
      const res = await t.request("editor", "PATCH", url, body(0, "handled", over));
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("point_changed");
    }
    await t.db.update(articles).set({ status: "pushed" }).where(eq(articles.id, article.id));
    const locked = await t.request("editor", "PATCH", url, body(0, "handled"));
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error).toBe("not_editable");
    expect((await t.request("anon", "PATCH", url, body(0, "handled"))).statusCode).toBe(401);
  });
});

describe("POST /api/articles/:id/continue", () => {
  const failed = { status: "failed" as const };

  it("moves a failed article with text to review and clears the failure", async () => {
    const { article } = await reviewArticle(t, undefined, {
      ...failed,
      editorialReport: { ...report(), error: "Writing failed: boom" },
    });
    const url = `/api/articles/${article.id}/continue`;
    const res = await t.request("editor", "POST", url, {});
    expect(res.statusCode).toBe(200);
    const detail = (await t.request("editor", "GET", `/api/articles/${article.id}`)).json();
    expect(detail.article.status).toBe("review");
    expect(detail.editorial_report).not.toHaveProperty("error");
    expect(detail.editorial_report.blocking).toHaveLength(2);
    expect(await eventTypes(article.id)).toContain("article.continued");
    expect((await t.request("editor", "POST", url, {})).json().error).toBe("not_failed");
  });

  it("works without a report", async () => {
    const { article } = await reviewArticle(t, undefined, failed);
    const res = await t.request("editor", "POST", `/api/articles/${article.id}/continue`, {});
    expect(res.statusCode).toBe(200);
    expect((await articleRow(t, article.id)).editorialReport).toBeNull();
  });

  it("refuses without text or while a job is waiting", async () => {
    const empty = await insertArticle(t, failed);
    const none = await t.request("editor", "POST", `/api/articles/${empty.id}/continue`, {});
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toBe("no_content");

    const { article } = await reviewArticle(t, undefined, failed);
    const job = await t.ctx.enqueue({
      siteId: t.siteId,
      type: "article.write",
      payload: { articleId: article.id },
      subjectType: "article",
      subjectId: article.id,
    });
    const busy = await t.request("editor", "POST", `/api/articles/${article.id}/continue`, {});
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toBe("job_running");
    expect((await articleRow(t, article.id)).status).toBe("failed");
    await t.db.delete(jobs).where(eq(jobs.id, job.id));
  });
});
