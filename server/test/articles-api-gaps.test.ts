import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WordPressMock } from "../src/connectors/wordpress/mock-server.js";
import { articles, articleVersions, events, jobs, suggestions, wpPosts } from "../src/db/schema.js";
import { setConnection } from "../src/lib/connections.js";
import { emptyReport } from "../src/modules/articles/service.js";
import { getCurrentVersion } from "../src/modules/playbook/store.js";
import { createTestApp, type TestApp } from "./app.js";

const mock = new WordPressMock();
let t: TestApp;

async function runAll() {
  await t.db
    .update(jobs)
    .set({ runAfter: new Date(0) })
    .where(eq(jobs.status, "queued"));
  await t.runJobs();
}

async function reload(id: string) {
  const [a] = await t.db.select().from(articles).where(eq(articles.id, id));
  if (!a) throw new Error("gone");
  return a;
}

async function eventsOf(type: string, id: string) {
  return t.db
    .select()
    .from(events)
    .where(and(eq(events.type, type), eq(events.subjectId, id)));
}

const CLEAN = "<p>Plant tomatoes in spring.</p><h2>Care</h2><p>Water them often.</p>";

async function seed(opts: { html?: string; status?: "review" | "pushed"; wpPostId?: number } = {}) {
  const pv = await getCurrentVersion(t.db, t.siteId);
  const [a] = await t.db
    .insert(articles)
    .values({
      siteId: t.siteId,
      title: "How to grow tomatoes",
      slug: "grow-tomatoes",
      status: opts.status ?? "review",
      excerpt: "Short.",
      metaTitle: "Grow tomatoes",
      metaDescription: "Learn how to grow tomatoes.",
      playbookVersionId: pv.id,
      wpPostId: opts.wpPostId ?? null,
    })
    .returning();
  if (!a) throw new Error("no article");
  const [v] = await t.db
    .insert(articleVersions)
    .values({
      siteId: t.siteId,
      articleId: a.id,
      number: 1,
      html: opts.html ?? CLEAN,
      source: "human_edit",
      createdBy: t.editor.userId,
    })
    .returning();
  await t.db
    .update(articles)
    .set({ currentVersionId: v?.id, revision: 1 })
    .where(eq(articles.id, a.id));
  return reload(a.id);
}

beforeAll(async () => {
  await mock.start();
  t = await createTestApp();
  t.registerJobs();
  await setConnection(t.ctx, t.siteId, "wordpress", {
    config: { base_url: mock.baseUrl, username: mock.username },
    secret: mock.password,
  });
});
afterAll(async () => {
  await t.cleanup();
  await mock.stop();
});

describe("push gate", () => {
  it("does not block a push on editorial findings: an h1, a missing alt text, an unresolved editor comment", async () => {
    const a = await seed({
      html: `<h1>Big</h1><p>Text.</p><img src="https://x.example/a.png" alt="">`,
    });
    const report = {
      ...emptyReport(),
      verdict: "needs_person",
      final_version_id: a.currentVersionId,
      blocking: [
        {
          id: "b1",
          kind: "broken_promise",
          status: "open",
          claim_id: null,
          section_key: "intro",
          quote: "",
          problem: "Still too vague.",
          suggestion: "Be specific.",
          rule_key: null,
        },
      ],
    };
    await t.db.update(articles).set({ editorialReport: report }).where(eq(articles.id, a.id));
    const res = await t.request("editor", "POST", `/api/articles/${a.id}/push`, {});
    expect(res.statusCode).toBe(202);
    await runAll();
    expect((await reload(a.id)).status).toBe("pushed");
  });

  it("refuses stale_version when the base revision is not current", async () => {
    const ok = await seed();
    const stale = await t.request("editor", "POST", `/api/articles/${ok.id}/push`, {
      base_revision: 0,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "stale_version", current_revision: 1 });
    const fine = await t.request("editor", "POST", `/api/articles/${ok.id}/push`, {
      base_revision: 1,
    });
    expect(fine.statusCode).toBe(202);
    await runAll();
  });

  it("rejects the removed override fields", async () => {
    const a = await seed();
    const r = await t.request("editor", "POST", `/api/articles/${a.id}/push`, {
      override: true,
      override_reason: "x",
    });
    expect(r.statusCode).toBe(400);
  });

  it("rejects unknown body fields", async () => {
    const a = await seed();
    const r = await t.request("editor", "POST", `/api/articles/${a.id}/push`, { force: true });
    expect(r.statusCode).toBe(400);
  });
});

