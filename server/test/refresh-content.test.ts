import type { BeforePush } from "@scp/shared/wordpress";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WordPressMock } from "../src/connectors/wordpress/mock-server.js";
import { articles, articleVersions, images, jobs, suggestions, wpPosts } from "../src/db/schema.js";
import { deleteConnection, setConnection } from "../src/lib/connections.js";
import {
  countWords,
  htmlToText,
  imageSources,
  keepKnownImages,
  resolveRelativeUrls,
  sanitizeArticleHtml,
} from "../src/lib/html.js";
import { REWRITE_JOB } from "../src/modules/articles/service.js";
import { EXISTING_POST_WORDS, existingPostHtml } from "../src/modules/articles/sources.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  draftHtml,
  editorObject,
  installWeb,
  jsonReply,
  queueWrite,
  reviewArticle,
  revisionObject,
  type Scripted,
  scripted,
  seoRequest,
  specialistObject,
  userText,
  words,
  writerObject,
} from "./articles-helpers.js";

/** A refresh works on the whole published post: its links, its images, all of its text. */

const POST_URL = "https://garden.example.com/blog/bins/";
const PHOTO = "https://garden.example.com/wp-content/uploads/bin-300x200.jpg";
const CHART = "https://garden.example.com/wp-content/uploads/chart.png";
const FAKE = "https://cdn.example.net/invented.jpg";

describe("relative addresses", () => {
  const clean = (html: string) => sanitizeArticleHtml(resolveRelativeUrls(html, POST_URL));

  it("keeps relative links and images as absolute ones", () => {
    const out = clean(
      '<a href="/pricing">a</a><a href="../soil">b</a><a href="//host.example/x">c</a><img src="/up/my photo.jpg" alt="">',
    );
    expect(out).toContain('href="https://garden.example.com/pricing"');
    expect(out).toContain('href="https://garden.example.com/blog/soil"');
    expect(out).toContain('href="https://host.example/x"');
    expect(out).toContain('src="https://garden.example.com/up/my%20photo.jpg"');
  });

  it("drops anchors on the page and leaves unsafe addresses to the sanitizer", () => {
    const evil = ["javascript:alert(1)", "java\nscript:alert(1)", " data:text/html,x", "#top"];
    for (const href of evil) expect(clean(`<a href="${href}">t</a>`)).toBe("t");
    expect(clean('<img src="data:image/png;base64,AAAA">')).toBe("");
    expect(clean('<a href="mailto:a@b.co">m</a>')).toContain('href="mailto:a@b.co"');
  });
});

describe("the existing post for the models", () => {
  const block = `<p>${words(100)} <a href="https://a.example/x">link</a></p>`;

  it("is complete far beyond 2,500 words", () => {
    const html = block.repeat(60);
    expect(existingPostHtml(html, "en")).toEqual({ html, cut: false });
  });

  it("is cut between blocks when it is longer than the cap", () => {
    const { html, cut } = existingPostHtml(block.repeat(150), "en");
    expect(cut).toBe(true);
    expect(html).toBe(block.repeat(html.length / block.length));
    const n = countWords(htmlToText(html), "en");
    expect(n).toBeLessThanOrEqual(EXISTING_POST_WORDS);
    expect(n).toBeGreaterThan(EXISTING_POST_WORDS - 200);
  });
});

describe("images in model output", () => {
  it("takes out invented images with what held only them", () => {
    const html = `<p>A <img src="${FAKE}"> b</p><figure><img src="${FAKE}"><figcaption>c</figcaption></figure><p><a href="https://a.example"><img src="${FAKE}"></a></p><figure><img src="${PHOTO}"></figure>`;
    expect(keepKnownImages(html, new Set([PHOTO]))).toBe(
      `<p>A  b</p><figure><img src="${PHOTO}"></figure>`,
    );
  });
});

