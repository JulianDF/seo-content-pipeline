import type { SiteCheck, SiteCheckItem } from "@scp/shared/wordpress";
import * as cheerio from "cheerio";
import type { Db } from "../../db/client.js";
import { describeConnection } from "../../lib/connections.js";
import {
  ACCEPT_HTML,
  ACCEPT_TEXT,
  FetchError,
  type FetchedPage,
  type FetchOptions,
  fetchPublicUrl,
} from "../../lib/fetch.js";
import { getSetting, setSetting } from "../../settings/store.js";
import { listSyncedPosts } from "./service.js";

/**
 * The site check: technical facts about the pages the WordPress site publishes, read from its
 * most recent published post and its robots.txt. Plain code, no model. It never blocks a push.
 */

/** Crawlers of search engines and of ChatGPT search. Blocked, the page cannot be found there. */
const CRAWLERS = ["Googlebot", "Bingbot", "OAI-SearchBot"];

/** Test hooks for the fetches. */
let fetchHooks: Pick<FetchOptions, "resolver" | "request"> | undefined;
export function setSiteCheckFetchHooks(hooks: typeof fetchHooks): void {
  fetchHooks = hooks;
}

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const filled = (v: unknown): boolean =>
  typeof v === "string" ? v.trim() !== "" : Array.isArray(v) ? v.some(filled) : isNode(v);

/** Every object in the page's JSON-LD, nested ones and those in @graph included. */
function jsonLdNodes($: cheerio.CheerioAPI): { nodes: Node[]; unreadable: boolean } {
  const nodes: Node[] = [];
  let unreadable = false;
  $('script[type="application/ld+json"]').each((_, el) => {
    const queue: unknown[] = [];
    try {
      queue.push(JSON.parse($(el).text()));
    } catch {
      unreadable = true;
    }
    for (let v = queue.pop(); v !== undefined; v = queue.pop()) {
      if (typeof v !== "object" || v === null) continue;
      if (isNode(v)) nodes.push(v);
      for (const child of Object.values(v)) queue.push(child);
    }
  });
  return { nodes, unreadable };
}

/** Article, NewsArticle, BlogPosting and the like, with or without the schema.org address. */
const isArticle = (n: Node): boolean =>
  listOf(n["@type"]).some((x) => typeof x === "string" && /(Article|BlogPosting)$/.test(x));

function articleMarkup($: cheerio.CheerioAPI): { item: SiteCheckItem; authors: string[] } {
  const { nodes, unreadable } = jsonLdNodes($);
  const authorNames = (article: Node): string[] =>
    listOf(article.author)
      .flatMap((a) => {
        if (!isNode(a)) return [a];
        // An author is often only a reference to another node: {"@id": "..."}.
        const id = a["@id"];
        return [a.name, ...nodes.filter((n) => id && n["@id"] === id).map((n) => n.name)];
      })
      .filter((x): x is string => typeof x === "string" && x.trim() !== "");
  const missingIn = (article: Node): string[] => [
    ...(filled(article.headline) ? [] : ["headline"]),
    ...(authorNames(article).length > 0 ? [] : ["author name"]),
    ...["datePublished", "dateModified", "image"].filter((f) => !filled(article[f])),
  ];
  // A page can also describe related posts. The most complete article is the page's own.
  const best = nodes
    .filter(isArticle)
    .map((article) => ({ article, missing: missingIn(article) }))
    .sort((a, b) => a.missing.length - b.missing.length)[0];
  if (best) {
    const status = best.missing.length === 0 ? "ok" : "missing";
    return {
      item: { key: "markup", status, details: best.missing },
      authors: authorNames(best.article),
    };
  }
  // Broken JSON, or Article markup written into the HTML, which this check does not read.
  const other = unreadable || $('[itemtype$="Article"], [itemtype$="BlogPosting"]').length > 0;
  return {
    item: { key: "markup", status: other ? "unknown" : "missing", details: [] },
    authors: [],
  };
}

const BYLINE =
  '[rel~="author"], [itemprop~="author"], a[href*="/author/"], .author, .byline, .entry-author, .post-author, .posted-by, [class*="wp-block-post-author"]';

/** Whether a reader sees who wrote the post: author markup, or the known author's name. */
function hasByline($: cheerio.CheerioAPI, authors: readonly string[]): boolean {
  const body = $("body").clone();
  body.find("script, style, noscript, template, #comments, .comments-area").remove();
  if (body.find(BYLINE).text().trim() !== "") return true;
  const text = body.text().replaceAll(/\s+/g, " ");
  return authors.some((a) => text.includes(a.trim()));
}