describe("PATCH /api/articles/:id", () => {
  it("saves details, records an event per field and bumps the revision for every change", async () => {
    const a = await seed();
    const r = await t.request("editor", "PATCH", `/api/articles/${a.id}`, {
      base_revision: 1,
      target_keyword: "grow tomatoes",
      secondary_keywords: ["tomato care", "Tomato care"],
      slug: "Grow Tomatoes Fast",
      meta_title: "Grow tomatoes at home",
      meta_description: "All you need to grow tomatoes.",
      categories: ["Guides"],
      tags: ["soil", "tomatoes"],
      target_word_count: 900,
    });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.revision).toBe(2);
    expect(body.article).toMatchObject({
      target_keyword: "grow tomatoes",
      secondary_keywords: ["tomato care"],
      slug: "grow-tomatoes-fast",
      categories: ["Guides"],
      tags: ["soil", "tomatoes"],
      target_word_count: 900,
    });
    const evs = await eventsOf("article.details_changed", a.id);
    expect(evs.map((e) => (e.data as { field: string }).field).sort()).toEqual(
      [
        "categories",
        "meta_description",
        "meta_title",
        "secondary_keywords",
        "slug",
        "tags",
        "target_keyword",
        "target_word_count",
      ].sort(),
    );
    const detail = (await t.request("editor", "GET", `/api/articles/${a.id}`)).json().article;
    expect(detail).toMatchObject({
      secondary_keywords: ["tomato care"],
      tags: ["soil", "tomatoes"],
    });

    // Tags count too, so a second tab with old tags is refused.
    const r2 = await t.request("editor", "PATCH", `/api/articles/${a.id}`, { tags: ["soil"] });
    expect(r2.json().revision).toBe(3);
    // Nothing changed: no event.
    const before = (await eventsOf("article.details_changed", a.id)).length;
    await t.request("editor", "PATCH", `/api/articles/${a.id}`, { tags: ["soil"] });
    expect(await eventsOf("article.details_changed", a.id)).toHaveLength(before);
    // A clear.
    const r3 = await t.request("editor", "PATCH", `/api/articles/${a.id}`, {
      target_word_count: null,
    });
    expect(r3.json().article.target_word_count).toBeNull();
  });

  it("refuses a stale base_revision, an empty body and a pushed article", async () => {
    const a = await seed();
    const stale = await t.request("editor", "PATCH", `/api/articles/${a.id}`, {
      base_revision: 7,
      tags: ["x"],
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "stale_version", current_revision: 1 });
    expect((await t.request("editor", "PATCH", `/api/articles/${a.id}`, {})).statusCode).toBe(400);
    const p = await seed({ status: "pushed", wpPostId: 5 });
    const r = await t.request("editor", "PATCH", `/api/articles/${p.id}`, { tags: ["x"] });
    expect(r.json()).toMatchObject({ error: "not_editable" });
  });

  it("maps names at push: creates missing tags, never categories (a warning instead)", async () => {
    const a = await seed();
    await t.request("editor", "PATCH", `/api/articles/${a.id}`, {
      categories: ["Guides", "Nowhere"],
      tags: ["Soil", "Brand new tag"],
    });
    const before = mock.categories.length;
    expect((await t.request("editor", "POST", `/api/articles/${a.id}/push`, {})).statusCode).toBe(
      202,
    );
    await runAll();
    const done = await reload(a.id);
    expect(done.status).toBe("pushed");
    const post = mock.posts.get(done.wpPostId as number);
    expect(post?.categories).toEqual([2]);
    const created = mock.tags.find((x) => x.name === "Brand new tag");
    expect(post?.tags).toEqual([10, created?.id]);
    expect(mock.categories).toHaveLength(before);
    expect((done.pushState as { warnings: string[] }).warnings.join(" ")).toContain(
      'Category "Nowhere" does not exist',
    );
  });
});

