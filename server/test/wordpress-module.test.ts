import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WordPressMock } from "../src/connectors/wordpress/mock-server.js";
import {
  articleImages,
  articles,
  articleVersions,
  connections,
  documents,
  embeddings,
  events,
  images,
  jobs,
  schedules,
  wpPosts,
} from "../src/db/schema.js";
import { setConnection } from "../src/lib/connections.js";
import { storeMedia } from "../src/lib/media.js";
import imagesModule from "../src/modules/images/index.js";
import siteModule from "../src/modules/site/index.js";
import { saveSiteProfile } from "../src/modules/site/profile.js";
import { MIN_POST_WORDS, MIN_VOICE_POSTS } from "../src/modules/voice/distill.js";
import wordpressModule from "../src/modules/wordpress/index.js";
import { createTestApp, type TestApp } from "./app.js";

const mock = new WordPressMock();
let t: TestApp;

async function png(color: string): Promise<Buffer> {
  return sharp({ create: { width: 4, height: 4, channels: 3, background: color } })
    .png()
    .toBuffer();
}

async function connect(opts: { password?: string } = {}) {
  await setConnection(t.ctx, t.siteId, "wordpress", {
    config: { base_url: mock.baseUrl, username: mock.username },
    secret: opts.password ?? mock.password,
  });
}

async function lastJob(type: string) {
  const rows = await t.db.select().from(jobs).where(eq(jobs.type, type));
  return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
}

async function setSeoPlugin(plugin: "none" | "yoast") {
  await saveSiteProfile(t.db, t.siteId, {
    site_name: "S",
    site_url: "",
    language: "en",
    audience: "",
    voice_notes: "",
    topics_to_cover: [],
    topics_to_avoid: [],
    seed_topics: [],
    cta: null,
    image_style: "",
    seo_plugin: plugin,
    label_generated_images: true,
    outline_review: false,
  });
}

async function runAll() {
  await t.db
    .update(jobs)
    .set({ runAfter: new Date(0) })
    .where(eq(jobs.status, "queued"));
  await t.runJobs();
}

beforeAll(async () => {
  await mock.start();
  t = await createTestApp({ modules: [siteModule, wordpressModule, imagesModule] });
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
  await mock.stop();
});
beforeEach(async () => {
  mock.posts.clear();
  mock.media.clear();
  mock.autosaves.clear();
  mock.clearLog();
  mock.clearFaults();
  mock.autosavesEnabled = true;
  await t.db.delete(connections);
  await t.db.delete(articles);
  await t.db.delete(articleImages);
  await t.db.delete(images);
  await t.db.delete(wpPosts);
  await t.db.delete(jobs);
});

describe("connection routes", () => {
  it("has no connection at first and needs a login", async () => {
    const r = await t.request("admin", "GET", "/api/wordpress/connection");
    expect(r.json()).toEqual({ connection: null });
    expect((await t.request("anon", "GET", "/api/wordpress/connection")).statusCode).toBe(401);
  });

  it("an editor cannot change, test or remove the connection", async () => {
    const body = {
      base_url: mock.baseUrl,
      username: mock.username,
      application_password: mock.password,
    };
    expect((await t.request("editor", "PUT", "/api/wordpress/connection", body)).statusCode).toBe(
      403,
    );
    expect((await t.request("editor", "DELETE", "/api/wordpress/connection")).statusCode).toBe(403);
    expect((await t.request("editor", "POST", "/api/wordpress/connection/test")).statusCode).toBe(
      403,
    );
    expect((await t.request("editor", "POST", "/api/wordpress/sync")).statusCode).toBe(403);
  });

  it("tests, saves and never returns the password", async () => {
    const put = await t.request("admin", "PUT", "/api/wordpress/connection", {
      base_url: `${mock.baseUrl}/`,
      username: mock.username,
      application_password: mock.password,
    });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain(mock.password);
    const conn = put.json().connection;
    expect(conn).toMatchObject({
      base_url: mock.baseUrl,
      has_password: true,
      status: "ok",
      site_name: "Mock Site",
    });
    for (const as of ["admin", "editor"] as const) {
      const get = await t.request(as, "GET", "/api/wordpress/connection");
      expect(get.body).not.toContain(mock.password);
      expect(get.json().connection.has_password).toBe(true);
    }
    const [row] = await t.db.select().from(connections);
    expect(JSON.stringify(row)).not.toContain(mock.password);
    const test = await t.request("admin", "POST", "/api/wordpress/connection/test");
    expect(test.json()).toMatchObject({ ok: true, seo_plugins: { yoast: true } });
    expect(test.body).not.toContain(mock.password);
  });

  it("does not save a connection that fails the test, unless skip_test is set", async () => {
    const body = {
      base_url: mock.baseUrl,
      username: mock.username,
      application_password: "bad bad bad",
    };
    const bad = await t.request("admin", "PUT", "/api/wordpress/connection", body);
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ error: "connection_failed", code: "unauthorized" });
    expect(bad.body).not.toContain("bad bad bad");
    expect((await t.db.select().from(connections)).length).toBe(0);
    const skipped = await t.request(
      "admin",
      "PUT",
      "/api/wordpress/connection?skip_test=true",
      body,
    );
    expect(skipped.statusCode).toBe(200);
    expect(skipped.json().connection.status).toBe("unknown");
  });

  it("lets an admin replace a password stored under another APP_SECRET", async () => {
    await setConnection(
      { db: t.db, config: { appSecret: "an-older-app-secret-".repeat(3) } },
      t.siteId,
      "wordpress",
      {
        config: { base_url: mock.baseUrl, username: mock.username },
        secret: mock.password,
      },
    );
    const without = await t.request("admin", "PUT", "/api/wordpress/connection", {
      base_url: mock.baseUrl,
      username: mock.username,
    });
    expect(without.statusCode).toBe(400);
    expect(without.json()).toMatchObject({ error: "password_required" });
    expect(without.json().message).toContain("APP_SECRET");
    const put = await t.request("admin", "PUT", "/api/wordpress/connection", {
      base_url: mock.baseUrl,
      username: mock.username,
      application_password: mock.password,
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().connection).toMatchObject({ has_password: true, status: "ok" });
    const test = await t.request("admin", "POST", "/api/wordpress/connection/test");
    expect(test.json()).toMatchObject({ ok: true });
  });

  it("keeps the stored password when none is sent, rejects bad URLs, deletes", async () => {
    await connect();
    const keep = await t.request("admin", "PUT", "/api/wordpress/connection", {
      base_url: mock.baseUrl,
      username: mock.username,
    });
    expect(keep.statusCode).toBe(200);
    const badUrl = await t.request("admin", "PUT", "/api/wordpress/connection", {
      base_url: "ftp://x",
      username: "a",
      application_password: "b",
    });
    expect(badUrl.statusCode).toBe(400);
    expect((await t.request("admin", "DELETE", "/api/wordpress/connection")).statusCode).toBe(204);
    expect(
      (await t.request("admin", "GET", "/api/wordpress/connection")).json().connection,
    ).toBeNull();
  });
});

