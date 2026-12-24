import type { Rule } from "@scp/shared/playbook";
import type { BeforePush, SiteCheck } from "@scp/shared/wordpress";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WordPressMock } from "../src/connectors/wordpress/mock-server.js";
import {
  articleImages,
  articles,
  articleVersions,
  images,
  settings,
  sites,
  wpPosts,
} from "../src/db/schema.js";
import { deleteConnection, setConnection } from "../src/lib/connections.js";
import type { RawResponse } from "../src/lib/fetch.js";
import { emptyReport, readReport } from "../src/modules/articles/service.js";
import { routeRules } from "../src/modules/articles/writer.js";
import {
  checkPage,
  robotsAllows,
  setSiteCheckFetchHooks,
} from "../src/modules/wordpress/site-check.js";
import { SEED_RULES } from "../src/seed/index.js";
import { createTestApp, type TestApp } from "./app.js";

const ARTICLE = {
  "@type": "BlogPosting",
  headline: "Ripe tomatoes",
  author: { "@type": "Person", name: "Dana Reed" },
  datePublished: "2026-01-01",
  dateModified: "2026-02-01",
  image: ["https://site.example/a.jpg"],
};
const ld = (v: unknown) => `<script type="application/ld+json">${JSON.stringify(v)}</script>`;
const page = (o: { head?: string; body?: string; robotsTag?: string } = {}) => ({
  text: `<!doctype html><html><head>${o.head ?? ""}</head><body>${o.body ?? "<p>Text</p>"}</body></html>`,
  headers: (o.robotsTag ? { "x-robots-tag": o.robotsTag } : {}) as Record<string, string>,
});
const OG = '<meta property="og:image" content="https://site.example/a.jpg">';
const statuses = (p: ReturnType<typeof page>) =>
  Object.fromEntries((checkPage(p) ?? []).map((i) => [i.key, i.status]));
const markup = (p: ReturnType<typeof page>) => checkPage(p)?.find((i) => i.key === "markup");

describe("site check of a page", () => {
  it("finds everything on a good page", () => {
    const good = page({ head: OG + ld(ARTICLE), body: '<p class="byline">By Dana Reed</p>' });
    expect(statuses(good)).toEqual({
      byline: "ok",
      markup: "ok",
      og_image: "ok",
      indexable: "ok",
    });
  });

  it("names what is missing", () => {
    expect(statuses(page())).toEqual({
      byline: "missing",
      markup: "missing",
      og_image: "missing",
      indexable: "ok",
    });
    const { author: _a, image: _i, ...rest } = ARTICLE;
    expect(markup(page({ head: ld(rest) }))).toEqual({
      key: "markup",
      status: "missing",
      details: ["author name", "image"],
    });
  });

  it("reads @graph and an author that is only a reference", () => {
    const graph = {
      "@graph": [
        { ...ARTICLE, "@type": ["Article", "BlogPosting"], author: { "@id": "#dana" } },
        { "@type": "Person", "@id": "#dana", name: "Dana Reed" },
        { "@type": "WebPage", mainEntity: { "@type": "Article", headline: "Related" } },
      ],
    };
    expect(markup(page({ head: ld(graph) }))?.status).toBe("ok");
    const nameless = { "@graph": [{ ...ARTICLE, author: { "@id": "#nobody" } }] };
    expect(markup(page({ head: ld(nameless) }))?.details).toEqual(["author name"]);
  });

  it("does not take a commenter for the author, but accepts the author's name in the text", () => {
    const comment = '<div id="comments"><p class="author">Visitor</p></div>';
    expect(statuses(page({ body: comment })).byline).toBe("missing");
    expect(statuses(page({ head: ld(ARTICLE), body: "<p>Words</p>" })).byline).toBe("missing");
    expect(statuses(page({ head: ld(ARTICLE), body: "<p>By Dana  Reed</p>" })).byline).toBe("ok");
  });

  it("says it could not tell when the markup is unreadable or written into the HTML", () => {
    const broken = page({ head: '<script type="application/ld+json">{oops</script>' });
    expect(statuses(broken).markup).toBe("unknown");
    const micro = page({ body: '<article itemtype="https://schema.org/BlogPosting">x</article>' });
    expect(statuses(micro).markup).toBe("unknown");
  });

  it("sees noindex in the page and in the response header", () => {
    const meta = page({ head: '<meta name="robots" content="noindex, follow">' });
    expect(statuses(meta).indexable).toBe("missing");
    expect(statuses(page({ robotsTag: "noindex" })).indexable).toBe("missing");
    const open = page({ head: '<meta name="robots" content="index, max-image-preview:large">' });
    expect(statuses(open).indexable).toBe("ok");
  });
});

