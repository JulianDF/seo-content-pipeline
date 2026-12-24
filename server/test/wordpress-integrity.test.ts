import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WordPressMock } from "../src/connectors/wordpress/mock-server.js";
import {
  articleImages,
  articles,
  articleVersions,
  connections,
  embeddings,
  events,
  ideas,
  images,
  jobs,
  searchMetrics,
  settings,
  wpPosts,
} from "../src/db/schema.js";
import { setConnection } from "../src/lib/connections.js";
import { storeMedia } from "../src/lib/media.js";
import articlesModule from "../src/modules/articles/index.js";
import performanceModule from "../src/modules/performance/index.js";
import { getSiteProfile, saveSiteProfile } from "../src/modules/site/profile.js";
import wordpressModule from "../src/modules/wordpress/index.js";
import { createTestApp, type TestApp } from "./app.js";

/** The connected site, and the address an admin changes to. */
const siteA = new WordPressMock();
const siteB = new WordPressMock();
let t: TestApp;

const EDITED = "The earlier draft was edited in WordPress";

beforeAll(async () => {
  await siteA.start();
  await siteB.start();
  t = await createTestApp({ modules: [wordpressModule, articlesModule, performanceModule] });
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
  await siteA.stop();
  await siteB.stop();
});
beforeEach(async () => {
  for (const mock of [siteA, siteB]) {
    mock.posts.clear();
    mock.media.clear();
    mock.autosaves.clear();
    mock.clearLog();
    mock.clearFaults();
    mock.tags.length = 1;
  }
  for (const table of [
    connections,
    articleImages,
    searchMetrics,
    articles,
    ideas,
    images,
    embeddings,
    wpPosts,
    jobs,
    events,
    settings,
  ]) {
    await t.db.delete(table);
  }
  await setConnection(t.ctx, t.siteId, "wordpress", {
    config: { base_url: siteA.baseUrl, username: siteA.username },
    secret: siteA.password,
  });
  const profile = await getSiteProfile(t.db, t.siteId);
  await saveSiteProfile(t.db, t.siteId, { ...profile, seo_plugin: "yoast" });
});

const WP_JOBS = ["wordpress.sync", "wordpress.push", "wordpress.import_media"];

/** Runs due WordPress jobs, including ones that wait for a retry. */
async function runAll() {
  await t.db
    .update(jobs)
    .set({ runAfter: new Date(0) })
    .where(eq(jobs.status, "queued"));
  await t.runJobs(WP_JOBS);
}

async function lastJob(type: string) {
  const rows = await t.db.select().from(jobs).where(eq(jobs.type, type));
  const job = rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!job) throw new Error(`no ${type} job`);
  return job;
}

async function sync(full = true) {
  const res = await t.request("admin", "POST", "/api/wordpress/sync", full ? { full } : {});
  expect(res.statusCode).toBe(202);
  await runAll();
  return lastJob("wordpress.sync");
}

const storedPosts = () => t.db.select().from(wpPosts);

async function storedPost(wpId: number) {
  const row = (await storedPosts()).find((p) => p.wpId === wpId);
  if (!row) throw new Error("not stored");
  return row;
}

async function article(over: Partial<typeof articles.$inferInsert> = {}, html = "<p>Text.</p>") {
  const [a] = await t.db
    .insert(articles)
    .values({
      siteId: t.siteId,
      title: "How to grow tomatoes",
      slug: "grow-tomatoes",
      status: "review",
      excerpt: "Short.",
      metaTitle: "Grow tomatoes",
      ...over,
    })
    .returning();
  if (!a) throw new Error("no article");
  const [v] = await t.db
    .insert(articleVersions)
    .values({ siteId: t.siteId, articleId: a.id, number: 1, html, source: "human_edit" })
    .returning();
  await t.db.update(articles).set({ currentVersionId: v?.id }).where(eq(articles.id, a.id));
  return a;
}

