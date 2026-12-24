import { and, desc, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WordPressClient } from "../src/connectors/wordpress/client.js";
import { WordPressMock } from "../src/connectors/wordpress/mock-server.js";
import {
  articleImages,
  articles,
  articleVersions,
  events,
  experiments,
  images,
  jobs,
  suggestions,
} from "../src/db/schema.js";
import { setConnection } from "../src/lib/connections.js";
import { storeMedia } from "../src/lib/media.js";
import { addVersion, markArticleFailed } from "../src/modules/articles/service.js";
import { getSiteProfile, saveSiteProfile } from "../src/modules/site/profile.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  articleRow,
  insertArticle,
  installWeb,
  jobRow,
  makeDue,
  queueWrite,
  reviewArticle,
  scripted,
} from "./articles-helpers.js";

/** Work of a person that must never be lost: around a push, in a conflict, on a retry. */

const mock = new WordPressMock();
let t: TestApp;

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
beforeEach(async () => {
  installWeb();
  mock.posts.clear();
  mock.clearLog();
  mock.clearFaults();
  await t.db.delete(jobs);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const url = (id: string, rest = "") => `/api/articles/${id}${rest}`;
const push = (id: string) => t.request("editor", "POST", url(id, "/push"));
const TEXT = "<h2>One</h2><p>First text.</p>";

async function save(id: string, body: Record<string, unknown>) {
  const { revision } = await articleRow(t, id);
  return t.request("editor", "PUT", url(id, "/content"), { base_revision: revision, ...body });
}

async function pushJob(id: string) {
  const [row] = await t.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.type, "wordpress.push"), eq(jobs.subjectId, id)))
    .orderBy(desc(jobs.createdAt))
    .limit(1);
  if (!row) throw new Error("no push job");
  return row;
}

async function runDue() {
  await makeDue(t);
  await t.runJobs();
}

const code = (error: unknown) => (error as { code?: string } | null)?.code;

async function versionsOf(id: string) {
  return t.db
    .select()
    .from(articleVersions)
    .where(eq(articleVersions.articleId, id))
    .orderBy(articleVersions.number);
}

let shade = 10;
async function seedImage() {
  shade += 5;
  const bytes = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: shade, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
  const stored = await storeMedia(t.mediaDir, bytes);
  const [img] = await t.db
    .insert(images)
    .values({
      siteId: t.siteId,
      storagePath: stored.fileName,
      mediaType: stored.media.mime,
      bytes: stored.bytes,
      sha256: stored.sha256,
      origin: "upload",
      status: "ready",
      altText: "A bin",
      description: "A bin",
    })
    .returning();
  if (!img) throw new Error("no image");
  return img;
}

async function seedSuggestion(articleId: string, baseVersionId: string) {
  const [row] = await t.db
    .insert(suggestions)
    .values({
      siteId: t.siteId,
      articleId,
      baseVersionId,
      sectionKey: "one",
      originalHtml: TEXT,
      proposedHtml: "<h2>One</h2><p>Proposed.</p>",
      summary: "s",
      instruction: "i",
    })
    .returning();
  if (!row) throw new Error("no suggestion");
  return row;
}