export function checkPage(page: Pick<FetchedPage, "text" | "headers">): SiteCheckItem[] {
  const $ = cheerio.load(page.text);
  const item = (key: SiteCheckItem["key"], ok: boolean): SiteCheckItem => ({
    key,
    status: ok ? "ok" : "missing",
    details: [],
  });
  const { item: markup, authors } = articleMarkup($);
  const image = $('meta[property="og:image"], meta[property="og:image:url"]').attr("content");
  const robots = $("meta[name][content]")
    .toArray()
    .filter((el) => /^(robots|googlebot|bingbot)$/i.test($(el).attr("name") ?? ""))
    .map((el) => $(el).attr("content"));
  const noindex = [...robots, page.headers["x-robots-tag"]].some((v) =>
    /\b(noindex|none)\b/i.test(v ?? ""),
  );
  return [
    item("byline", hasByline($, authors)),
    markup,
    item("og_image", (image ?? "").trim() !== ""),
    item("indexable", !noindex),
  ];
}

// ---- robots.txt ----

/** Whether a robots.txt path pattern (`*` any text, a final `$` the end) matches the path. */
function patternMatches(pattern: string, path: string): boolean {
  const toEnd = pattern.endsWith("$");
  const parts = (toEnd ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts.shift() ?? "";
  if (!path.startsWith(first)) return false;
  let at = first.length;
  const last = toEnd ? parts.pop() : undefined;
  for (const part of parts) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!toEnd) return true;
  return last === undefined
    ? at === path.length
    : path.length - last.length >= at && path.endsWith(last);
}

/**
 * Whether robots.txt lets a crawler load a path (RFC 9309): the groups that name the crawler,
 * else the `*` groups; the longest matching rule wins, and allow wins a tie.
 */
export function robotsAllows(robots: string, crawler: string, path: string): boolean {
  const groups = new Map<string, { allow: boolean; pattern: string }[]>();
  let agents: string[] = [];
  let inRules = false;
  for (const line of robots.replace(/^\ufeff/, "").split(/\r\n|\r|\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line);
    const field = m?.[1]?.toLowerCase();
    const value = m?.[2]?.trim() ?? "";
    if (field === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value.toLowerCase());
      for (const a of agents) if (!groups.has(a)) groups.set(a, []);
    } else if (field === "allow" || field === "disallow") {
      inRules = true;
      if (value === "") continue;
      const pattern = value.replaceAll(/[^\p{ASCII}]+/gu, encodeURIComponent);
      for (const a of agents) groups.get(a)?.push({ allow: field === "allow", pattern });
    }
  }
  const rules = groups.get(crawler.toLowerCase()) ?? groups.get("*") ?? [];
  const best = rules
    .filter((r) => patternMatches(r.pattern, path))
    .sort((a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow))[0];
  return best?.allow ?? true;
}

// ---- The check ----

/** The page, or a sentence that says why it did not load. */
async function load(url: string, accept: readonly string[]): Promise<FetchedPage | string> {
  try {
    return await fetchPublicUrl(url, { accept, maxBytes: 5_000_000, ...(fetchHooks ?? {}) });
  } catch (err) {
    if (err instanceof FetchError) return err.message;
    throw err;
  }
}

async function checkRobots(pageUrl: string): Promise<SiteCheckItem> {
  const { origin, pathname, search } = new URL(pageUrl);
  const res = await load(`${origin}/robots.txt`, ACCEPT_TEXT);
  if (typeof res === "string" || res.status >= 500) {
    return { key: "robots", status: "unknown", details: [] };
  }
  // A site without a robots.txt lets every crawler in.
  const text = res.status >= 200 && res.status < 300 ? res.text : "";
  const blocked = CRAWLERS.filter((c) => !robotsAllows(text, c, `${pathname}${search}`));
  return { key: "robots", status: blocked.length > 0 ? "missing" : "ok", details: blocked };
}

async function baseUrlOf(db: Db, siteId: string): Promise<string | null> {
  const conn = await describeConnection({ db }, siteId, "wordpress");
  return typeof conn?.config.base_url === "string" ? conn.config.base_url : null;
}

/** The last result for the connected site, or null when the check never ran on it. */
export async function getSiteCheck(db: Db, siteId: string): Promise<SiteCheck | null> {
  const check = await getSetting(db, siteId, "site_check");
  return check && check.base_url === (await baseUrlOf(db, siteId)) ? check : null;
}

/** Checks the most recent synced post and stores the result. Null when there is no post yet. */
export async function runSiteCheck(db: Db, siteId: string): Promise<SiteCheck | null> {
  const baseUrl = await baseUrlOf(db, siteId);
  const [post] = await listSyncedPosts(db, siteId, { limit: 1 });
  if (baseUrl === null || !post) return null;
  const page = await load(post.url, ACCEPT_HTML);
  const loaded = typeof page !== "string" && page.status >= 200 && page.status < 300;
  const unread = (["byline", "markup", "og_image", "indexable"] as const).map((key) => ({
    key,
    status: "unknown" as const,
    details: [],
  }));
  const check: SiteCheck = {
    base_url: baseUrl,
    page_url: post.url,
    checked_at: new Date().toISOString(),
    error: loaded
      ? null
      : typeof page === "string"
        ? page
        : `The page answered with HTTP ${page.status}.`,
    items: [
      ...(loaded ? checkPage(page) : unread),
      await checkRobots(typeof page === "string" ? post.url : page.url),
    ],
  };
  await setSetting(db, siteId, "site_check", check);
  return check;
}