async function image(over: Partial<typeof images.$inferInsert> = {}) {
  const bytes = await sharp({
    create: { width: 4, height: 4, channels: 3, background: "#0000ff" },
  })
    .png()
    .toBuffer();
  const file = await storeMedia(t.mediaDir, bytes);
  const [img] = await t.db
    .insert(images)
    .values({
      siteId: t.siteId,
      storagePath: file.fileName,
      mediaType: file.media.mime,
      bytes: file.bytes,
      sha256: file.sha256,
      origin: "generated",
      status: "ready",
      altText: "Blue square",
      description: "A blue square",
      ...over,
    })
    .returning();
  if (!img) throw new Error("no image");
  return img;
}

async function feature(articleId: string, imageId: string) {
  await t.db
    .insert(articleImages)
    .values({ siteId: t.siteId, articleId, imageId, slot: "featured", position: 0 });
}

async function push(id: string) {
  const res = await t.request("editor", "POST", `/api/articles/${id}/push`);
  expect(res.statusCode).toBe(202);
  await runAll();
  return lastJob("wordpress.push");
}

async function reload(id: string) {
  const [a] = await t.db.select().from(articles).where(eq(articles.id, id));
  if (!a) throw new Error("gone");
  return a;
}

const warningsOf = async (id: string) =>
  ((await reload(id)).pushState as { warnings?: string[] } | null)?.warnings ?? [];

const connect = (mock: WordPressMock, query = "") =>
  t.request("admin", "PUT", `/api/wordpress/connection${query}`, {
    base_url: mock.baseUrl,
    username: mock.username,
    application_password: mock.password,
  });

const seedPosts = (mock: WordPressMock, titles: string[], firstId = 201) =>
  titles.map((title, i) => mock.addPost({ id: firstId + i, title, content: `<p>${title}</p>` }));

async function savedEvent() {
  const rows = await t.db
    .select()
    .from(events)
    .where(eq(events.type, "wordpress.connection_saved"));
  return rows[0]?.data;
}