describe("sync", () => {
  it("ends quietly when there is no connection, and is scheduled daily by default", async () => {
    await t.ctx.enqueue({ siteId: t.siteId, type: "wordpress.sync", payload: {} });
    await t.runJobs();
    const job = await lastJob("wordpress.sync");
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toEqual({ skipped: "not_connected" });
    expect((await t.request("admin", "POST", "/api/wordpress/sync")).statusCode).toBe(409);

    await t.syncSchedules();
    const [s] = await t.db.select().from(schedules).where(eq(schedules.key, "wordpress.sync"));
    expect(s).toMatchObject({ enabled: true, intervalSeconds: 86400, jobType: "wordpress.sync" });
  });

  it("syncs across pages, goes incremental, and removes deleted posts on a full run", async () => {
    await connect();
    for (let i = 0; i < 105; i += 1) {
      mock.addPost({
        title: `Post ${i}`,
        content: `<p>Words about topic ${i}.</p>`,
        categories: [2],
        tags: [10],
        modified: new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 19),
      });
    }
    const draft = mock.addPost({ title: "A draft", status: "draft" });
    const res = await t.request("admin", "POST", "/api/wordpress/sync");
    expect(res.statusCode).toBe(202);
    await runAll();
    const first = await lastJob("wordpress.sync");
    expect(first?.status).toBe("succeeded");
    expect(first?.result).toMatchObject({ full: true, upserted: 105, removed: 0 });
    const rows = await t.db.select().from(wpPosts);
    expect(rows).toHaveLength(105);
    expect(rows.some((r) => r.wpId === draft.id)).toBe(false);
    const sample = rows.find((r) => r.title === "Post 7");
    expect(sample).toMatchObject({ status: "publish", wordCount: 4 });
    expect(sample?.contentText).toBe("Words about topic 7.");
    expect(sample?.categories).toEqual([{ id: 2, name: "Guides", slug: "guides" }]);
    expect(sample?.tags).toEqual([{ id: 10, name: "soil", slug: "soil" }]);
    expect(sample?.publishedAt).toBeInstanceOf(Date);

    // Embeddings follow the sync when the embeddings role can run.
    const emb = (first as { result: { embeddings: { available: boolean } } }).result.embeddings;
    expect(emb.available).toBe(true);
    expect(
      (await t.db.select().from(embeddings)).filter((e) => e.subjectType === "wp_post"),
    ).toHaveLength(105);

    // Incremental run: the changed post, the new post and the newest old post (cursor overlap).
    mock.addPost({
      title: "Fresh",
      content: "<p>Brand new.</p>",
      modified: new Date().toISOString().slice(0, 19),
    });
    const changed = [...mock.posts.values()].find((p) => p.title === "Post 3");
    if (changed) {
      changed.title = "Post 3 renamed";
      changed.modified = new Date().toISOString().slice(0, 19);
    }
    mock.clearLog();
    await t.ctx.enqueue({ siteId: t.siteId, type: "wordpress.sync", payload: {} });
    await runAll();
    const second = await lastJob("wordpress.sync");
    expect(second?.result).toMatchObject({ full: false, upserted: 3, removed: 0 });
    expect(mock.requests(/GET \/wp\/v2\/posts$/)[0]?.query.modified_after).toBeTruthy();
    expect((await t.db.select().from(wpPosts)).length).toBe(106);
    expect(
      (await t.db.select().from(wpPosts).where(eq(wpPosts.title, "Post 3 renamed"))).length,
    ).toBe(1);

    // A full run drops posts that no longer exist.
    const gone = [...mock.posts.values()].find((p) => p.title === "Post 9");
    if (gone) mock.removePost(gone.id);
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await runAll();
    const third = await lastJob("wordpress.sync");
    expect(third?.result).toMatchObject({ full: true, removed: 1 });
    expect((await t.db.select().from(wpPosts)).length).toBe(105);
  });

  it("serves synced posts with search and paging, and live taxonomies", async () => {
    await connect();
    for (let i = 0; i < 30; i += 1)
      mock.addPost({ title: i < 3 ? `Tomato guide ${i}` : `Other ${i}`, content: "x" });
    await t.request("admin", "POST", "/api/wordpress/sync");
    await runAll();
    const all = (await t.request("editor", "GET", "/api/wordpress/posts")).json();
    expect(all).toMatchObject({ total: 30, page: 1, page_size: 25 });
    expect(all.posts).toHaveLength(25);
    expect(
      (await t.request("editor", "GET", "/api/wordpress/posts?page=2")).json().posts,
    ).toHaveLength(5);
    const q = (await t.request("editor", "GET", "/api/wordpress/posts?q=tomato")).json();
    expect(q.total).toBe(3);
    expect((await t.request("editor", "GET", "/api/wordpress/posts?q=100%25")).json().total).toBe(
      0,
    );
    expect((await t.request("editor", "GET", "/api/wordpress/posts?page=0")).statusCode).toBe(400);
    const tax = (await t.request("editor", "GET", "/api/wordpress/taxonomies")).json();
    expect(tax.connected).toBe(true);
    expect(tax.categories.map((c: { name: string }) => c.name)).toContain("Guides");
  });
});