describe("robots.txt", () => {
  it("follows the group for the crawler, else the general one", () => {
    const txt =
      "User-agent: *\nDisallow: /\n\nUser-agent: bingbot\nUser-agent: Googlebot # both\nDisallow: /wp-admin/\n";
    expect(robotsAllows(txt, "Googlebot", "/post/")).toBe(true);
    expect(robotsAllows(txt, "Bingbot", "/wp-admin/x")).toBe(false);
    expect(robotsAllows(txt, "OAI-SearchBot", "/post/")).toBe(false);
    expect(robotsAllows("", "Googlebot", "/")).toBe(true);
    expect(robotsAllows("User-agent: *\nDisallow:\n", "Googlebot", "/")).toBe(true);
  });

  it("lets the longest rule win, allow on a tie, with * and $", () => {
    const rule = (lines: string, path: string) =>
      robotsAllows(`User-agent: *\n${lines}`, "Googlebot", path);
    expect(rule("Disallow: /blog/\nAllow: /blog/post", "/blog/post-1")).toBe(true);
    expect(rule("Allow: /a\nDisallow: /a", "/a")).toBe(true);
    expect(rule("Disallow: /*?s=", "/x?s=1")).toBe(false);
    expect(rule("Disallow: /*.pdf$", "/a.pdf")).toBe(false);
    expect(rule("Disallow: /*.pdf$", "/a.pdf?x")).toBe(true);
    expect(rule("Disallow: /$", "/post")).toBe(true);
    expect(rule("Disallow: /$", "/")).toBe(false);
    expect(rule("Disallow: /קפה", encodeURI("/קפה/post"))).toBe(false);
  });
});

describe("routing", () => {
  it("leaves the publisher rules out of an article's report", () => {
    const rules = SEED_RULES as unknown as Rule[];
    const publisher = rules.filter((r) => r.acted_by === "publisher").map((r) => r.key);
    expect(publisher.length).toBeGreaterThan(0);
    const { writerRules, editorRules, personRules } = routeRules(rules, { writerNotes: null });
    for (const list of [writerRules, editorRules, personRules]) {
      expect(list.map((r) => r.key).filter((k) => publisher.includes(k))).toEqual([]);
    }
    expect(personRules.length).toBeGreaterThan(0);
    expect(personRules.every((r) => r.reason === "needs_input")).toBe(true);
    expect(routeRules(rules, { writerNotes: "Tested it." }).personRules).toEqual([]);
  });

  it("still reads publisher rules in a stored report", () => {
    const old = { key: "sd-1", title: "T", body: "B", reason: "publisher", suggestion: null };
    expect(readReport({ ...emptyReport(), person_rules: [old] })?.person_rules).toEqual([old]);
  });
});