describe("changing the WordPress address", () => {
  const TITLES = ["One", "Two", "Three", "Four"];

  /** Site A synced, with everything that can refer to its ids. */
  async function linkedData() {
    seedPosts(siteA, TITLES);
    await sync();
    const post = await storedPost(201);
    const img = await image({ wpMediaId: 700 });
    const pushed = await article({
      status: "pushed",
      wpPostId: 201,
      wpUrl: "https://old.test/one",
      wpEditUrl: "https://old.test/edit/201",
      pushedAt: new Date(),
      pushState: {
        token: "t1",
        phase: "finalized",
        mode: "create",
        version_id: null,
        started_at: "x",
      },
    });
    const started = await article({
      pushState: {
        token: "t2",
        phase: "created",
        mode: "create",
        version_id: null,
        started_at: "x",
        wp_post_id: 202,
      },
    });
    const refresh = await article({ kind: "refresh", refreshPostId: post.id });
    const [idea] = await t.db
      .insert(ideas)
      .values({
        siteId: t.siteId,
        title: "Refresh one",
        targetKeyword: "one",
        kind: "refresh",
        refreshPostId: post.id,
      })
      .returning();
    await t.db
      .insert(searchMetrics)
      .values({ siteId: t.siteId, pageUrl: post.url, wpPostId: post.id, date: "2026-01-01" });
    return { post, img, pushed, started, refresh, ideaId: idea?.id ?? "" };
  }

  it("another site: forgets all ids, keeps the links and queues a full sync", async () => {
    const d = await linkedData();
    // The same ids exist on the new site and are something else.
    seedPosts(siteB, ["Alpha", "Beta", "Gamma", "Delta"]);
    const res = await connect(siteB);
    expect(res.statusCode).toBe(200);
    expect(res.json().connection.base_url).toBe(siteB.baseUrl);
    expect(await savedEvent()).toEqual({ tested: true, address_changed: true, same_site: false });

    expect(await storedPosts()).toHaveLength(0);
    expect(await t.db.select().from(embeddings)).toHaveLength(0);
    const [img] = await t.db.select().from(images).where(eq(images.id, d.img.id));
    expect(img?.wpMediaId).toBeNull();
    expect(await reload(d.pushed.id)).toMatchObject({
      status: "pushed",
      wpPostId: null,
      wpUrl: "https://old.test/one",
      wpEditUrl: "https://old.test/edit/201",
      pushState: { phase: "finalized" },
    });
    expect((await reload(d.started.id)).pushState).toBeNull();
    expect((await reload(d.refresh.id)).refreshPostId).toBeNull();
    const [idea] = await t.db.select().from(ideas).where(eq(ideas.id, d.ideaId));
    expect(idea).toMatchObject({ status: "archived", refreshPostId: null });
    const [metric] = await t.db.select().from(searchMetrics);
    expect(metric?.wpPostId).toBeNull();
    expect(await lastJob("wordpress.sync")).toMatchObject({
      status: "queued",
      payload: { full: true },
      subjectType: "site",
      subjectId: t.siteId,
    });

    await runAll();
    expect((await storedPosts()).map((p) => p.title).sort()).toEqual([
      "Alpha",
      "Beta",
      "Delta",
      "Gamma",
    ]);
    expect((await lastJob("wordpress.sync")).result).toMatchObject({
      full: true,
      base_url: siteB.baseUrl,
    });

    // Readers cope with a pushed article without a WordPress id.
    const unpublished = await t.request("editor", "GET", "/api/performance/unpublished");
    expect(unpublished.json().articles).toEqual([]);
    const refresh = await t.request("editor", "GET", `/api/articles/${d.pushed.id}/refresh`);
    expect(refresh.json().state).not.toBe("ready");
    await t.request("editor", "POST", `/api/articles/${d.pushed.id}/archive`);
    const back = await t.request("editor", "POST", `/api/articles/${d.pushed.id}/unarchive`);
    expect(back.json()).toEqual({ status: "pushed" });
  });

  it("another site: a push uploads the image again instead of using an old media id", async () => {
    seedPosts(siteA, TITLES);
    await sync();
    const img = await image({ wpMediaId: 700 });
    const a = await article();
    await feature(a.id, img.id);
    siteB.addMedia({ id: 700, file: "unrelated-person.png", bytes: Buffer.from("x") });
    expect((await connect(siteB)).statusCode).toBe(200);
    await runAll();
    expect((await push(a.id)).status).toBe("succeeded");
    const post = [...siteB.posts.values()][0];
    expect(post?.featuredMedia).toBeGreaterThan(0);
    expect(post?.featuredMedia).not.toBe(700);
  });

  it("another site: a failed push that is started again does not reuse its old steps", async () => {
    const a = await article();
    siteA.failNext(3, 400, /GET \/$/);
    await push(a.id);
    await runAll();
    await runAll();
    const failed = await lastJob("wordpress.push");
    expect(failed.status).toBe("failed");
    expect(siteA.posts.size).toBe(1);
    expect((await connect(siteB)).statusCode).toBe(200);
    await runAll();
    await t.request("editor", "POST", `/api/jobs/${failed.id}/retry`);
    await runAll();
    const done = await reload(a.id);
    expect(done.status).toBe("pushed");
    expect(siteB.posts.has(done.wpPostId ?? 0)).toBe(true);
    expect(done.wpUrl).toContain(siteB.baseUrl);
  });

  it("the same site at a new address keeps all ids and still syncs in full", async () => {
    const d = await linkedData();
    seedPosts(siteB, TITLES);
    // One changed slug is not another site.
    const third = siteB.posts.get(203);
    if (third) third.slug = "renamed";
    expect((await connect(siteB)).statusCode).toBe(200);
    expect(await savedEvent()).toEqual({ tested: true, address_changed: true, same_site: true });
    const [img] = await t.db.select().from(images).where(eq(images.id, d.img.id));
    expect(img?.wpMediaId).toBe(700);
    expect((await reload(d.pushed.id)).wpPostId).toBe(201);
    expect((await reload(d.started.id)).pushState).toMatchObject({ wp_post_id: 202 });
    expect((await reload(d.refresh.id)).refreshPostId).toBe(d.post.id);
    const [idea] = await t.db.select().from(ideas).where(eq(ideas.id, d.ideaId));
    expect(idea).toMatchObject({ status: "open", refreshPostId: d.post.id });
    await runAll();
    const after = await storedPost(201);
    expect(after.id).toBe(d.post.id);
    expect(after.url).toContain(siteB.baseUrl);
  });

  it("compares when the connection was removed first, and treats an untested one as another site", async () => {
    seedPosts(siteA, TITLES);
    await sync();
    await t.request("admin", "DELETE", "/api/wordpress/connection");
    expect((await connect(siteA)).statusCode).toBe(200);
    expect(await savedEvent()).toMatchObject({ same_site: true });
    expect(await storedPosts()).toHaveLength(4);
    await runAll();

    await t.request("admin", "DELETE", "/api/wordpress/connection");
    expect((await connect(siteA, "?skip_test=true")).statusCode).toBe(200);
    expect(await storedPosts()).toHaveLength(0);
  });

  it("does nothing special when the address stays the same", async () => {
    seedPosts(siteA, TITLES);
    await sync();
    const count = (await t.db.select().from(jobs)).length;
    expect((await connect(siteA)).statusCode).toBe(200);
    expect(await savedEvent()).toEqual({ tested: true });
    expect(await storedPosts()).toHaveLength(4);
    expect(await t.db.select().from(jobs)).toHaveLength(count);
  });

  it("changes nothing when the comparison fails", async () => {
    seedPosts(siteA, TITLES);
    await sync();
    siteB.failNext(1, 400, /GET \/wp\/v2\/posts$/);
    const res = await connect(siteB);
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("connection_failed");
    expect(await storedPosts()).toHaveLength(4);
    const view = await t.request("admin", "GET", "/api/wordpress/connection");
    expect(view.json().connection.base_url).toBe(siteA.baseUrl);
  });

  it.each(WP_JOBS)("is refused while a %s job is open", async (type) => {
    await t.ctx.enqueue({ siteId: t.siteId, type, payload: {} });
    const res = await connect(siteB);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "wordpress_busy" });
    expect(res.json().message).toBeTruthy();
    expect((await connect(siteA)).statusCode).toBe(200);
  });

  it("is refused when a job starts during the connection test", async () => {
    seedPosts(siteA, TITLES);
    await sync();
    siteB.delayMs = 200;
    const saving = connect(siteB);
    // The first request to the new address comes after the first check for open jobs.
    while (siteB.log.length === 0) await new Promise((r) => setTimeout(r, 5));
    await t.ctx.enqueue({ siteId: t.siteId, type: "wordpress.push", payload: {} });
    siteB.delayMs = 0;
    const res = await saving;
    expect(res.statusCode).toBe(409);
    expect(await storedPosts()).toHaveLength(4);
  });

  it("does not continue an unfinished full sync of the new site incrementally", async () => {
    seedPosts(siteA, TITLES);
    await sync();
    seedPosts(siteB, ["Alpha", "Beta"]);
    await connect(siteB);
    // The full sync stops after storing one post.
    siteB.failNext(1, 400, /GET \/wp\/v2\/tags$/);
    await t.db.update(jobs).set({ maxAttempts: 1 }).where(eq(jobs.status, "queued"));
    await runAll();
    expect((await lastJob("wordpress.sync")).status).toBe("failed");
    await t.db.insert(wpPosts).values({
      siteId: t.siteId,
      wpId: 201,
      url: `${siteB.baseUrl}/alpha/`,
      slug: "alpha",
      title: "Alpha",
      status: "publish",
    });
    expect((await sync(false)).result).toMatchObject({ full: true, upserted: 2 });
  });
});