type SeedOptions = {
  kind?: "new" | "refresh";
  refreshPostId?: string;
  status?: "review" | "queued";
  html?: string;
  metaTitle?: string;
  metaDescription?: string;
  attributes?: Record<string, unknown>;
};

async function seedImage(color: string, alt: string) {
  const stored = await storeMedia(t.mediaDir, await png(color));
  const [img] = await t.db
    .insert(images)
    .values({
      siteId: t.siteId,
      storagePath: stored.fileName,
      mediaType: stored.media.mime,
      bytes: stored.bytes,
      sha256: stored.sha256,
      origin: "generated",
      status: "ready",
      altText: alt,
      description: alt,
    })
    .returning();
  if (!img) throw new Error("no image");
  return img;
}

async function seedArticle(opts: SeedOptions = {}) {
  const [a] = await t.db
    .insert(articles)
    .values({
      siteId: t.siteId,
      title: "How to grow tomatoes",
      slug: "grow-tomatoes",
      targetKeyword: "grow tomatoes",
      status: opts.status ?? "review",
      kind: opts.kind ?? "new",
      refreshPostId: opts.refreshPostId ?? null,
      excerpt: "A short excerpt.",
      metaTitle: opts.metaTitle ?? "Grow tomatoes | Garden",
      metaDescription: opts.metaDescription ?? "Learn how to grow tomatoes.",
      attributes: opts.attributes ?? {},
    })
    .returning();
  if (!a) throw new Error("no article");
  const html = opts.html ?? "<h2>Intro</h2><p>Plant them in spring.</p>";
  await t.db.insert(articleVersions).values({
    siteId: t.siteId,
    articleId: a.id,
    number: 1,
    html: "<p>old</p>",
    source: "ai_draft",
  });
  const [v2] = await t.db
    .insert(articleVersions)
    .values({ siteId: t.siteId, articleId: a.id, number: 2, html, source: "human_edit" })
    .returning();
  await t.db.update(articles).set({ currentVersionId: v2?.id }).where(eq(articles.id, a.id));
  return a;
}

async function pushArticle(id: string) {
  const res = await t.request("editor", "POST", `/api/articles/${id}/push`);
  return res;
}

async function reload(id: string) {
  const [a] = await t.db.select().from(articles).where(eq(articles.id, id));
  if (!a) throw new Error("gone");
  return a;
}