describe("while a push is queued or running", () => {
  it("refuses every change to what is pushed and allows the rest", async () => {
    const { article, version } = await reviewArticle(t, TEXT);
    const img = await seedImage();
    await t.db
      .insert(articleImages)
      .values({ siteId: t.siteId, articleId: article.id, imageId: img.id, slot: "featured" });
    const s1 = await seedSuggestion(article.id, version.id);
    expect((await push(article.id)).statusCode).toBe(202);

    const changes: ["PUT" | "PATCH" | "POST", string, Record<string, unknown>?][] = [
      ["PUT", url(article.id, "/content"), { base_revision: article.revision, html: "<p>x</p>" }],
      ["PATCH", url(article.id), { tags: ["a"] }],
      ["POST", url(article.id, "/versions/1/restore"), {}],
      ["POST", url(article.id, `/suggestions/${s1.id}/accept`), {}],
      ["POST", url(article.id, "/suggestions/accept-all"), {}],
      ["POST", url(article.id, "/archive"), {}],
      ["PUT", url(article.id, "/images"), { featured: null, inline: [] }],
      ["PATCH", `/api/images/${img.id}`, { alt_text: "Another text" }],
    ];
    for (const status of ["queued", "running"] as const) {
      await t.db.update(jobs).set({ status }).where(eq(jobs.subjectId, article.id));
      for (const [method, path, body] of changes) {
        const res = await t.request("editor", method, path, body);
        expect([method, path, res.statusCode, res.json()]).toEqual([
          method,
          path,
          409,
          { error: "push_running" },
        ]);
      }
    }
    expect((await articleRow(t, article.id)).revision).toBe(article.revision);
    expect((await t.request("editor", "GET", url(article.id))).statusCode).toBe(200);
    const comment = await t.request("editor", "POST", url(article.id, "/comments"), {
      section_key: "one",
      body: "Later",
    });
    expect(comment.statusCode).toBe(201);
    const reject = await t.request(
      "editor",
      "POST",
      url(article.id, `/suggestions/${s1.id}/reject`),
    );
    expect(reject.statusCode).toBe(200);
    // Tags of an image are not part of a push.
    const tags = await t.request("editor", "PATCH", `/api/images/${img.id}`, { tags: ["bin"] });
    expect(tags.statusCode).toBe(200);

    await t.db.update(jobs).set({ status: "queued" }).where(eq(jobs.subjectId, article.id));
    await runDue();
    expect((await articleRow(t, article.id)).status).toBe("pushed");
  });

  it("refuses a save and an archive that arrive in the middle of the push", async () => {
    const { article } = await reviewArticle(t, TEXT);
    const answers: unknown[] = [];
    const original = WordPressClient.prototype.createDraft;
    vi.spyOn(WordPressClient.prototype, "createDraft").mockImplementation(async function (
      this: WordPressClient,
      fields,
    ) {
      answers.push((await save(article.id, { html: "<p>Late edit</p>" })).json());
      answers.push((await t.request("editor", "POST", url(article.id, "/archive"))).json());
      return original.call(this, fields);
    });
    await push(article.id);
    await runDue();
    expect(answers).toEqual([{ error: "push_running" }, { error: "push_running" }]);
    expect((await articleRow(t, article.id)).status).toBe("pushed");
    expect(await versionsOf(article.id)).toHaveLength(1);
  });
});