describe("refresh of a post that is not the synced one", () => {
  it.each(["another slug", "missing"])("fails and saves nothing: %s", async (what) => {
    const [live] = seedPosts(siteA, ["Live"]);
    await sync();
    const a = await article({ kind: "refresh", refreshPostId: (await storedPost(201)).id });
    if (what === "missing") siteA.removePost(201);
    else if (live) live.slug = "something-else";
    const job = await push(a.id);
    expect(job.status).toBe("failed");
    expect(job.error).toMatchObject({ code: "refresh_target_changed" });
    expect(JSON.stringify(job.error)).toContain("Sync WordPress and try again");
    expect(siteA.autosaves.size).toBe(0);
    expect((await reload(a.id)).status).toBe("review");
  });
});

describe("sync of large and changing sites", () => {
  it("keeps an unpublished post that has search data, marked as removed", async () => {
    seedPosts(siteA, ["One", "Two"]);
    await sync();
    const post = await storedPost(201);
    await t.db
      .insert(searchMetrics)
      .values({ siteId: t.siteId, pageUrl: post.url, wpPostId: post.id, date: "2026-01-01" });
    siteA.removePost(201);
    const job = await sync();
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ removed: 1 });
    expect((await storedPost(201)).status).toBe("removed");
    // It is not counted again by the next full run.
    expect((await sync()).result).toMatchObject({ removed: 0 });
  });

  it("syncs a site with thousands of tags, also without the total headers", async () => {
    siteA.omitTotalHeader = true;
    for (let i = 0; i < 3500; i += 1) {
      const name = `A tag with a fairly long name, number ${i}`;
      siteA.tags.push({ id: 1000 + i, name, slug: `tag-${i}`, count: 0, parent: 0 });
    }
    siteA.addPost({ title: "Tagged", tags: [4499] });
    const job = await sync();
    expect(job.status).toBe("succeeded");
    expect((await storedPosts())[0]?.tags).toEqual([
      { id: 4499, name: "A tag with a fairly long name, number 3499", slug: "tag-3499" },
    ]);
  });

  it("reads every page when the total headers are missing", async () => {
    seedPosts(
      siteA,
      Array.from({ length: 150 }, (_, i) => `P${i}`),
    );
    await sync();
    siteA.omitTotalHeader = true;
    expect((await sync()).result).toMatchObject({ upserted: 150, removed: 0 });
    expect(await storedPosts()).toHaveLength(150);
  });

  it("halves the page size when a page is too large and reads every post once", async () => {
    for (let i = 0; i < 120; i += 1) {
      siteA.addPost({ title: `Big ${i}`, content: `<p>${"word ".repeat(12_000)}</p>` });
    }
    const job = await sync();
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ upserted: 120 });
    expect(job.result).not.toHaveProperty("warnings");
    expect(await storedPosts()).toHaveLength(120);
    const [first] = siteA.requests(/GET \/wp\/v2\/posts$/);
    expect(first?.query._fields).toContain("content");
    expect(first?.query._fields).not.toContain("meta");
  });

  it("skips one post that is too large by itself, with a warning, and does not remove it", async () => {
    const posts = seedPosts(siteA, ["One", "Two", "Three", "Four", "Five"]);
    await sync();
    const huge = posts[2];
    if (!huge) throw new Error("no post");
    huge.content = `<p>${"x".repeat(5.5 * 1024 * 1024)}</p>`;
    const job = await sync();
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ upserted: 4, removed: 0 });
    expect(JSON.stringify(job.result)).toContain(`Post ${huge.id} `);
    expect(await storedPost(huge.id)).toMatchObject({
      status: "publish",
      contentText: "Three",
    });
  });

  it("skips one post that is nested too deeply to read, and stores the others", async () => {
    const posts = seedPosts(siteA, ["One", "Two", "Three"]);
    await sync();
    const hostile = posts[1];
    if (!hostile) throw new Error("no post");
    hostile.content = "<div>".repeat(200_000);
    const job = await sync();
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ upserted: 2, removed: 0 });
    expect(JSON.stringify(job.result)).toContain(`Post ${hostile.id} `);
    expect(await storedPost(hostile.id)).toMatchObject({ contentText: "Two" });
  });

  it("does not lose a post when another one is edited between two pages", async () => {
    const posts = seedPosts(
      siteA,
      Array.from({ length: 150 }, (_, i) => `P${i}`),
    );
    await sync();
    siteA.afterPostList = () => {
      siteA.afterPostList = null;
      const first = posts[0];
      if (first) first.modified = new Date(Date.now() + 5000).toISOString().slice(0, 19);
    };
    expect((await sync()).result).toMatchObject({ upserted: 150, removed: 0 });
    expect(await storedPosts()).toHaveLength(150);
  });

  it("asks WordPress for the missing posts before it removes any", async () => {
    const posts = seedPosts(
      siteA,
      Array.from({ length: 150 }, (_, i) => `P${i}`),
    );
    await sync();
    // An unpublished post on page 1 moves the first post of page 2 out of the listing.
    siteA.afterPostList = () => {
      siteA.afterPostList = null;
      if (posts[0]) posts[0].status = "draft";
    };
    expect((await sync()).result).toMatchObject({ upserted: 150, removed: 0 });
    expect(await storedPosts()).toHaveLength(150);
    expect((await sync()).result).toMatchObject({ upserted: 149, removed: 1 });
  });

  it("fails instead of removing when that question is not answered", async () => {
    seedPosts(siteA, ["One", "Two"]);
    await sync();
    siteA.removePost(201);
    siteA.afterPostList = () => {
      siteA.afterPostList = null;
      siteA.failNext(1, 400, /GET \/wp\/v2\/posts$/);
    };
    const job = await sync();
    expect(job.status).not.toBe("succeeded");
    expect(await storedPosts()).toHaveLength(2);
    await runAll();
    expect((await lastJob("wordpress.sync")).result).toMatchObject({ removed: 1 });
  });
});