describe("seo plugin flags", () => {
  it("use one spelling (rank_math) and still read the old rankMath", async () => {
    await setConnection(t.ctx, t.siteId, "wordpress", {
      config: {
        base_url: mock.baseUrl,
        username: mock.username,
        seo_plugins: { yoast: false, rankMath: true, aioseo: false },
      },
      secret: mock.password,
    });
    const r = await t.request("admin", "GET", "/api/wordpress/connection");
    expect(r.json().connection.seo_plugins).toEqual({
      yoast: false,
      rank_math: true,
      aioseo: false,
    });
  });
});

describe("push", () => {
  it("pushes a draft: images by identity, featured image, categories, Yoast fields", async () => {
    await connect();
    await setSeoPlugin("yoast");
    const blue = await seedImage("#0000ff", "Blue square");
    const red = await seedImage("#ff0000", "Red square");
    const html =
      `<h2>Intro</h2><p>Text</p><img src="/media/${blue.storagePath}" alt="Blue square">` +
      `<h2>More</h2><img src="/media/${red.storagePath}" alt="Red square">` +
      `<p>Again</p><img src="/media/${blue.storagePath}" alt="Blue square">`;
    const a = await seedArticle({
      html,
      attributes: { categories: ["guides", 1], tags: ["Soil", "Nope"] },
    });
    await t.db.insert(articleImages).values([
      { siteId: t.siteId, articleId: a.id, imageId: blue.id, slot: "featured", position: 0 },
      { siteId: t.siteId, articleId: a.id, imageId: red.id, slot: "inline", position: 1 },
      { siteId: t.siteId, articleId: a.id, imageId: blue.id, slot: "inline", position: 2 },
    ]);

    const res = await pushArticle(a.id);
    expect(res.statusCode).toBe(202);
    const dup = await pushArticle(a.id);
    expect(dup.json().job_id).toBe(res.json().job_id);
    await runAll();

    const job = await lastJob("wordpress.push");
    expect(job?.status).toBe("succeeded");
    const done = await reload(a.id);
    expect(done).toMatchObject({ status: "pushed" });
    expect(done.wpPostId).toBeTypeOf("number");
    expect(done.wpUrl).toContain(mock.baseUrl);
    expect(done.wpEditUrl).toBe(
      `${mock.baseUrl}/wp-admin/post.php?post=${done.wpPostId}&action=edit`,
    );
    expect(done.pushedAt).toBeInstanceOf(Date);

    const post = mock.posts.get(done.wpPostId as number);
    expect(post?.status).toBe("draft");
    expect(post?.slug).toBe("grow-tomatoes");
    expect(post?.content).not.toContain("/media/");
    expect(mock.media.size).toBe(2);
    const blueMedia = [...mock.media.values()].find((m) => m.altText === "Blue square");
    const redMedia = [...mock.media.values()].find((m) => m.altText === "Red square");
    const blueUrl = `${mock.baseUrl}/wp-content/uploads/${blueMedia?.file}`;
    const redUrl = `${mock.baseUrl}/wp-content/uploads/${redMedia?.file}`;
    expect(post?.content.split(blueUrl)).toHaveLength(3);
    expect(post?.content.split(redUrl)).toHaveLength(2);
    expect(post?.featuredMedia).toBe(blueMedia?.id);
    expect(post?.categories).toEqual([2, 1]);
    // "Soil" matched the existing tag; the missing tag "Nope" was created.
    const nope = mock.tags.find((x) => x.name === "Nope");
    expect(nope).toBeDefined();
    expect(post?.tags).toEqual([10, nope?.id]);
    expect(post?.meta).toMatchObject({
      _yoast_wpseo_title: "Grow tomatoes | Garden",
      _yoast_wpseo_metadesc: "Learn how to grow tomatoes.",
      _yoast_wpseo_focuskw: "grow tomatoes",
    });
    expect(done.pushState).toMatchObject({ phase: "finalized", seo: { written: true } });
    expect((done.pushState as { warnings: string[] }).warnings.join(" ")).not.toContain("Tag");

    const [imgRow] = await t.db.select().from(images).where(eq(images.id, blue.id));
    expect(imgRow?.wpMediaId).toBe(blueMedia?.id);
    expect(
      await t.db.select().from(articleVersions).where(eq(articleVersions.articleId, a.id)),
    ).toHaveLength(2);
    const ev = await t.db
      .select()
      .from(events)
      .where(and(eq(events.type, "article.pushed"), eq(events.subjectId, a.id)));
    expect(ev).toHaveLength(1);
    // Nothing was published by us.
    expect(mock.log.some((r) => JSON.stringify(r.body ?? {}).includes('"status":"publish"'))).toBe(
      false,
    );

    // A second push of the same article is refused: it is no longer in review.
    expect((await pushArticle(a.id)).statusCode).toBe(409);
  });

  it("refuses articles that are not in review and unknown articles", async () => {
    await connect();
    const queued = await seedArticle({ status: "queued" });
    const r = await pushArticle(queued.id);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: "not_in_review" });
    expect((await pushArticle("00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
    expect((await t.request("anon", "POST", `/api/articles/${queued.id}/push`)).statusCode).toBe(
      401,
    );
    await t.db.delete(connections);
    const ok = await seedArticle();
    expect((await pushArticle(ok.id)).json()).toMatchObject({ error: "not_connected" });
  });

  it("a crash after the post was created creates no second post on retry", async () => {
    await connect();
    const a = await seedArticle();
    // The post is created, then the connection is cut before the answer arrives.
    mock.dropResponse(/POST \/wp\/v2\/posts$/);
    await pushArticle(a.id);
    await runAll();
    const first = await lastJob("wordpress.push");
    expect(first?.status).toBe("queued");
    expect(first?.attempts).toBe(1);
    expect(mock.posts.size).toBe(1);
    const mid = await reload(a.id);
    expect(mid.status).toBe("review");
    expect(mid.pushState).toMatchObject({ phase: "intent" });

    await runAll();
    const second = await lastJob("wordpress.push");
    expect(second?.status).toBe("succeeded");
    expect(mock.posts.size).toBe(1);
    const done = await reload(a.id);
    expect(done.status).toBe("pushed");
    expect(done.wpPostId).toBe([...mock.posts.keys()][0]);
    expect(mock.requests(/POST \/wp\/v2\/posts$/)).toHaveLength(1);
  });

  it("retry after a failure later in the job updates the same post", async () => {
    await connect();
    const a = await seedArticle();
    mock.failNext(1, 400, /POST \/wp\/v2\/posts$/);
    await pushArticle(a.id);
    await runAll();
    expect((await lastJob("wordpress.push"))?.status).toBe("failed");
    expect(mock.posts.size).toBe(0);
    expect((await reload(a.id)).status).toBe("review");
    // Pushing again is allowed and keeps the same intent token.
    const token = (await reload(a.id)).pushState as { token: string };
    await pushArticle(a.id);
    await runAll();
    expect((await reload(a.id)).pushState).toMatchObject({
      token: token.token,
      phase: "finalized",
    });
    expect(mock.posts.size).toBe(1);
  });

  it("an image upload failure fails the job and creates no post", async () => {
    await connect();
    const img = await seedImage("#00ff00", "Green");
    const a = await seedArticle({
      html: `<p>x</p><img src="/media/${img.storagePath}" alt="Green">`,
    });
    await t.db
      .insert(articleImages)
      .values({ siteId: t.siteId, articleId: a.id, imageId: img.id, slot: "inline" });
    mock.mediaRejectStatus = 413;
    await pushArticle(a.id);
    await runAll();
    const job = await lastJob("wordpress.push");
    expect(job?.status).toBe("failed");
    expect(JSON.stringify(job?.error)).toContain("Image upload failed");
    expect(mock.requests(/POST \/wp\/v2\/posts$/)).toHaveLength(0);
    expect(mock.posts.size).toBe(0);
    const after = await reload(a.id);
    expect(after.status).toBe("review");
    const [imgRow] = await t.db.select().from(images).where(eq(images.id, img.id));
    expect(imgRow?.wpMediaId).toBeNull();
  });

  it("skips images that already have a WordPress media id", async () => {
    await connect();
    const img = await seedImage("#00ffff", "Cyan");
    const existing = await new (
      await import("../src/connectors/wordpress/client.js")
    ).WordPressClient({
      baseUrl: mock.baseUrl,
      username: mock.username,
      applicationPassword: mock.password,
    }).uploadMedia({
      bytes: await png("#00ffff"),
      filename: "already-there.png",
      mediaType: "image/png",
    });
    await t.db.update(images).set({ wpMediaId: existing.id }).where(eq(images.id, img.id));
    const a = await seedArticle({ html: `<img src="/media/${img.storagePath}" alt="Cyan">` });
    await t.db
      .insert(articleImages)
      .values({ siteId: t.siteId, articleId: a.id, imageId: img.id, slot: "featured" });
    await pushArticle(a.id);
    await runAll();
    expect((await reload(a.id)).status).toBe("pushed");
    expect(mock.media.size).toBe(1);
    expect([...mock.posts.values()][0]?.content).toContain("already-there.png");
  });

  it("reports SEO fields that could not be written, with the reason", async () => {
    await connect();
    await setSeoPlugin("none");
    const a = await seedArticle();
    await pushArticle(a.id);
    await runAll();
    const done = await reload(a.id);
    expect(done.status).toBe("pushed");
    const state = done.pushState as { seo: { written: boolean; reason: string } };
    expect(state.seo.written).toBe(false);
    expect(state.seo.reason).toMatch(/SEO plugin/);
  });

  it("fails the job clearly when WordPress is not connected", async () => {
    await connect();
    const a = await seedArticle();
    await pushArticle(a.id);
    await t.db.delete(connections);
    await runAll();
    const job = await lastJob("wordpress.push");
    expect(job?.status).toBe("failed");
    expect(JSON.stringify(job?.error)).toContain("not connected");
  });

  it("a refresh is saved as a revision and the live post is untouched", async () => {
    await connect();
    const live = mock.addPost({ title: "Live post", content: "original text" });
    const [row] = await t.db
      .insert(wpPosts)
      .values({
        siteId: t.siteId,
        wpId: live.id,
        url: `${mock.baseUrl}/${live.slug}/`,
        slug: live.slug,
        title: "Live post",
        status: "publish",
      })
      .returning();
    const a = await seedArticle({ kind: "refresh", refreshPostId: row?.id });
    await pushArticle(a.id);
    await runAll();
    const done = await reload(a.id);
    expect(done.status).toBe("pushed");
    expect(done.wpPostId).toBe(live.id);
    expect(done.wpEditUrl).toContain(`post=${live.id}`);
    expect(mock.posts.size).toBe(1);
    expect(mock.posts.get(live.id)?.content).toBe("original text");
    expect(mock.autosaves.get(live.id)?.content).toContain("Plant them in spring.");
    expect(mock.autosaves.get(live.id)?.title).toBe("How to grow tomatoes");
    expect((done.pushState as { seo: { written: boolean } }).seo.written).toBe(false);
  });

  it("falls back to a separate draft that names the original when revisions are refused", async () => {
    await connect();
    mock.autosavesEnabled = false;
    const live = mock.addPost({ title: "Live post", content: "original text" });
    const [row] = await t.db
      .insert(wpPosts)
      .values({
        siteId: t.siteId,
        wpId: live.id,
        url: `${mock.baseUrl}/${live.slug}/`,
        slug: live.slug,
        title: "Live post",
        status: "publish",
      })
      .returning();
    const a = await seedArticle({ kind: "refresh", refreshPostId: row?.id, attributes: {} });
    await pushArticle(a.id);
    await runAll();
    const done = await reload(a.id);
    expect(done.status).toBe("pushed");
    expect(done.wpPostId).not.toBe(live.id);
    const draft = mock.posts.get(done.wpPostId as number);
    expect(draft?.status).toBe("draft");
    expect(draft?.title).toContain('Refresh of "Live post"');
    expect(mock.posts.get(live.id)?.content).toBe("original text");
    expect((done.pushState as { mode: string }).mode).toBe("refresh_draft");
  });
});

describe("connection safety", () => {
  it("asks for the password again when the address or the user changes", async () => {
    await connect();
    const other = new WordPressMock();
    await other.start();
    try {
      const put = (body: Record<string, unknown>) =>
        t.request("admin", "PUT", "/api/wordpress/connection?skip_test=true", body);
      // A different origin must not reuse the stored password.
      const moved = await put({ base_url: other.baseUrl, username: mock.username });
      expect(moved.statusCode).toBe(400);
      expect(moved.json().error).toBe("password_required");
      expect(other.log).toHaveLength(0);
      // A different user on the same site also needs it.
      const user = await put({ base_url: mock.baseUrl, username: "someone-else" });
      expect(user.statusCode).toBe(400);
      expect(user.json().error).toBe("password_required");
      // Same site and user keeps the stored password; a new one is accepted anywhere.
      expect(
        (await put({ base_url: `${mock.baseUrl}/`, username: mock.username })).statusCode,
      ).toBe(200);
      expect(
        (
          await put({
            base_url: other.baseUrl,
            username: mock.username,
            application_password: "new password value",
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      await other.stop();
    }
  });
});

describe("push of a post that moved on", () => {
  it.each(["publish", "pending", "private", "future"])(
    "leaves a %s post from an earlier attempt untouched and writes no SEO fields",
    async (status) => {
      await connect();
      await setSeoPlugin("yoast");
      const a = await seedArticle();
      // The post is created, the answer is lost, and a person then moves the post on.
      mock.dropResponse(/POST \/wp\/v2\/posts$/);
      await pushArticle(a.id);
      await runAll();
      const post = [...mock.posts.values()][0];
      expect(post).toBeTruthy();
      if (!post) return;
      post.status = status;
      post.title = "Edited by a person";
      post.content = `${post.content} Person's own text.`;
      const before = JSON.stringify(post);
      await runAll();
      const done = await reload(a.id);
      expect(done.status).toBe("pushed");
      expect(JSON.stringify(mock.posts.get(post.id))).toBe(before);
      const state = done.pushState as { seo: { written: boolean }; warnings?: string[] };
      expect(state.seo.written).toBe(false);
      expect(JSON.stringify(state)).toContain(status);
      expect(mock.requests(/POST \/wp\/v2\/posts\/\d+$/)).toHaveLength(0);
    },
  );

  it("still updates a post that is a draft", async () => {
    await connect();
    const a = await seedArticle();
    mock.dropResponse(/POST \/wp\/v2\/posts$/);
    await pushArticle(a.id);
    await runAll();
    const post = [...mock.posts.values()][0];
    if (post) post.title = "Stale title";
    await runAll();
    expect([...mock.posts.values()][0]?.title).toBe("How to grow tomatoes");
  });
});

describe("sync safety and follow-ups", () => {
  it("does not delete stored posts when WordPress lists none and does not confirm it", async () => {
    await connect();
    for (let i = 0; i < 3; i += 1) mock.addPost({ title: `P${i}`, content: `<p>t ${i}</p>` });
    await t.request("admin", "POST", "/api/wordpress/sync");
    await runAll();
    expect(await t.db.select().from(wpPosts)).toHaveLength(3);

    mock.posts.clear();
    mock.omitTotalHeader = true;
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await runAll();
    const job = await lastJob("wordpress.sync");
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toMatchObject({ removed: 0 });
    expect(JSON.stringify(job?.result)).toContain("Nothing was removed");
    expect(await t.db.select().from(wpPosts)).toHaveLength(3);

    // When WordPress itself says there are none, the rows are removed.
    mock.omitTotalHeader = false;
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await runAll();
    expect((await lastJob("wordpress.sync"))?.result).toMatchObject({ removed: 3 });
    expect(await t.db.select().from(wpPosts)).toHaveLength(0);
  });

  it("stores the sanitised rendered HTML with headings, and skips posts without a safe link", async () => {
    await connect();
    mock.addPost({
      title: "With headings",
      content: "<h2>Part one</h2><p>Body <script>x()</script></p><h3>Sub</h3><p>More</p>",
    });
    // WordPress answering with a javascript: link for one post.
    mock.addPost({ title: "Bad link", content: "<p>x</p>", link: "javascript:alert(1)" });
    await t.request("admin", "POST", "/api/wordpress/sync");
    await runAll();
    const row = (await t.db.select().from(wpPosts)).find((r) => r.title === "With headings");
    expect(row?.contentHtml).toContain("<h2>Part one</h2>");
    expect(row?.contentHtml).toContain("<h3>Sub</h3>");
    expect(row?.contentHtml).not.toContain("script");
    expect(row?.contentText).not.toContain("<h2>");
    const all = await t.db.select().from(wpPosts);
    expect(all.map((r) => r.title)).toEqual(["With headings"]);
    expect(all.every((r) => r.url.startsWith("http"))).toBe(true);
    expect(JSON.stringify((await lastJob("wordpress.sync"))?.result)).toContain("skipped");
  });

  it("queues one voice distillation only once enough long posts exist, not again", async () => {
    await connect();
    await t.db.delete(documents);
    await t.db.delete(jobs).where(eq(jobs.type, "voice.distill"));
    const longBody = (i: number) =>
      `<p>${Array.from({ length: MIN_POST_WORDS + 5 }, (_, w) => `word${i}x${w}`).join(" ")}</p>`;
    // Many short posts are not enough material: the distillation would only skip.
    for (let i = 0; i < MIN_VOICE_POSTS + 3; i += 1) {
      mock.addPost({ title: `Short ${i}`, content: `<p>text ${i}</p>` });
    }
    for (let i = 0; i < MIN_VOICE_POSTS - 1; i += 1) {
      mock.addPost({ title: `Long ${i}`, content: longBody(i) });
    }
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await t.runJobs(["wordpress.sync"]);
    expect(await t.db.select().from(jobs).where(eq(jobs.type, "voice.distill"))).toHaveLength(0);
    expect(JSON.stringify((await lastJob("wordpress.sync"))?.result)).toContain("too_few_posts");
    // One more long post reaches the voice module's minimum.
    mock.addPost({ title: `Long ${MIN_VOICE_POSTS - 1}`, content: longBody(99) });
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    // Run only the sync, so the queued distillation can be inspected.
    await t.db
      .update(jobs)
      .set({ runAfter: new Date(0) })
      .where(eq(jobs.status, "queued"));
    await t.runJobs(["wordpress.sync"]);
    const distill = await t.db.select().from(jobs).where(eq(jobs.type, "voice.distill"));
    expect(distill).toHaveLength(1);
    expect(distill[0]).toMatchObject({
      subjectType: "site",
      subjectId: t.siteId,
      status: "queued",
    });
    // A second sync does not add another while one is queued, nor once a profile exists.
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await t.runJobs(["wordpress.sync"]);
    expect(await t.db.select().from(jobs).where(eq(jobs.type, "voice.distill"))).toHaveLength(1);
    await t.db.delete(jobs).where(eq(jobs.type, "voice.distill"));
    await t.db.insert(documents).values({
      siteId: t.siteId,
      kind: "voice_profile",
      title: "v",
      content: "c",
      source: "manual",
    });
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await t.runJobs(["wordpress.sync"]);
    expect(await t.db.select().from(jobs).where(eq(jobs.type, "voice.distill"))).toHaveLength(0);
    await t.db.delete(documents);
  });

  it("uses the shared site subject, so a manual and a scheduled sync cannot overlap", async () => {
    await connect();
    const a = await t.request("admin", "POST", "/api/wordpress/sync");
    const b = await t.request("admin", "POST", "/api/wordpress/sync");
    expect(b.json().job_id).toBe(a.json().job_id);
    const job = await lastJob("wordpress.sync");
    expect(job).toMatchObject({ subjectType: "site", subjectId: t.siteId });
    const viaScheduler = await t.ctx.enqueue({
      siteId: t.siteId,
      type: "wordpress.sync",
      payload: {},
      subjectType: "site",
      subjectId: t.siteId,
      dedupe: true,
    });
    expect(viaScheduler.id).toBe(a.json().job_id);
  });
});

describe("media import", () => {
  it("imports images newest first with their WordPress ids and texts, once", async () => {
    await connect();
    const imgs: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      const m = mock.addMedia({
        file: `pic-${i}.png`,
        bytes: await png(
          `#${(i * 9 + 16).toString(16).padStart(2, "0")}00${(255 - i * 5).toString(16).padStart(2, "0")}`,
        ),
        altText: i === 24 ? "Newest alt" : "",
        title: `Title ${i}`,
      });
      imgs.push(m.id);
    }
    mock.addMedia({ file: "doc.pdf", mimeType: "application/pdf", bytes: Buffer.from("%PDF") });
    expect((await t.request("editor", "POST", "/api/wordpress/media/import", {})).statusCode).toBe(
      403,
    );
    const res = await t.request("admin", "POST", "/api/wordpress/media/import", { limit: 22 });
    expect(res.statusCode).toBe(202);
    await runAll();
    const job = await lastJob("wordpress.import_media");
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toMatchObject({ imported: 22, skipped: 0, failed: 0, pages: 2 });
    expect(job?.steps.map((x) => x.name)).toEqual(["page-1", "page-2"]);
    let rows = await t.db.select().from(images).where(eq(images.origin, "wordpress"));
    expect(rows).toHaveLength(22);
    // Newest first: the oldest three images were not reached.
    const ids = new Set(rows.map((r) => r.wpMediaId));
    expect(ids.has(imgs[24] ?? -1)).toBe(true);
    expect(ids.has(imgs[0] ?? -1)).toBe(false);
    const newest = rows.find((r) => r.wpMediaId === imgs[24]);
    expect(newest).toMatchObject({ altText: "Newest alt", description: "Title 24" });
    expect(newest?.editedFields).toEqual(["alt_text"]);
    expect(newest?.sourceUrl).toContain("/wp-content/uploads/pic-24.png");

    // A second run with a larger limit adds only what is new.
    await t.request("admin", "POST", "/api/wordpress/media/import", { limit: 200 });
    await runAll();
    const again = await lastJob("wordpress.import_media");
    expect(again?.result).toMatchObject({ imported: 3, skipped: 22 });
    rows = await t.db.select().from(images).where(eq(images.origin, "wordpress"));
    expect(rows).toHaveLength(25);

    // A later push reuses the WordPress media id and uploads nothing.
    const used = rows.find((r) => r.wpMediaId === imgs[24]);
    if (!used) throw new Error("missing");
    await t.db.update(images).set({ status: "ready" }).where(eq(images.id, used.id));
    const a = await seedArticle({ html: `<p>x</p><img src="/media/${used.storagePath}" alt="n">` });
    await t.db
      .insert(articleImages)
      .values({ siteId: t.siteId, articleId: a.id, imageId: used.id, slot: "featured" });
    const uploads = mock.requests(/POST \/wp\/v2\/media$/).length;
    await pushArticle(a.id);
    await runAll();
    expect((await reload(a.id)).status).toBe("pushed");
    expect(mock.requests(/POST \/wp\/v2\/media$/)).toHaveLength(uploads);
    expect([...mock.posts.values()].at(-1)?.content).toContain("pic-24.png");
  });

  it("remembers the WordPress id on an image that was uploaded here first", async () => {
    await connect();
    const bytes = await png("#123456");
    const [mine] = await t.db
      .insert(images)
      .values({
        siteId: t.siteId,
        storagePath: "x.png",
        mediaType: "image/png",
        bytes: 1,
        sha256: (await storeMedia(t.mediaDir, bytes)).sha256,
        origin: "upload",
        status: "ready",
      })
      .returning();
    const m = mock.addMedia({ file: "same.png", bytes });
    await t.request("admin", "POST", "/api/wordpress/media/import", {});
    await runAll();
    const job = await lastJob("wordpress.import_media");
    expect(job?.result).toMatchObject({ imported: 0, skipped: 1 });
    const [after] = await t.db
      .select()
      .from(images)
      .where(eq(images.id, mine?.id ?? ""));
    expect(after?.wpMediaId).toBe(m.id);
  });

  it("needs a connection", async () => {
    const res = await t.request("admin", "POST", "/api/wordpress/media/import", {});
    expect(res.statusCode).toBe(409);
  });
});