describe("site check and before-push routes", () => {
  const mock = new WordPressMock();
  let t: TestApp;
  /** What the fake web serves by address. Anything else is a 404. */
  let web: Record<string, string>;
  const asked: string[] = [];
  const POST = "https://site.example/ripe/";
  const CHECK = "/api/wordpress/site-check";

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
    asked.length = 0;
    web = { [POST]: page({ head: OG + ld(ARTICLE), body: "<p>By Dana Reed</p>" }).text };
    setSiteCheckFetchHooks({
      resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
      request: async (req): Promise<RawResponse> => {
        const url = req.url.toString();
        asked.push(url);
        const body = web[url];
        return {
          status: body === undefined ? 404 : 200,
          headers: { "content-type": url.endsWith(".txt") ? "text/plain" : "text/html" },
          body: (async function* () {
            yield Buffer.from(body ?? "Not found");
          })(),
          destroy() {},
        };
      },
    });
    await t.db.delete(settings).where(eq(settings.key, "site_check"));
    await t.db.delete(wpPosts);
    await setConnection(t.ctx, t.siteId, "wordpress", {
      config: { base_url: mock.baseUrl, username: mock.username },
      secret: mock.password,
    });
  });
  afterEach(() => setSiteCheckFetchHooks(undefined));

  const addPost = (url: string, publishedAt: string, siteId = t.siteId) =>
    t.db.insert(wpPosts).values({
      siteId,
      wpId: Math.floor(Math.random() * 1e6),
      url,
      slug: "x",
      title: "x",
      status: "publish",
      publishedAt: new Date(publishedAt),
      syncedAt: new Date(),
    });
  const stored = async () =>
    (await t.request("editor", "GET", CHECK)).json().check as SiteCheck | null;

  it("checks the newest post of this site on request and stores the result", async () => {
    const [other] = await t.db.insert(sites).values({ name: "Other" }).returning();
    if (!other) throw new Error("no site");
    await addPost("https://site.example/older/", "2025-01-01");
    await addPost(POST, "2026-01-01");
    await addPost("https://other.example/", "2026-06-01", other.id);
    web["https://site.example/robots.txt"] = "User-agent: OAI-SearchBot\nDisallow: /\n";
    expect(await stored()).toBeNull();
    const res = await t.request("admin", "POST", CHECK);
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual([POST, "https://site.example/robots.txt"]);
    const check = await stored();
    expect(check).toEqual(res.json().check);
    expect(check).toMatchObject({ page_url: POST, error: null });
    expect(check?.items.map((i) => [i.key, i.status, i.details])).toEqual([
      ["byline", "ok", []],
      ["markup", "ok", []],
      ["og_image", "ok", []],
      ["indexable", "ok", []],
      ["robots", "missing", ["OAI-SearchBot"]],
    ]);

    // A result of another address is not shown.
    await setConnection(t.ctx, t.siteId, "wordpress", {
      config: { base_url: "https://new.example", username: "x" },
    });
    expect(await stored()).toBeNull();
    await t.db.delete(wpPosts);
    await t.db.delete(sites).where(eq(sites.id, other.id));
  });

  it("says that a page did not load instead of calling things missing", async () => {
    await addPost("https://site.example/gone/", "2026-01-01");
    await t.request("admin", "POST", CHECK);
    const gone = await stored();
    expect(gone?.error).toBe("The page answered with HTTP 404.");
    expect(gone?.items.map((i) => i.status)).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "unknown",
      "ok",
    ]);
    // A site on a private network is not fetched at all.
    await t.db.delete(wpPosts);
    await addPost("http://127.0.0.1:8080/post/", "2026-01-01");
    asked.length = 0;
    await t.request("admin", "POST", CHECK);
    expect(asked).toEqual([]);
    expect((await stored())?.items.every((i) => i.status === "unknown")).toBe(true);
  });

  it("is started by admins only, and needs a connection and a post", async () => {
    expect((await t.request("anon", "GET", CHECK)).statusCode).toBe(401);
    expect((await t.request("anon", "POST", CHECK)).statusCode).toBe(401);
    expect((await t.request("editor", "POST", CHECK)).statusCode).toBe(403);
    const none = await t.request("admin", "POST", CHECK);
    expect([none.statusCode, none.json().error]).toEqual([409, "no_posts"]);
    await deleteConnection(t.db, t.siteId, "wordpress");
    const off = await t.request("admin", "POST", CHECK);
    expect([off.statusCode, off.json().error]).toEqual([409, "not_connected"]);
  });

  it("runs once by itself after the first sync", async () => {
    mock.addPost({ title: "Ripe", content: "<p>x</p>", link: POST });
    await t.request("admin", "POST", "/api/wordpress/sync");
    await t.runJobs(["wordpress.sync"]);
    expect((await stored())?.page_url).toBe(POST);
    asked.length = 0;
    await t.request("admin", "POST", "/api/wordpress/sync", { full: true });
    await t.runJobs(["wordpress.sync"]);
    expect(asked).toEqual([]);
  });

  async function article(html: string, over: Partial<typeof articles.$inferInsert> = {}) {
    const [a] = await t.db
      .insert(articles)
      .values({ siteId: t.siteId, title: "T", slug: "t", status: "review", ...over })
      .returning();
    if (!a) throw new Error("no article");
    const [v] = await t.db
      .insert(articleVersions)
      .values({ siteId: a.siteId, articleId: a.id, number: 1, html, source: "ai_draft" })
      .returning();
    await t.db.update(articles).set({ currentVersionId: v?.id }).where(eq(articles.id, a.id));
    return a;
  }
  const facts = async (id: string) =>
    (await t.request("editor", "GET", `/api/articles/${id}/before-push`)).json() as BeforePush;

  it("reports what is open for the article", async () => {
    const file = `${"a".repeat(64)}.png`;
    const a = await article(
      `<img src="/media/${file}" alt=""><img src="https://cdn.example/b.png" alt=" "><img src="https://cdn.example/c.png" alt="A pot">`,
      { kind: "refresh" },
    );
    const image = (storagePath: string) => ({
      siteId: t.siteId,
      storagePath,
      mediaType: "image/png",
      bytes: 1,
      sha256: storagePath.slice(0, 64),
      origin: "upload" as const,
      status: "ready" as const,
      altText: "",
      description: "",
    });
    const rows = await t.db
      .insert(images)
      .values([image(file), image(`${"b".repeat(64)}.png`)])
      .returning();
    await t.db.insert(articleImages).values(
      rows.map((r, i) => ({
        siteId: t.siteId,
        articleId: a.id,
        imageId: r.id,
        slot: i === 0 ? ("inline" as const) : ("featured" as const),
        position: i,
      })),
    );
    // The image that is in a slot and in the text counts once.
    expect(await facts(a.id)).toEqual({
      images_without_alt: { featured: true, sections: 1, text: 1 },
      refresh: true,
      live_post: null,
    });
  });

  it("reports nothing open for a plain article, and pushes one with open points", async () => {
    const plain = await article("<p>Text</p>");
    expect(await facts(plain.id)).toEqual({
      images_without_alt: { featured: false, sections: 0, text: 0 },
      refresh: false,
      live_post: null,
    });
    const a = await article('<p>Text <img src="https://cdn.example/b.png" alt=""></p>');
    // Open points never refuse a push.
    const res = await t.request("editor", "POST", `/api/articles/${a.id}/push`, {});
    expect(res.statusCode).toBe(202);
    await t.runJobs(["wordpress.push"]);
    expect([...mock.posts.values()][0]?.status).toBe("draft");
  });

  it("scopes the article to the site and needs a login", async () => {
    const [other] = await t.db.insert(sites).values({ name: "Other 2" }).returning();
    const foreign = await article("<p>x</p>", { siteId: other?.id as string });
    const path = `/api/articles/${foreign.id}/before-push`;
    expect((await t.request("editor", "GET", path)).statusCode).toBe(404);
    expect((await t.request("anon", "GET", path)).statusCode).toBe(401);
    expect((await t.request("editor", "GET", "/api/articles/nope/before-push")).statusCode).toBe(
      400,
    );
  });
});
