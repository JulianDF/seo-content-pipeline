import { createHash } from "node:crypto";
import {
  ACCEPT_FEEDS,
  ACCEPT_HTML,
  FetchError,
  type FetchOptions,
  fetchPublicUrl,
} from "../../lib/fetch.js";
import { htmlToText } from "../../lib/html.js";
import {
  elementsNamed,
  type HtmlElement,
  isElement,
  parseXml,
  textOf,
  walk,
} from "../../lib/html-parse.js";
import { pageText } from "../articles/sources.js";

/**
 * Loading and comparing the sources of the research watch list. Plain code, no model: what a
 * page says, what is new in it, what a feed lists, and whether a quote is on a page.
 */

export const PAGE_LIMITS = {
  timeoutMs: 20_000,
  maxBytes: 5_000_000,
  /** Characters kept of one page; the rest is not read and the run report says so. */
  pageChars: 40_000,
  /** A page with less text than this is blocked or built by scripts. */
  minTextChars: 200,
  /** Shorter paragraphs are labels and navigation; a change in them alone is not a change. */
  minParagraphChars: 25,
  /** A shorter quote could occur anywhere. */
  minQuoteChars: 20,
  feedSummaryChars: 800,
} as const;

/** Test hooks for the fetches. */
let fetchHooks: Pick<FetchOptions, "resolver" | "request"> | undefined;
export function setResearchFetchHooks(hooks: typeof fetchHooks): void {
  fetchHooks = hooks;
}

export type Loaded<T> = ({ ok: true; finalUrl: string } & T) | { ok: false; error: string };

async function load(url: string, accept: readonly string[], attempts = 2) {
  for (let i = 1; ; i += 1) {
    try {
      const page = await fetchPublicUrl(url, {
        accept,
        timeoutMs: PAGE_LIMITS.timeoutMs,
        maxBytes: PAGE_LIMITS.maxBytes,
        ...(fetchHooks ?? {}),
      });
      if (page.status >= 200 && page.status < 300) return page;
      if (page.status < 500 || i >= attempts) return `The page answered with HTTP ${page.status}.`;
    } catch (err) {
      if (!(err instanceof FetchError)) throw err;
      const passing = ["timeout", "network_error", "dns_failed"].includes(err.code);
      if (!passing || i >= attempts) return err.message;
    }
  }
}

const collapse = (s: string) => s.replaceAll(/\s+/g, " ").trim();

/** The page's main text, one paragraph per block, separated by blank lines. */
export async function loadPage(url: string): Promise<Loaded<{ text: string; cut: boolean }>> {
  const page = await load(url, ACCEPT_HTML);
  if (typeof page === "string") return { ok: false, error: page };
  const clean = pageText(page.text)
    .text.split(/\n{2,}/)
    .map(collapse)
    .filter((p) => p !== "")
    .join("\n\n");
  if (clean.length < PAGE_LIMITS.minTextChars) {
    return { ok: false, error: "The page has no readable text (blocked, or built by scripts)." };
  }
  return {
    ok: true,
    finalUrl: page.url,
    text: clean.slice(0, PAGE_LIMITS.pageChars),
    cut: clean.length > PAGE_LIMITS.pageChars,
  };
}

// ---- What changed ----

const DATE_LINE = /^(last (updated|modified|reviewed)|updated|published|posted)\b.{0,60}$/i;

/** Whether a paragraph carries content: not a label, a menu entry or an "updated on" line. */
function isContent(p: string): boolean {
  return p.length >= PAGE_LIMITS.minParagraphChars && !DATE_LINE.test(p);
}

export function textHash(text: string): string {
  const content = text.split("\n\n").filter(isContent).join("\n");
  return createHash("sha256").update(content).digest("hex");
}

/**
 * The passages of `now` that are not in `before`, each with the paragraph before and after it
 * (new paragraphs start with "+ "), and the paragraphs that are gone. Null when only labels,
 * dates or the order changed.
 */
