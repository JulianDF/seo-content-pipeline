import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  normalizeBaseUrl,
  parseMedia,
  parsePost,
  WordPressClient,
  WordPressError,
} from "../src/connectors/wordpress/client.js";
import { WordPressMock } from "../src/connectors/wordpress/mock-server.js";
import { getSeoAdapter } from "../src/connectors/wordpress/seo.js";

const mock = new WordPressMock();
const noSleep = async () => {};

function client(overrides: Partial<ConstructorParameters<typeof WordPressClient>[0]> = {}) {
  return new WordPressClient({
    baseUrl: mock.baseUrl,
    username: mock.username,
    applicationPassword: mock.password,
    sleep: noSleep,
    ...overrides,
  });
}

beforeAll(() => mock.start());
afterAll(() => mock.stop());
beforeEach(() => {
  mock.posts.clear();
  mock.autosaves.clear();
  mock.clearLog();
  mock.clearFaults();
  mock.delayMs = 0;
  mock.autosavesEnabled = true;
});

describe("normalizeBaseUrl", () => {
  it("strips trailing slashes, query and hash, and keeps a sub-folder", () => {
    expect(normalizeBaseUrl("https://example.com/blog///?x=1#y")).toBe("https://example.com/blog");
    expect(normalizeBaseUrl(" http://localhost:8080/ ")).toBe("http://localhost:8080");
  });
  it("rejects other schemes, credentials and junk", () => {
    expect(() => normalizeBaseUrl("ftp://example.com")).toThrow(WordPressError);
    expect(() => normalizeBaseUrl("https://user:pw@example.com")).toThrow(WordPressError);
    expect(() => normalizeBaseUrl("not a url")).toThrow(WordPressError);
  });
});

describe("posts", () => {
  it("paginates with X-WP-TotalPages and stops past the end", async () => {
    for (let i = 0; i < 7; i += 1) mock.addPost({ title: `Post ${i}`, content: `body ${i}` });
    const first = await client().listPosts({ status: "publish", perPage: 3 });
    expect(first.total).toBe(7);
    expect(first.totalPages).toBe(3);
    const seen: number[] = [];
    for await (const batch of client().iteratePosts({ status: "publish", perPage: 3 })) {
      seen.push(...batch.map((p) => p.id));
    }
    expect(new Set(seen).size).toBe(7);
    const beyond = await client().listPosts({ status: "publish", perPage: 3, page: 9 });
    expect(beyond.posts).toEqual([]);
  });

  it("filters by modified_after", async () => {
    mock.addPost({ title: "Old", modified: "2020-01-01T00:00:00" });
    mock.addPost({ title: "New", modified: "2026-06-01T00:00:00" });
    const r = await client().listPosts({
      status: "publish",
      modifiedAfter: "2026-01-01T00:00:00Z",
    });
    expect(r.posts.map((p) => p.title)).toEqual(["New"]);
  });

  it("retries GET on 5xx and 429 but never retries a POST", async () => {
    mock.addPost({ title: "A" });
    mock.failNext(2, 503, /GET \/wp\/v2\/posts/);
    const r = await client().listPosts({ status: "publish" });
    expect(r.posts).toHaveLength(1);
    expect(mock.requests(/GET \/wp\/v2\/posts/)).toHaveLength(3);

    mock.clearLog();
    mock.failNext(1, 500, /POST \/wp\/v2\/posts/);
    await expect(client().createDraft({ title: "x", content: "y" })).rejects.toMatchObject({
      code: "server_error",
      status: 500,
    });
    expect(mock.requests(/POST \/wp\/v2\/posts/)).toHaveLength(1);
  });

  it("gives up after the retries and reports the status", async () => {
    mock.failNext(10, 429, /GET \/wp\/v2\/posts/);
    await expect(client({ retries: 1 }).listPosts()).rejects.toMatchObject({
      code: "rate_limited",
      status: 429,
    });
    expect(mock.requests(/GET \/wp\/v2\/posts/)).toHaveLength(2);
  });

  it("times out on a slow site", async () => {
    mock.delayMs = 300;
    await expect(client({ timeoutMs: 50, retries: 0 }).listPosts()).rejects.toMatchObject({
      code: "timeout",
    });
  });

  it("never puts the password in an error message", async () => {
    const bad = client({ applicationPassword: "wrong pass word" });
    const err = await bad.listPosts().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WordPressError);
    expect((err as WordPressError).status).toBe(401);
    expect(JSON.stringify(err)).not.toContain("wrong pass word");
    expect((err as WordPressError).message).not.toContain("wrong pass word");
  });

  it("creates a draft and finds it by marker", async () => {
    const post = await client().createDraft({
      title: "Hello",
      content: "<p>x</p>\n<!-- scp-push-abc123 -->",
      slug: "hello",
    });
    expect(post.status).toBe("draft");
    const found = await client().findPostsByMarker("scp-push-abc123");
    expect(found.map((p) => p.id)).toEqual([post.id]);
    expect(await client().findPostsByMarker("scp-push-other")).toEqual([]);
  });

  it("autosave stores a proposal and leaves the published post unchanged", async () => {
    const live = mock.addPost({ title: "Live", content: "original" });
    const { autosaveId } = await client().saveAutosave(live.id, {
      title: "Proposed",
      content: "new text",
    });
    expect(mock.posts.get(live.id)?.content).toBe("original");
    const auto = await client().getLatestAutosave(live.id);
    expect(auto?.id).toBe(autosaveId);
    expect(auto?.content).toBe("new text");
  });
});

