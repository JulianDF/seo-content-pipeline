import type { LinkCheck } from "@scp/shared/articles";
import * as cheerio from "cheerio";
import { FetchError, type FetchOptions, fetchPublicUrl } from "../../lib/fetch.js";
import { countWords, htmlToText } from "../../lib/html.js";
import { isElement, parsePage, removeNodes } from "../../lib/html-parse.js";
import { wordSet } from "./links.js";

/** Page text, the existing post of a refresh, and link loading checks. */

const CHECK_CONCURRENCY = 3;

export type FetchHooks = Pick<FetchOptions, "resolver" | "request">;

const NOT_PAGE_TEXT = new Set(
  "script,style,noscript,template,nav,header,footer,aside,form,svg,iframe".split(","),
);

/** Title and main text of a page. Both are "" for a page over the limits of `lib/html-parse.ts`. */
export function pageText(html: string): { title: string; text: string } {
  const doc = parsePage(html);
  if (!doc) return { title: "", text: "" };
  const $ = cheerio.load(doc);
  const title =
    $('meta[property="og:title"]').attr("content")?.trim() || $("title").first().text().trim();
  removeNodes(doc, (n) => isElement(n) && NOT_PAGE_TEXT.has(n.name));
  const main = $("main").first().html() ?? $("article").first().html() ?? $("body").html() ?? "";
  return { title: title.replace(/\s+/g, " ").slice(0, 300), text: htmlToText(main) };
}

export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---- the existing post of a refresh ----

/** Words of the existing post sent to the writer and the editor. Normal posts are complete. */
export const EXISTING_POST_WORDS = 12_000;

/** The existing post for the models: whole, or cut after the last top-level block that fits. */
export function existingPostHtml(html: string, language: string): { html: string; cut: boolean } {
  const $ = cheerio.load(html, null, false);
  let words = 0;
  let kept = "";
  for (const node of $.root().contents().toArray()) {
    const block = $.html(node);
    words += countWords(htmlToText(block), language);
    if (kept.trim() !== "" && words > EXISTING_POST_WORDS) return { html: kept, cut: true };
    kept += block;
  }
  return { html, cut: false };
}

// ---- links in the text ----

/** Most links one check loads; the rest are not checked. */
const MAX_LINKS_CHECKED = 25;
/** Characters of one cited page shown to the AI editor. */
export const PAGE_EXCERPT_CHARS = 3000;
const CHUNK_CHARS = 700;
const CHUNKS = new RegExp(`[\\s\\S]{1,${CHUNK_CHARS}}(?:\\s|$)|\\S{${CHUNK_CHARS}}`, "g");

export type LoadedPage = {
  url: string;
  title: string;
  /** The page's text, or "" when it loaded but has none we can read (a PDF, a very large page). */
  text: string;
  check: LinkCheck;
};

/** Failures that mean the page does not exist. Anything else may be a site refusing programs. */
const GONE_STATUSES = [404, 410];
const GONE_CODES = ["dns_failed", "invalid_url"];

/** Loads each URL through the SSRF-safe fetcher: whether it works, and what it says. */
export async function loadPages(
  urls: readonly string[],
  hooks?: FetchHooks,
): Promise<LoadedPage[]> {
  const list = [...new Set(urls)].slice(0, MAX_LINKS_CHECKED);
  return mapLimited(list, CHECK_CONCURRENCY, async (url): Promise<LoadedPage> => {
    const result = (ok: boolean, reason: string, gone = false, title = "", text = "") => ({
      url,
      title,
      text,
      check: { ok, reason, checked_at: new Date().toISOString(), ...(gone ? { gone } : {}) },
    });
    try {
      const page = await fetchPublicUrl(url, {
        accept: ["text/", "application/"],
        timeoutMs: 10_000,
        ...(hooks ?? {}),
      });
      if (page.status < 200 || page.status >= 300) {
        return result(false, `HTTP ${page.status}`, GONE_STATUSES.includes(page.status));
      }
      if (/html/i.test(page.contentType)) {
        const { title, text } = pageText(page.text);
        return result(true, "loaded", false, title, text);
      }
      const plain = /^text\//i.test(page.contentType) ? page.text : "";
      return result(true, "loaded", false, "", plain);
    } catch (err) {
      if (!(err instanceof FetchError)) {
        return result(false, err instanceof Error ? err.message : "failed to load");
      }
      if (err.code === "too_large" || err.code === "unsupported_content_type") {
        return result(true, "loaded");
      }
      return result(false, err.message, GONE_CODES.includes(err.code));
    }
  });
}

/** The text of the blocks that link to a page, or all of the article's when only its list does. */
export function textAroundLink(bodyHtml: string, url: string): string {
  const $ = cheerio.load(bodyHtml, null, false);
  const blocks = $("a")
    .filter((_, el) => $(el).attr("href") === url)
    .closest("p,li,td,blockquote");
  return blocks.length > 0 ? blocks.text() : htmlToText(bodyHtml);
}

/** The parts of a page that share most words with `about`, in page order, within the size cap. */
export function pageExcerpt(text: string, about: string, language: string): string {
  if (text.length <= PAGE_EXCERPT_CHARS) return text;
  const want = wordSet(about, language);
  const chunks = text
    .split(/\n{2,}/)
    .flatMap((p) => p.match(CHUNKS) ?? [])
    .map((c) => c.trim());
  const ranked = chunks
    .map((c, i) => ({ i, score: [...wordSet(c, language)].filter((w) => want.has(w)).length }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const picked = new Set<number>();
  let size = 0;
  for (const { i } of ranked) {
    size += (chunks[i] as string).length + 5;
    if (size > PAGE_EXCERPT_CHARS) break;
    picked.add(i);
  }
  return chunks.filter((_, i) => picked.has(i)).join("\n...\n");
}