describe("a push of an article that changed", () => {
  it("stops when the article changed between the click and the start of the job", async () => {
    const { article } = await reviewArticle(t, TEXT);
    await push(article.id);
    await addVersion(t.db, {
      siteId: t.siteId,
      articleId: article.id,
      html: "<p>Not approved</p>",
      source: "human_edit",
    });
    await runDue();
    const job = await pushJob(article.id);
    expect(job.status).toBe("failed");
    expect(code(job.error)).toBe("changed_since_push");
    expect(mock.posts.size).toBe(0);
    expect((await articleRow(t, article.id)).status).toBe("review");
  });

  it("is not marked as pushed when it changed during the run; the next push updates the same draft", async () => {
    const { article } = await reviewArticle(t, TEXT);
    const original = WordPressClient.prototype.createDraft;
    const spy = vi
      .spyOn(WordPressClient.prototype, "createDraft")
      .mockImplementation(async function (this: WordPressClient, fields) {
        const post = await original.call(this, fields);
        await addVersion(t.db, {
          siteId: t.siteId,
          articleId: article.id,
          html: "<p>Newer text</p>",
          source: "human_edit",
        });
        return post;
      });
    await push(article.id);
    await runDue();
    expect(code((await pushJob(article.id)).error)).toBe("changed_since_push");
    expect((await articleRow(t, article.id)).status).toBe("review");
    expect(mock.posts.size).toBe(1);

    spy.mockRestore();
    expect((await push(article.id)).statusCode).toBe(202);
    await runDue();
    expect((await articleRow(t, article.id)).status).toBe("pushed");
    expect(mock.posts.size).toBe(1);
    expect([...mock.posts.values()][0]?.content).toContain("Newer text");
  });

  it("does not undo an archive that happened during the run", async () => {
    const { article } = await reviewArticle(t, TEXT);
    const original = WordPressClient.prototype.createDraft;
    vi.spyOn(WordPressClient.prototype, "createDraft").mockImplementation(async function (
      this: WordPressClient,
      fields,
    ) {
      await t.db.update(articles).set({ status: "archived" }).where(eq(articles.id, article.id));
      return original.call(this, fields);
    });
    await push(article.id);
    await runDue();
    expect(code((await pushJob(article.id)).error)).toBe("changed_since_push");
    expect((await articleRow(t, article.id)).status).toBe("archived");
  });

  /** Creates the WordPress draft, then fails for good in the SEO step. */
  async function failInSeoStep(id: string) {
    await saveSiteProfile(t.db, t.siteId, {
      ...(await getSiteProfile(t.db, t.siteId)),
      seo_plugin: "yoast",
    });
    await push(id);
    await t.db.update(jobs).set({ maxAttempts: 1 }).where(eq(jobs.subjectId, id));
    // The SEO step first asks WordPress which plugins it has.
    mock.failNext(50, 503, /^GET \/?$/);
    await runDue();
    mock.clearFaults();
    const job = await pushJob(id);
    expect(job.status).toBe("failed");
    expect(job.steps.find((x) => x.name === "post")?.status).toBe("succeeded");
    return job;
  }

  it("a job retried after an edit does not reuse the post step of the old text", async () => {
    const { article } = await reviewArticle(t, TEXT);
    const job = await failInSeoStep(article.id);
    expect((await save(article.id, { html: "<p>Edited after</p>" })).statusCode).toBe(200);
    expect((await t.request("editor", "POST", `/api/jobs/${job.id}/retry`)).statusCode).toBe(200);
    await runDue();
    expect(code((await pushJob(article.id)).error)).toBe("changed_since_push");
    expect((await articleRow(t, article.id)).status).toBe("review");

    await push(article.id);
    await runDue();
    expect((await articleRow(t, article.id)).status).toBe("pushed");
    expect(mock.posts.size).toBe(1);
    expect([...mock.posts.values()][0]?.content).toContain("Edited after");
  });

  it("notices another featured image, which does not move the revision", async () => {
    const { article } = await reviewArticle(t, TEXT);
    const job = await failInSeoStep(article.id);
    const img = await seedImage();
    const put = await t.request("editor", "PUT", url(article.id, "/images"), {
      featured: img.id,
      inline: [],
    });
    expect(put.statusCode).toBe(200);
    expect((await articleRow(t, article.id)).revision).toBe(article.revision);
    await t.request("editor", "POST", `/api/jobs/${job.id}/retry`);
    await runDue();
    expect(code((await pushJob(article.id)).error)).toBe("changed_since_push");
  });

  it("a job from before the upgrade pins what it reads first, across retries", async () => {
    const { article } = await reviewArticle(t, TEXT);
    const job = await t.ctx.enqueue({
      siteId: t.siteId,
      type: "wordpress.push",
      payload: { articleId: article.id },
      subjectType: "article",
      subjectId: article.id,
    });
    mock.failNext(1, 503, /POST \/wp\/v2\/posts$/);
    await runDue();
    expect((await jobRow(t, job.id)).status).toBe("queued");
    await t.db
      .update(articles)
      .set({ revision: article.revision + 1 })
      .where(eq(articles.id, article.id));
    await runDue();
    expect(code((await jobRow(t, job.id)).error)).toBe("changed_since_push");
  });

  it("a replay after the last update was committed changes nothing", async () => {
    const { article } = await reviewArticle(t, TEXT);
    await push(article.id);
    await runDue();
    const done = await articleRow(t, article.id);
    expect(done.status).toBe("pushed");
    const job = await pushJob(article.id);
    // The worker died between the commit and recording the result.
    await t.db.update(jobs).set({ status: "queued", finishedAt: null }).where(eq(jobs.id, job.id));
    await runDue();
    expect((await jobRow(t, job.id)).result).toMatchObject({ already_pushed: true });
    expect(await articleRow(t, article.id)).toEqual(done);
    expect(mock.posts.size).toBe(1);
  });
});