describe("testConnection", () => {
  it("reports site, capabilities and SEO plugins", async () => {
    const r = await client().testConnection();
    expect(r).toMatchObject({
      ok: true,
      siteName: "Mock Site",
      wpVersion: "6.9.1",
      restRoute: false,
    });
    expect(r.seoPlugins.yoast).toBe(true);
    expect(r.capabilities.upload_files).toBe(true);
  });

  it("fails clearly on bad credentials without leaking them", async () => {
    const r = await client({ applicationPassword: "nope nope" }).testConnection();
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe("unauthorized");
    expect(r.error).not.toContain("nope nope");
  });

  it("flags missing capabilities", async () => {
    const limited = new WordPressMock({ capabilities: { edit_posts: true, upload_files: false } });
    await limited.start();
    try {
      const r = await new WordPressClient({
        baseUrl: limited.baseUrl,
        username: limited.username,
        applicationPassword: limited.password,
      }).testConnection();
      expect(r.ok).toBe(false);
      expect(r.missingCapabilities).toEqual(["upload_files"]);
      expect(r.errorCode).toBe("missing_capabilities");
    } finally {
      await limited.stop();
    }
  });

  it("falls back to ?rest_route= for plain permalinks", async () => {
    const plain = new WordPressMock({ restRouteOnly: true });
    await plain.start();
    try {
      const r = await new WordPressClient({
        baseUrl: plain.baseUrl,
        username: plain.username,
        applicationPassword: plain.password,
      }).testConnection();
      expect(r.ok).toBe(true);
      expect(r.restRoute).toBe(true);
    } finally {
      await plain.stop();
    }
  });

  it("reports an unreachable site", async () => {
    const r = await new WordPressClient({
      baseUrl: "http://127.0.0.1:1",
      username: "a",
      applicationPassword: "b",
      retries: 0,
    }).testConnection();
    expect(r).toMatchObject({ ok: false, errorCode: "network" });
  });
});

describe("media", () => {
  it("uploads, finds by slug, downloads only from the connected site", async () => {
    const bytes = Buffer.from("fake-image-bytes");
    const m = await client().uploadMedia({
      bytes,
      filename: "blue-square-abc.png",
      mediaType: "image/png",
      altText: "Blue",
    });
    expect(m.altText).toBe("Blue");
    expect((await client().findMediaBySlug("blue-square-abc"))?.id).toBe(m.id);
    expect((await client().downloadMedia(m.sourceUrl ?? "")).bytes.equals(bytes)).toBe(true);
    await expect(client().downloadMedia("http://example.com/x.png")).rejects.toMatchObject({
      code: "invalid_url",
    });
    expect((await client().listMedia()).media).toHaveLength(1);
  });
});