describe("views", () => {
  it("versions carry the author's username and a source label; measurements are facts", async () => {
    const a = await seed();
    const v = (await t.request("editor", "GET", `/api/articles/${a.id}/versions`)).json();
    expect(v.versions[0]).toMatchObject({
      author: t.editor.userId,
      author_username: t.editor.username,
      source: "human_edit",
      source_label: "Edited by hand",
    });
    const one = (await t.request("editor", "GET", `/api/articles/${a.id}/versions/1`)).json();
    expect(one).toMatchObject({
      author_username: t.editor.username,
      source_label: "Edited by hand",
    });

    const c = await t.request("editor", "POST", `/api/articles/${a.id}/measurements`, {});
    expect(c.statusCode).toBe(200);
    const m = c.json().measurements;
    expect(m.revision).toBe(1);
    expect(m.words).toBeGreaterThan(0);
    expect(m.h1_in_body).toBe(0);
    expect(m).not.toHaveProperty("passed");
  });

  it("suggestions carry their instruction", async () => {
    const a = await seed();
    await t.db.insert(suggestions).values({
      siteId: t.siteId,
      articleId: a.id,
      sectionKey: "intro",
      originalHtml: "<p>Plant tomatoes in spring.</p>",
      proposedHtml: "<p>Plant tomatoes in late spring.</p>",
      summary: "Made it later.",
      instruction: "Say late spring",
      baseVersionId: a.currentVersionId as string,
    });
    const d = (await t.request("editor", "GET", `/api/articles/${a.id}`)).json();
    expect(d.suggestions[0]).toMatchObject({ instruction: "Say late spring" });
  });

  it("list and detail expose the playbook version the article was written with", async () => {
    const a = await seed();
    const pv = await getCurrentVersion(t.db, t.siteId);
    const d = (await t.request("editor", "GET", `/api/articles/${a.id}`)).json();
    expect(d.article.playbook_version).toEqual({ id: pv.id, number: pv.number });
    const list = (await t.request("editor", "GET", "/api/articles")).json();
    const row = list.articles.find((x: { id: string }) => x.id === a.id);
    expect(row.playbook_version).toEqual({ id: pv.id, number: pv.number });
  });
});

describe("POST /api/articles/:id/refresh", () => {
  it("creates one refresh for the same post, pre-filled from the current text", async () => {
    const draft = await seed();
    expect(
      (await t.request("editor", "POST", `/api/articles/${draft.id}/refresh`, {})).json(),
    ).toMatchObject({ error: "not_pushed" });

    const a = await seed({ status: "pushed", wpPostId: 4242, html: "<p>Pushed text.</p>" });
    const unsynced = await t.request("editor", "POST", `/api/articles/${a.id}/refresh`, {});
    expect(unsynced.json()).toMatchObject({ error: "post_not_synced" });

    const [post] = await t.db
      .insert(wpPosts)
      .values({
        siteId: t.siteId,
        wpId: 4242,
        url: `${mock.baseUrl}/grow-tomatoes`,
        slug: "grow-tomatoes",
        title: "How to grow tomatoes",
        contentText: "Pushed text.",
        wordCount: 1838,
        status: "publish",
      })
      .returning();
    const res = await t.request("editor", "POST", `/api/articles/${a.id}/refresh`, {});
    expect(res.statusCode).toBe(202);
    const created = await reload(res.json().id);
    expect(created).toMatchObject({ kind: "refresh", refreshPostId: post?.id, status: "queued" });
    expect(created.attributes.refresh_of_article_id).toBe(a.id);
    expect(created.attributes.target_word_count).toBe(1850);
    const versions = await t.db
      .select()
      .from(articleVersions)
      .where(eq(articleVersions.articleId, created.id));
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ html: "<p>Pushed text.</p>", source: "import" });
    const [job] = await t.db.select().from(jobs).where(eq(jobs.subjectId, created.id));
    expect(job?.type).toBe("article.write");

    const again = await t.request("editor", "POST", `/api/articles/${a.id}/refresh`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "refresh_open", article_id: created.id });
    expect((await t.request("anon", "POST", `/api/articles/${a.id}/refresh`, {})).statusCode).toBe(
      401,
    );
  });
});