describe("two tabs", () => {
  it("a second tab with old tags gets stale_version", async () => {
    const { article } = await reviewArticle(t, TEXT);
    for (const [field, value] of [
      ["tags", ["soil"]],
      ["categories", ["Guides"]],
      ["target_word_count", 900],
    ] as const) {
      const before = await articleRow(t, article.id);
      const patch = (v: unknown) =>
        t.request("editor", "PATCH", url(article.id), {
          base_revision: before.revision,
          [field]: v,
        });
      const first = await patch(value);
      expect(first.json().revision).toBe(before.revision + 1);
      const second = await patch(field === "target_word_count" ? 500 : ["other"]);
      expect(second.statusCode).toBe(409);
      expect(second.json()).toMatchObject({
        error: "stale_version",
        current_revision: before.revision + 1,
      });
      expect((await articleRow(t, article.id)).attributes[field]).toEqual(value);
    }
    const changed = await t.db
      .select({ data: events.data })
      .from(events)
      .where(and(eq(events.subjectId, article.id), eq(events.type, "article.details_changed")));
    expect(changed.map((c) => c.data.affects_measurements)).toEqual([false, false, false]);
  });

  it("force_new_version keeps the replaced text in the history", async () => {
    const { article } = await reviewArticle(t, TEXT);
    const first = await save(article.id, { html: "<p>Tab one</p>" });
    const kept = await save(article.id, { html: "<p>Tab two</p>", force_new_version: true });
    expect(kept.json()).toMatchObject({
      created_version: true,
      version_number: first.json().version_number + 1,
    });
    // The same text again adds nothing.
    const same = await save(article.id, { html: "<p>Tab two</p>", force_new_version: true });
    expect(same.json().created_version).toBe(false);
    expect((await versionsOf(article.id)).map((v) => v.html)).toEqual([
      expect.any(String),
      "<p>Tab one</p>",
      "<p>Tab two</p>",
    ]);
  });

  it("a suggestion is decided once", async () => {
    const { article, version } = await reviewArticle(t, TEXT);
    const s = await seedSuggestion(article.id, version.id);
    const answers = await Promise.all(
      ["accept", "reject"].map((a) =>
        t.request("editor", "POST", url(article.id, `/suggestions/${s.id}/${a}`)),
      ),
    );
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
    const [row] = await t.db.select().from(suggestions).where(eq(suggestions.id, s.id));
    const accepted = answers[0]?.statusCode === 200;
    expect(row?.status).toBe(accepted ? "accepted" : "rejected");
    expect(await versionsOf(article.id)).toHaveLength(accepted ? 2 : 1);
  });
});