describe("SEO adapters", () => {
  it("yoast writes and verifies the fields", async () => {
    const post = await client().createDraft({ title: "T", content: "c" });
    const r = await getSeoAdapter("yoast").write(client(), post.id, {
      title: "SEO title",
      description: "SEO description",
    });
    expect(r).toEqual({ written: true });
    expect(mock.posts.get(post.id)?.meta).toMatchObject({
      _yoast_wpseo_title: "SEO title",
      _yoast_wpseo_metadesc: "SEO description",
    });
  });

  it("yoast writes the focus keyphrase from the target keyword", async () => {
    const post = await client().createDraft({ title: "T", content: "c" });
    const r = await getSeoAdapter("yoast").write(client(), post.id, {
      title: "SEO title",
      description: "SEO description",
      focusKeyword: "grow tomatoes",
    });
    expect(r).toEqual({ written: true });
    expect(mock.posts.get(post.id)?.meta).toMatchObject({
      _yoast_wpseo_title: "SEO title",
      _yoast_wpseo_focuskw: "grow tomatoes",
    });
  });

  it("yoast reports an unregistered focus keyphrase as a warning, not silently", async () => {
    const odd = new WordPressMock({ focusKeyword: false });
    await odd.start();
    try {
      const c = new WordPressClient({
        baseUrl: odd.baseUrl,
        username: odd.username,
        applicationPassword: odd.password,
      });
      const post = await c.createDraft({ title: "T", content: "c" });
      const r = await getSeoAdapter("yoast").write(c, post.id, {
        title: "a",
        description: "b",
        focusKeyword: "grow tomatoes",
      });
      expect(r.written).toBe(true);
      expect(r.written && r.warnings?.join(" ")).toMatch(/focus keyphrase "grow tomatoes"/);
      expect(odd.posts.get(post.id)?.meta).toMatchObject({ _yoast_wpseo_title: "a" });
    } finally {
      await odd.stop();
    }
  });

  it("yoast reports not written when the plugin is absent", async () => {
    const bare = new WordPressMock({ yoast: false });
    await bare.start();
    try {
      const c = new WordPressClient({
        baseUrl: bare.baseUrl,
        username: bare.username,
        applicationPassword: bare.password,
      });
      const post = await c.createDraft({ title: "T", content: "c" });
      const r = await getSeoAdapter("yoast").write(c, post.id, { title: "a", description: "b" });
      expect(r.written).toBe(false);
      expect(r.written === false && r.reason).toMatch(/Yoast/);
    } finally {
      await bare.stop();
    }
  });

  it("none never writes and says why", async () => {
    const r = await getSeoAdapter("none").write(client(), 1, { title: "a", description: "b" });
    expect(r.written).toBe(false);
    expect(mock.requests(/POST/)).toHaveLength(0);
  });
});

describe("untrusted values from WordPress", () => {
  it("stores only http and https addresses for post links and media sources", () => {
    const base = { id: 1, status: "publish", slug: "a", title: "t", content: "c", excerpt: "e" };
    expect(parsePost({ ...base, link: "https://example.com/a/" }).link).toBe(
      "https://example.com/a/",
    );
    for (const link of [
      "javascript:alert(1)",
      "data:text/html,x",
      "ftp://example.com/a",
      "",
      "x",
      5,
    ]) {
      expect(parsePost({ ...base, link }).link).toBeNull();
    }
    expect(parseMedia({ id: 2, source_url: "javascript:alert(1)" }).sourceUrl).toBeNull();
    expect(parseMedia({ id: 2, source_url: "http://127.0.0.1/a.png" }).sourceUrl).toBe(
      "http://127.0.0.1/a.png",
    );
  });

  it("refuses a JSON answer over 5 MB and a media file over 20 MB", async () => {
    const big = (n: number) => async () =>
      new Response("x".repeat(n), { status: 200, headers: { "content-type": "application/json" } });
    await expect(
      client({ fetchImpl: big(5 * 1024 * 1024 + 10), retries: 0 }).getIndex(),
    ).rejects.toMatchObject({ code: "too_large" });
    await expect(
      client({ fetchImpl: big(20 * 1024 * 1024 + 10) }).downloadMedia(
        `${mock.baseUrl}/wp-content/uploads/a.png`,
      ),
    ).rejects.toMatchObject({ code: "too_large" });
    // A normal-size media answer still works.
    const ok = await client({ fetchImpl: big(1000) }).downloadMedia(
      `${mock.baseUrl}/wp-content/uploads/a.png`,
    );
    expect(ok.bytes.length).toBe(1000);
  });
});
