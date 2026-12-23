import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { llmCalls, wpPosts } from "../src/db/schema.js";
import { setConnection } from "../src/lib/connections.js";
import { isExternalLink, isOwnLink, ownHostsOf } from "../src/lib/own-links.js";
import { createLlm } from "../src/llm/client.js";
import { resolveRole, setRole } from "../src/llm/roles.js";
import { measureArticle, measureStoredArticle } from "../src/modules/articles/measure.js";
import { ownSiteUrls } from "../src/modules/site/own-urls.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  articleRow,
  draftHtml,
  installWeb,
  jsonReply,
  queueWrite,
  reviewArticle,
  type Scripted,
  scripted,
  words,
  writerObject,
} from "./articles-helpers.js";
import { createTestDb } from "./db.js";
import { fakeAdapters, insertSite, testConfig } from "./llm-helpers.js";

const links = (hrefs: string[]) => hrefs.map((h) => `<a href="${h}">x</a>`).join(" ");

function measure(html: string, ownUrls: string[]) {
  return measureArticle({
    html,
    title: "t",
    metaTitle: "",
    metaDescription: "",
    slug: "t",
    targetKeyword: "",
    language: "en",
    revision: 1,
    versionId: null,
    plan: null,
    requestedWords: null,
    ownUrls,
  });
}

// ---- 1. internal and external links ----

describe("own hosts and relative links", () => {
  it("counts relative links as internal and other hosts as external", () => {
    const hosts = ownHostsOf(["https://www.garden.example/", "https://blog.example.net/wp"]);
    expect(hosts.has("garden.example")).toBe(true);
    expect(hosts.has("blog.example.net")).toBe(true);
    expect(isOwnLink("/guide/watering", hosts)).toBe(true);
    expect(isOwnLink("guide", hosts)).toBe(true);
    expect(isOwnLink("https://blog.example.net/a", hosts)).toBe(true);
    expect(isOwnLink("#top", hosts)).toBe(false);
    expect(isOwnLink("mailto:a@b.example", hosts)).toBe(false);
    expect(isExternalLink("https://other.example/x", hosts)).toBe(true);
    expect(isExternalLink("/guide", hosts)).toBe(false);
    expect(isExternalLink("https://blog.example.net/a", hosts)).toBe(false);
  });

  it("the measurements count the connected WordPress host and relative links as internal", () => {
    // Seen live: 7 links counted as external when 2 of them were internal.
    const html = `<p>${links([
      "https://a.example/1",
      "https://b.example/2",
      "https://c.example/3",
      "https://blog.example.net/one",
      "https://blog.example.net/two",
      "/relative/page",
    ])}</p>`;
    expect(measure(html, []).external_links.total).toBe(5);
    const own = measure(html, ["https://blog.example.net"]);
    expect(own.external_links.total).toBe(3);
    expect(own.internal_links.total).toBe(3);
    expect(own.external_links.by_host.map((h) => h.host).sort()).toEqual([
      "a.example",
      "b.example",
      "c.example",
    ]);
    const withSite = measure(html, ["https://site.example", "https://blog.example.net"]);
    expect(withSite.external_links.total).toBe(3);
  });

  it("reports external links per host, most links first", () => {
    const html = `<p>${links([
      "https://a.example/1",
      "https://a.example/2",
      "https://www.b.example/1",
    ])}</p>`;
    const m = measure(html, ["https://own.example"]);
    expect(m.external_links.by_host[0]).toEqual({ host: "a.example", count: 2 });
    expect(m.external_links.total).toBe(3);
  });
});

describe("ownSiteUrls and the stored measurements", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("gathers the profile URL, the WordPress URL and the origins of synced posts", async () => {
    await setConnection({ db: t.db, config: t.config }, t.siteId, "wordpress", {
      config: { base_url: "https://blog.example.net/wp", username: "u" },
      secret: "pw",
    });
    await t.db.insert(wpPosts).values({
      siteId: t.siteId,
      wpId: 1,
      url: "https://posts.example.org/2026/a",
      slug: "a",
      title: "A",
      status: "publish",
    });
    const urls = await ownSiteUrls(t.db, t.siteId, { site_url: "https://site.example/" });
    expect(urls.sort()).toEqual(
      ["https://blog.example.net", "https://posts.example.org", "https://site.example"].sort(),
    );
    expect(await ownSiteUrls(t.db, t.siteId, { site_url: "" })).toHaveLength(2);
  });

  it("the stored measurements count those links as internal although the site URL is empty", async () => {
    const own = [1, 2, 3, 4, 5]
      .map((n) => `<a href="https://blog.example.net/p${n}">p${n}</a>`)
      .join(" ");
    const html = `<p>Intro ${words(40)} <a href="https://a.example/1">a</a> <a href="https://b.example/2">b</a> ${own}</p>`;
    const { article } = await reviewArticle(t, html);
    const m = await measureStoredArticle(t.ctx, t.siteId, await articleRow(t, article.id));
    expect(m?.external_links.total).toBe(2);
    expect(m?.internal_links.total).toBe(5);
  });
});