export function changedPassages(
  before: string,
  now: string,
): { passages: string; removed: string } | null {
  if (textHash(before) === textHash(now)) return null;
  const old = new Set(before.split("\n\n"));
  const paras = now.split("\n\n");
  const current = new Set(paras);
  const isNew = (p: string) => isContent(p) && !old.has(p);
  const removed = [...old].filter((p) => isContent(p) && !current.has(p)).join("\n\n");
  const out: string[] = [];
  let last = -1;
  for (const [i, p] of paras.entries()) {
    const near = [paras[i - 1], p, paras[i + 1]].some((x) => x !== undefined && isNew(x));
    if (!near) continue;
    if (last !== -1 && last !== i - 1) out.push("[...]");
    out.push(isNew(p) ? `+ ${p}` : p);
    last = i;
  }
  if (out.length === 0 && removed === "") return null;
  return { passages: out.join("\n\n"), removed };
}

// ---- Quotes ----

/** Text with quote marks, dashes and white space made alike, for comparing a quote. */
export function comparable(text: string): string {
  return collapse(
    text
      .normalize("NFKC")
      .replaceAll(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "")
      .replaceAll(/[\u2018\u2019\u201a\u201b\u2032`]/g, "'")
      .replaceAll(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"')
      .replaceAll(/[\u2010-\u2015\u2212]/g, "-"),
  );
}

/** Whether the page really contains the quote. Only white space and quote marks may differ. */
export function quoteOnPage(quote: string, text: string): boolean {
  const q = comparable(quote).replace(/^["']+|["']+$/g, "");
  return q.length >= PAGE_LIMITS.minQuoteChars && comparable(text).includes(q);
}

// ---- Feeds ----

export type FeedItem = {
  id: string;
  title: string;
  url: string;
  summary: string;
  /** ISO time, or null when the feed gives none. */
  date: string | null;
};

/** The items of a feed. Null when it is not one, or over the limits of `lib/html-parse.ts`. */
export function parseFeed(xml: string): FeedItem[] | null {
  const doc = parseXml(xml);
  if (!doc || elementsNamed(doc, ["rss", "feed", "rdf:RDF"]).length === 0) return null;
  const items: HtmlElement[] = [];
  walk(doc, (n) => {
    if (!isElement(n) || (n.name !== "item" && n.name !== "entry")) return undefined;
    items.push(n);
    // No feed has items in items. Reading the outer text once for each inner one would be slow.
    return false;
  });
  return items.flatMap((item): FeedItem[] => {
    const children = item.children.filter(isElement);
    const first = (name: string) => {
      const el = children.find((c) => c.name === name);
      return el ? textOf(el).trim() : "";
    };
    const alternate = children.find(
      (c) => c.name === "link" && (c.attribs.rel ?? "alternate") === "alternate",
    );
    const url = alternate?.attribs.href?.trim() || first("link");
    if (!/^https?:\/\//.test(url)) return [];
    const time = Date.parse(first("pubDate") || first("published") || first("updated"));
    return [
      {
        id: (first("guid") || first("id") || url).slice(0, 500),
        title: collapse(htmlToText(first("title"))).slice(0, 300) || url,
        url,
        summary: collapse(htmlToText(first("description") || first("summary"))).slice(
          0,
          PAGE_LIMITS.feedSummaryChars,
        ),
        date: Number.isNaN(time) ? null : new Date(time).toISOString(),
      },
    ];
  });
}

export async function loadFeed(url: string): Promise<Loaded<{ items: FeedItem[] }>> {
  const page = await load(url, ACCEPT_FEEDS);
  if (typeof page === "string") return { ok: false, error: page };
  const items = parseFeed(page.text);
  if (!items) return { ok: false, error: "The address does not return an RSS or Atom feed." };
  return { ok: true, finalUrl: page.url, items };
}

/** A comparable form of an address: no "www.", fragment or trailing slash. */
export function normalizeUrl(url: string): string {
  if (!URL.canParse(url)) return url;
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
}