describe("writing a failed article again", () => {
  const retry = (id: string, body?: Record<string, unknown>) =>
    t.request("editor", "POST", url(id, "/retry"), body);

  async function failedArticle() {
    const s = scripted(t, { draft: { error: new Error("service down") } });
    const { article, job } = await queueWrite(t, {}, { maxAttempts: 1 });
    await t.runJobs();
    expect((await articleRow(t, article.id)).status).toBe("failed");
    return { s, article, job };
  }

  it("without edits it starts at once, as before", async () => {
    const { s, article } = await failedArticle();
    s.set({});
    const res = await retry(article.id);
    expect(res.statusCode).toBe(202);
    await t.runJobs();
    expect((await articleRow(t, article.id)).status).toBe("review");
  });

  it("asks before it replaces a person's text, then keeps text and fields", async () => {
    const { s, article, job } = await failedArticle();
    const saved = await save(article.id, {
      html: "<p>Written by a person.</p>",
      slug: "my-slug",
      excerpt: "My excerpt",
      meta_title: "My title",
      meta_description: "My description",
    });
    expect(saved.statusCode).toBe(200);
    for (const res of [
      await retry(article.id),
      await retry(article.id, { replace_edits: false }),
      await t.request("editor", "POST", `/api/jobs/${job.id}/retry`),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([409, { error: "has_edits" }]);
    }
    expect((await articleRow(t, article.id)).status).toBe("failed");
    expect((await jobRow(t, job.id)).status).toBe("failed");

    s.set({});
    expect((await retry(article.id, { replace_edits: true })).statusCode).toBe(202);
    await t.runJobs();
    const after = await articleRow(t, article.id);
    expect(after.status).toBe("review");
    expect(after.metaTitle).not.toBe("My title");
    expect((await versionsOf(article.id)).map((v) => v.html)).toContain(
      "<p>Written by a person.</p>",
    );
    const [event] = await t.db
      .select()
      .from(events)
      .where(and(eq(events.subjectId, article.id), eq(events.type, "article.retried")));
    expect(event?.data.replaced_edits).toMatchObject({
      slug: "my-slug",
      excerpt: "My excerpt",
      meta_title: "My title",
      meta_description: "My description",
    });
  });

  it("notices edits to the fields or the details alone", async () => {
    const a = (await failedArticle()).article;
    await save(a.id, { meta_title: "Only this" });
    expect((await retry(a.id)).json()).toEqual({ error: "has_edits" });
    const b = (await failedArticle()).article;
    await t.request("editor", "PATCH", url(b.id), { slug: "mine" });
    expect((await retry(b.id)).json()).toEqual({ error: "has_edits" });
  });

  it("reads the audit log for articles that failed before the revision was stored", async () => {
    const { article } = await failedArticle();
    await t.db
      .update(articles)
      .set({ attributes: sql`${articles.attributes} - 'writer_revision'` })
      .where(eq(articles.id, article.id));
    await save(article.id, { html: "<p>Mine</p>" });
    expect((await retry(article.id)).json()).toEqual({ error: "has_edits" });

    const old = await insertArticle(t, { status: "failed" });
    scripted(t);
    expect((await retry(old.id)).statusCode).toBe(202);
  });

  it("counts edits made before a writer that never started", async () => {
    const article = await insertArticle(t);
    await t.request("editor", "PATCH", url(article.id), { meta_title: "Mine" });
    await markArticleFailed(t.db, t.siteId, article.id, "Writing was cancelled.", false);
    expect((await retry(article.id)).json()).toEqual({ error: "has_edits" });
  });
});

describe("attributes changed while the writer runs", () => {
  it("keeps an experiment tag set during the draft call", async () => {
    const [experiment] = await t.db
      .insert(experiments)
      .values({ siteId: t.siteId, name: "Length", dimension: "length" })
      .returning();
    if (!experiment) throw new Error("no experiment");
    const { article } = await queueWrite(t);
    const s = scripted(t);
    const { llm } = t.ctx;
    vi.spyOn(t.ctx, "llm").mockImplementation((input) => {
      const real = llm(input);
      return {
        ...real,
        generateObject: async (req) => {
          const res = await real.generateObject(req);
          if (s.count("draft") === 1 && s.count("seo") === 0) {
            const path = url(article.id, "/experiment-tag");
            const body = { experiment_id: experiment.id, value: "b" };
            expect((await t.request("admin", "PATCH", path, body)).statusCode).toBe(200);
          }
          return res;
        },
      };
    });
    await t.runJobs();
    const after = await articleRow(t, article.id);
    expect(after.status).toBe("review");
    expect(after.attributes).toMatchObject({
      experiment: { [experiment.id]: "b" },
      sources_heading: null,
      editor_verdict: "approve",
    });
  });
});