describe("pushing again after the SEO step failed", () => {
  /** A push that creates the draft and then fails for good in the SEO step. */
  async function failedInSeo() {
    const a = await article({ attributes: { categories: ["Guides"], tags: ["soil"] } });
    siteA.failNext(3, 400, /GET \/$/);
    await push(a.id);
    await runAll();
    await runAll();
    expect(await lastJob("wordpress.push")).toMatchObject({ status: "failed", attempts: 3 });
    const post = [...siteA.posts.values()][0];
    if (!post) throw new Error("no draft");
    expect((await reload(a.id)).status).toBe("review");
    return { id: a.id, post };
  }

  it("updates the same draft when nobody edited it", async () => {
    const { id, post } = await failedInSeo();
    // Neither the modified time nor plugin fields count as an edit.
    post.modified = "2030-01-01T00:00:00";
    post.meta = { _yoast_wpseo_title: "x" };
    await t.db.update(articles).set({ title: "New title" }).where(eq(articles.id, id));
    expect((await push(id)).status).toBe("succeeded");
    expect(siteA.posts.size).toBe(1);
    expect(siteA.posts.get(post.id)?.title).toBe("New title");
    expect((await reload(id)).wpPostId).toBe(post.id);
    expect((await warningsOf(id)).join()).not.toContain(EDITED);
  });

  it.each([
    ["the title", { title: "Their title" }],
    ["the text and our marker", { content: "Their text" }],
    ["the tags", { tags: [] }],
  ])("leaves a draft alone when a person changed %s", async (_what, change) => {
    const { id, post } = await failedInSeo();
    Object.assign(post, change);
    const before = JSON.stringify(post);
    expect((await push(id)).status).toBe("succeeded");
    expect(JSON.stringify(siteA.posts.get(post.id))).toBe(before);
    expect(siteA.posts.size).toBe(2);
    const done = await reload(id);
    expect(done.wpPostId).not.toBe(post.id);
    expect(siteA.posts.get(done.wpPostId ?? 0)?.title).toBe("How to grow tomatoes");
    expect((await warningsOf(id)).filter((w) => w.startsWith(EDITED))).toHaveLength(1);
  });

  it("creates one new draft when the answer to its creation is lost", async () => {
    const { id, post } = await failedInSeo();
    post.title = "Their title";
    siteA.dropResponse(/POST \/wp\/v2\/posts$/);
    expect((await push(id)).status).toBe("queued");
    await runAll();
    expect((await lastJob("wordpress.push")).status).toBe("succeeded");
    expect(siteA.posts.size).toBe(2);
    expect(siteA.posts.get(post.id)?.title).toBe("Their title");
    expect((await warningsOf(id)).filter((w) => w.startsWith(EDITED))).toHaveLength(1);
  });

  it("does not take its own update for an edit when the answer is lost", async () => {
    const { id, post } = await failedInSeo();
    await t.db.update(articles).set({ title: "Tom & Jerry" }).where(eq(articles.id, id));
    siteA.dropResponse(new RegExp(`POST /wp/v2/posts/${post.id}$`));
    expect((await push(id)).status).toBe("queued");
    // As WordPress stores it for an Author account.
    post.title = "Tom &amp; Jerry";
    await runAll();
    expect((await lastJob("wordpress.push")).status).toBe("succeeded");
    expect(siteA.posts.size).toBe(1);
  });

  it("leaves a draft alone that a person changed after an update that failed", async () => {
    const { id, post } = await failedInSeo();
    await t.db.update(articles).set({ title: "New title" }).where(eq(articles.id, id));
    siteA.failNext(3, 400, new RegExp(`POST /wp/v2/posts/${post.id}$`));
    await push(id);
    await runAll();
    expect((await lastJob("wordpress.push")).status).toBe("failed");
    siteA.clearFaults();
    post.title = "Their title";
    expect((await push(id)).status).toBe("succeeded");
    expect(siteA.posts.get(post.id)?.title).toBe("Their title");
    expect(siteA.posts.size).toBe(2);
  });

  it("creates one new draft when the old one was deleted and the answer is lost", async () => {
    const { id, post } = await failedInSeo();
    siteA.removePost(post.id);
    siteA.dropResponse(/POST \/wp\/v2\/posts$/);
    expect((await push(id)).status).toBe("queued");
    await runAll();
    expect((await lastJob("wordpress.push")).status).toBe("succeeded");
    expect(siteA.posts.size).toBe(1);
    expect(await warningsOf(id)).not.toContain(EDITED);
  });
});

describe("image upload that half succeeded", () => {
  it("sets the alt text and title when the file is found again", async () => {
    const img = await image();
    const a = await article();
    await feature(a.id, img.id);
    siteA.failNext(1, 500, /POST \/wp\/v2\/media\/\d+$/);
    expect((await push(a.id)).status).toBe("queued");
    expect([...siteA.media.values()][0]?.altText).toBe("");
    await runAll();
    expect((await reload(a.id)).status).toBe("pushed");
    expect(siteA.media.size).toBe(1);
    expect([...siteA.media.values()][0]).toMatchObject({
      altText: "Blue square",
      title: "A blue square",
    });
  });

  it("uses a file that another account uploaded and this one may not change", async () => {
    const img = await image();
    const a = await article();
    await feature(a.id, img.id);
    siteA.failNext(1, 500, /POST \/wp\/v2\/media\/\d+$/);
    expect((await push(a.id)).status).toBe("queued");
    siteA.failNext(1, 403, /POST \/wp\/v2\/media\/\d+$/);
    await runAll();
    expect((await reload(a.id)).status).toBe("pushed");
    expect(siteA.media.size).toBe(1);
    expect((await warningsOf(a.id)).join()).toContain("may not change its title and alt text");
  });
});