describe("a refresh of a published post", () => {
  const mock = new WordPressMock();
  let t: TestApp;
  let s: Scripted;
  let wpId = 500;

  beforeAll(async () => {
    await mock.start();
    t = await createTestApp();
    t.registerJobs();
  });
  afterAll(async () => {
    await t.cleanup();
    await mock.stop();
  });
  beforeEach(async () => {
    mock.posts.clear();
    mock.clearFaults();
    installWeb();
    s = scripted(t);
    await setConnection(t.ctx, t.siteId, "wordpress", {
      config: { base_url: mock.baseUrl, username: mock.username },
      secret: mock.password,
    });
  });

  async function addPost(html: string, url = POST_URL) {
    wpId += 1;
    const [post] = await t.db
      .insert(wpPosts)
      .values({
        siteId: t.siteId,
        wpId,
        url: `${url}?n=${wpId}`,
        slug: "bins",
        title: "Bins",
        contentText: htmlToText(html),
        contentHtml: sanitizeArticleHtml(html),
        status: "publish",
      })
      .returning();
    if (!post) throw new Error("no post");
    return post;
  }
  const versions = (id: string) =>
    t.db
      .select()
      .from(articleVersions)
      .where(eq(articleVersions.articleId, id))
      .orderBy(articleVersions.number);

  it("stores a synced post with its relative links and images", async () => {
    mock.addPost({
      title: "Synced",
      link: POST_URL,
      content: 'See <a href="/pricing">prices</a> <img src="../a.png" alt="A">',
    });
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await t.runJobs(["wordpress.sync"]);
    const [row] = await t.db.select().from(wpPosts).where(eq(wpPosts.url, POST_URL));
    expect(row?.contentHtml).toContain('href="https://garden.example.com/pricing"');
    expect(row?.contentHtml).toContain('src="https://garden.example.com/blog/a.png"');
  });

  it("keeps the post's images through every step and removes invented ones", async () => {
    const figure = `<figure><img src="${PHOTO}" alt="A bin"><figcaption>Our bin</figcaption></figure>`;
    const tail = "<p>The very last line.</p>";
    const post = await addPost(
      `<p>Old <a href="https://a.example/x">link</a></p>${figure}<img src="${CHART}" alt="">${`<p>${words(100)}</p>`.repeat(30)}${tail}`,
    );
    const invented = `<img src="${FAKE}" alt="">`;
    s.set({
      draft: jsonReply(writerObject({ html: `${draftHtml()}${figure}${invented}` })),
      seo: jsonReply(specialistObject({ requests: [seoRequest()] })),
      revision: jsonReply(
        revisionObject({
          edits: [
            {
              section_key: "intro",
              find: "Choosing compost bins is easier than it looks.",
              // The second image of the post, which the draft had left out.
              replace: `Take a closed bin. <img src="${CHART}" alt="">${invented}`,
              request: 1,
            },
          ],
        }),
      ),
      review: jsonReply(
        editorObject({
          edits: [
            {
              section_key: "intro",
              find: "Take a closed bin.",
              replace: `Take the closed bin.${invented}`,
              reason_kind: "voice",
              rule_key: null,
              reason: "r",
            },
          ],
        }),
      ),
    });
    const { article } = await queueWrite(t, { kind: "refresh", refreshPostId: post.id });
    await t.runJobs();

    const vs = await versions(article.id);
    expect(vs.map((v) => v.source)).toEqual(["import", "ai_draft", "ai_seo", "ai_revision"]);
    expect(vs[0]?.html).toBe(post.contentHtml);
    expect([...imageSources(vs[1]?.html ?? "")]).toEqual([PHOTO]);
    for (const v of vs.slice(2)) expect([...imageSources(v.html)].sort()).toEqual([PHOTO, CHART]);
    expect(vs[3]?.html).toContain("Take the closed bin.");
    expect(vs[3]?.html).toContain(figure);

    for (const kind of ["draft", "revision", "review"] as const) {
      const prompt = userText(s.calls[kind][0] as never);
      expect(prompt, kind).toContain(
        `Title: Bins\n\n<p>Old <a href="https://a.example/x">link</a>`,
      );
      expect(prompt, kind).toContain(tail);
      expect(prompt, kind).toContain("A program removes every other img.");
    }
  });

  it("keeps a section's image in a rewrite and removes an invented one", async () => {
    const { article, version } = await reviewArticle(
      t,
      `<h2>Bins</h2><p>Old text.</p><img src="${PHOTO}" alt="">`,
    );
    s.set({
      rewrite: {
        text: `<rewrite><h2>Bins</h2><p>New text.</p><img src="${PHOTO}" alt=""><img src="${FAKE}" alt=""></rewrite><summary>x</summary>`,
      },
    });
    await t.ctx.enqueue({
      siteId: t.siteId,
      type: REWRITE_JOB,
      payload: {
        articleId: article.id,
        baseVersionId: version.id,
        targets: [{ sectionKey: "bins", instruction: "Shorter" }],
      },
      subjectType: "article",
      subjectId: article.id,
    });
    await t.runJobs();
    const [row] = await t.db
      .select()
      .from(suggestions)
      .where(eq(suggestions.articleId, article.id));
    expect(row?.proposedHtml).toContain("New text.");
    expect([...imageSources(row?.proposedHtml ?? "")]).toEqual([PHOTO]);
  });

  it("does not pay for a rewrite of an article that was pushed since", async () => {
    const { article, version } = await reviewArticle(t, "<h2>Bins</h2><p>Old text.</p>", {
      status: "pushed",
    });
    const before = s.calls.rewrite.length;
    const job = await t.ctx.enqueue({
      siteId: t.siteId,
      type: REWRITE_JOB,
      payload: {
        articleId: article.id,
        baseVersionId: version.id,
        targets: [{ sectionKey: "bins", instruction: "Shorter" }],
      },
    });
    await t.runJobs();
    const [done] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(done).toMatchObject({ status: "failed", error: { code: "not_editable" } });
    expect(s.calls.rewrite.length).toBe(before);
  });

  async function refreshOf(liveContent: string, html: string, modified = "2020-01-01T00:00:00") {
    const post = await addPost("<p>Old</p>");
    mock.addPost({ id: post.wpId, title: "Bins", content: liveContent, modified });
    const { article } = await reviewArticle(t, html, { kind: "refresh", refreshPostId: post.id });
    return article.id;
  }
  const livePost = async (id: string) => {
    const res = await t.request("editor", "GET", `/api/articles/${id}/before-push`);
    expect(res.statusCode).toBe(200);
    return (res.json() as BeforePush).live_post;
  };

  it("counts what the live post has and the new version lacks", async () => {
    const id = await refreshOf(
      `<img src="/up/lost.jpg"><img src="/up/lost-300x200.jpg"><img src="${PHOTO}">
       <iframe src="https://video.example/1"></iframe><object><embed src="x.swf"></object><form><input></form>
       <a href="/pricing/">a</a><a href="http://www.other.example/y#part">b</a><a href="#top">c</a><a href="https://gone.example/">d</a>`,
      `<p><a href="https://garden.example.com/pricing">a</a> <a href="https://other.example/y/">b</a></p>
       <img src="https://garden.example.com/wp-content/uploads/bin.jpg" alt="">`,
    );
    expect(await livePost(id)).toEqual({
      lost_images: 1,
      lost_embeds: 3,
      lost_links: 1,
      modified: false,
    });
  });

  it("knows the uploads and the originals of the app's own images", async () => {
    const sha = (c: string) => c.repeat(64);
    const row = (c: string, sourceUrl: string | null) => ({
      siteId: t.siteId,
      storagePath: `${sha(c)}.png`,
      mediaType: "image/png",
      bytes: 1,
      sha256: sha(c),
      origin: "upload" as const,
      sourceUrl,
    });
    await t.db
      .insert(images)
      .values([row("a", null), row("b", "https://garden.example.com/up/shed.png")]);
    const id = await refreshOf(
      `<img src="/up/a-bin-${"a".repeat(12)}-1024x768.png"><img src="/up/shed-scaled.png">`,
      `<img src="/media/${sha("a")}.png" alt=""><img src="/media/${sha("b")}.png" alt="">`,
    );
    expect((await livePost(id))?.lost_images).toBe(0);
  });

  it("says when the live post was modified after the refresh was created", async () => {
    const later = new Date(Date.now() + 60_000).toISOString().slice(0, 19);
    expect((await livePost(await refreshOf("x", "<p>x</p>", later)))?.modified).toBe(true);
  });

  it("answers without a comparison when WordPress fails or is not connected", async () => {
    const id = await refreshOf("x", "<p>x</p>");
    mock.failNext(1, 503, /GET .*\/posts\//);
    expect(await livePost(id)).toBeNull();
    // One try only: the next answer is there again.
    expect(await livePost(id)).not.toBeNull();
    await deleteConnection(t.db, t.siteId, "wordpress");
    expect(await livePost(id)).toBeNull();
    await t.db.delete(articles).where(eq(articles.id, id));
  });
});