// ---- 2. effort ----

describe("model effort", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let siteId: string;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.cleanup();
  });
  beforeEach(async () => {
    siteId = await insertSite(t.db);
  });

  it("uses the role defaults and a stored effort, and none for embeddings", async () => {
    const { adapters } = fakeAdapters();
    const config = testConfig(t.url, {
      ANTHROPIC_API_KEY: "sk-a-1234",
      OPENAI_API_KEY: "sk-o-1234",
    });
    const deps = { db: t.db, config, adapters };
    const expected = {
      writing: "medium",
      review: "medium",
      research: "low",
      fast: "low",
      vision: "low",
    } as const;
    for (const [role, effort] of Object.entries(expected)) {
      expect((await resolveRole(deps, siteId, role as keyof typeof expected)).effort).toBe(effort);
    }
    expect((await resolveRole(deps, siteId, "embeddings")).effort).toBeNull();
    await setRole(deps, siteId, "writing", {
      provider: "anthropic",
      model: "m",
      enabled: true,
      effort: "high",
    });
    expect((await resolveRole(deps, siteId, "writing")).effort).toBe("high");
    // Saving again without an effort keeps the stored one.
    await setRole(deps, siteId, "writing", { provider: "anthropic", model: "m2", enabled: true });
    expect((await resolveRole(deps, siteId, "writing")).effort).toBe("high");
    // A role that does not think ignores an effort.
    await setRole(deps, siteId, "embeddings", {
      provider: "openai",
      model: "e",
      enabled: true,
      effort: "high",
    });
    expect((await resolveRole(deps, siteId, "embeddings")).effort).toBeNull();
  });

  it("hands the role's effort to the adapter and records thinking tokens", async () => {
    const { adapters, anthropic } = fakeAdapters();
    const config = testConfig(t.url, { ANTHROPIC_API_KEY: "sk-a-1234" });
    let seen: string | undefined;
    const original = anthropic.generateText.bind(anthropic);
    anthropic.generateText = async (ctx, req) => {
      seen = ctx.effort;
      return original(ctx, req);
    };
    anthropic.enqueue({
      text: "ok",
      usage: { inputTokens: 10, outputTokens: 900, cachedInputTokens: 0, thinkingTokens: 700 },
    });
    const llm = createLlm({ db: t.db, config, siteId, adapters });
    await llm.generateText({ role: "review", messages: [{ role: "user", content: "x" }] });
    expect(seen).toBe("medium");
    const [row] = await t.db.select().from(llmCalls).where(eq(llmCalls.siteId, siteId));
    expect(row?.outputTokens).toBe(900);
    expect(row?.thinkingTokens).toBe(700);
  });
});

describe("effort in the settings API", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("lists efforts, saves one, and rejects an unknown level", async () => {
    const list = (await t.request("admin", "GET", "/api/settings/models")).json() as {
      roles: { role: string; effort: string | null }[];
    };
    const by = Object.fromEntries(list.roles.map((r) => [r.role, r.effort]));
    expect(by).toMatchObject({
      writing: "medium",
      review: "medium",
      research: "low",
      fast: "low",
      vision: "low",
      embeddings: null,
      image: null,
    });
    const ok = await t.request("admin", "PUT", "/api/settings/models/writing", {
      provider: "anthropic",
      model: "claude-x",
      enabled: true,
      effort: "high",
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ role: { role: "writing", effort: "high" } });
    const bad = await t.request("admin", "PUT", "/api/settings/models/writing", {
      provider: "anthropic",
      model: "claude-x",
      enabled: true,
      effort: "max",
    });
    expect(bad.statusCode).toBe(400);
    await t.request("admin", "DELETE", "/api/settings/models/writing");
  });
});

// ---- writer integration ----

describe("the writer and sentences about the sources", () => {
  let t: TestApp;
  let s: Scripted;
  beforeAll(async () => {
    t = await createTestApp();
    t.registerJobs();
  });
  afterAll(async () => {
    await t.cleanup();
  });
  beforeEach(() => {
    s = scripted(t);
    installWeb();
  });

  it("is not stopped by a sentence about the sources: only the editor can change it", async () => {
    const html = `${draftHtml()}<p>The sources give slightly different pH targets for this.</p>`;
    s.set({ draft: jsonReply(writerObject({ html })) });
    const { article } = await queueWrite(t);
    await t.runJobs();
    // Code has no process-talk check; the editor changed nothing, so it stays.
    const a = await articleRow(t, article.id);
    expect(a.status).toBe("review");
    expect(a.attributes).toMatchObject({ revised: false });
  });
});
