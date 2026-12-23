import {
  LENGTH_TOLERANCE,
  type LinkCandidate,
  type LinkCheck,
  type StoredPlan,
} from "@scp/shared/articles";
import type {
  ImageMissingAlt,
  KeywordMeasure,
  LinkMeasure,
  Measurements,
  UnverifiedLink,
} from "@scp/shared/measurements";
import * as cheerio from "cheerio";
import { countWords, htmlToText, splitSections } from "../../lib/html.js";
import { isExternalLink, isOwnLink, ownHostsOf, webHostOf } from "../../lib/own-links.js";
import {
  allWordsMatcher,
  countCharacters,
  matcher,
  splitSentences,
  wordTokens,
} from "../../lib/text-match.js";
import { getArticleImages } from "../images/service.js";
import { ownSiteUrls } from "../site/own-urls.js";
import { getSiteProfile } from "../site/profile.js";
import type { AppContext } from "../types.js";
import { listSyncedPosts } from "../wordpress/service.js";
import { normalizeUrl, overlap, wordSet } from "./links.js";
import {
  type ArticleRow,
  getCurrentVersionRow,
  readPlan,
  readReport,
  requestedWordsOf,
} from "./service.js";
import {
  articleWordCount,
  sourcesHeadingOf,
  sourcesListWordCount,
  sourcesSectionKey,
} from "./sources-list.js";

export { sourcesHeadingOf };

/**
 * Measurements of an article: counts and lists computed by code, handed to the AI editor and
 * shown to the person as facts. Nothing here passes or fails anything.
 */

export type MeasureInput = {
  html: string;
  title: string;
  metaTitle: string;
  metaDescription: string;
  /** The excerpt for listing pages; "" when there is none. */
  excerpt?: string;
  slug: string;
  targetKeyword: string;
  language: string;
  revision: number;
  versionId: string | null;
  plan: StoredPlan | null;
  /** The length the brief asked for, or null. */
  requestedWords: number | null;
  /** Addresses of the site's own pages (profile URL, WordPress URL, synced post origins). */
  ownUrls: readonly string[];
  /** URLs of the site's synced posts: an internal link to one of these is a known page. */
  knownPages?: readonly string[];
  /** Images in the article's slots (featured image and others), and those without alt text. */
  slotImageCount?: number;
  slotImagesMissingAlt?: readonly ImageMissingAlt[];
  /** Results of loading links, by URL (from the editorial report). */
  linkChecks?: Readonly<Record<string, LinkCheck>>;
  /** The heading of the article's sources list (article attribute `sources_heading`), or null. */
  sourcesHeading?: string | null;
  now?: Date;
};

/** Planned headings count as present when a text heading shares this share of their words. */
const HEADING_MATCH = 0.34;

function sectionOf(html: string): Map<string, string> {
  return new Map(splitSections(html).map((s) => [s.key, s.html]));
}

function linksIn(html: string): { href: string; text: string; section_key: string }[] {
  const out: { href: string; text: string; section_key: string }[] = [];
  for (const [key, sectionHtml] of sectionOf(html)) {
    const $ = cheerio.load(sectionHtml, null, false);
    $("a[href]").each((_, el) => {
      out.push({
        href: ($(el).attr("href") ?? "").trim(),
        text: $(el).text().replace(/\s+/g, " ").trim(),
        section_key: key,
      });
    });
  }
  return out;
}

function keywordMeasure(i: MeasureInput, intro: string, headings: string[], body: string) {
  const keyword = i.targetKeyword.trim();
  if (keyword === "" || wordTokens(keyword, i.language).length === 0) return null;
  const m = matcher(keyword, i.language);
  const has = (text: string) => text.trim() !== "" && m.find(wordTokens(text, i.language)) >= 0;
  const bodyTokens = wordTokens(body, i.language);
  const countIn = (mm: ReturnType<typeof matcher>) => {
    let n = 0;
    let rest = bodyTokens;
    for (;;) {
      const at = mm.find(rest);
      if (at < 0) return n;
      n += 1;
      rest = rest.slice(at + Math.max(1, mm.tokens.length));
    }
  };
  const occurrences = countIn(m);
  const all = allWordsMatcher(keyword, i.language);
  const close = (text: string) => text.trim() !== "" && all.test(wordTokens(text, i.language));
  const closeSentences = (text: string) =>
    splitSentences(text, i.language).filter((s) => close(s)).length;
  // Longest run of the keyword's words, in order and next to each other, that the body uses.
  const words = m.tokens;
  let longest: string | null = null;
  let longestCount = 0;
  search: for (let len = words.length - 1; len >= 2; len--) {
    for (let from = 0; from + len <= words.length; from++) {
      const sub = words.slice(from, from + len);
      const n = countIn(matcher(sub.join(" "), i.language, 0));
      if (n > 0) {
        longest = sub.join(" ");
        longestCount = n;
        break search;
      }
    }
  }
  const out: KeywordMeasure = {
    keyword,
    in_title: has(i.title),
    in_meta_title: has(i.metaTitle),
    in_meta_description: has(i.metaDescription),
    in_slug: has(i.slug.replaceAll("-", " ")),
    in_introduction: has(intro),
    headings_with_keyword: headings.filter(has).length,
    occurrences,
    close_in_title: close(i.title),
    close_in_introduction: closeSentences(intro) > 0,
    close_occurrences: closeSentences(body),
    close_headings_with_keyword: headings.filter(close).length,
    longest_subphrase: longest,
    longest_subphrase_occurrences: longestCount,
  };
  return out;
}

/** Measurements of one text of an article. Cheap: no network, no model. */
export function measureArticle(i: MeasureInput): Measurements {
  const $ = cheerio.load(i.html, null, false);
  const own = ownHostsOf(i.ownUrls);
  const text = htmlToText(i.html);
  const sections = splitSections(i.html);
  const headings = $("h1,h2,h3,h4,h5,h6")
    .toArray()
    .map((el) => ({
      level: Number(el.tagName.slice(1)),
      text: $(el).text().replace(/\s+/g, " ").trim(),
    }));
  const paragraphs = $("p")
    .toArray()
    .map((el) => $(el).text().replace(/\s+/g, " ").trim())
    .filter((p) => p !== "");
  const intro = sections[0] && sections[0].level === 0 ? htmlToText(sections[0].html) : "";

  const external: LinkMeasure[] = [];
  const internal: LinkMeasure[] = [];
  const listed: LinkMeasure[] = [];
  const sourcesKey = sourcesSectionKey(i.html, i.sourcesHeading);
  for (const l of linksIn(i.html)) {
    const entry = { url: l.href, text: l.text, section_key: l.section_key };
    if (sourcesKey !== null && l.section_key === sourcesKey) listed.push(entry);
    else if (isExternalLink(l.href, own)) external.push(entry);
    // mailto:, tel: and other non-web links are neither internal nor external pages.
    else if (!/^[a-z][a-z0-9+.-]*:/i.test(l.href) || /^https?:/i.test(l.href)) internal.push(entry);
  }
  const hostCounts = new Map<string, number>();
  for (const l of external) {
    const h = webHostOf(l.url) ?? l.url;
    hostCounts.set(h, (hostCounts.get(h) ?? 0) + 1);
  }

  const present = new Set(
    [...external, ...internal].map((l) => normalizeUrl(l.url)).filter((u) => u !== null),
  );
  const requested: LinkCandidate[] = i.plan?.required_links ?? [];

  const textHeadings = sections.filter((s) => s.level > 0).map((s) => s.heading);
  const missingHeadings = (i.plan?.outline ?? [])
    .map((o) => o.heading)
    .filter((h) => {
      const want = wordSet(h, i.language);
      return !textHeadings.some((t) => overlap(want, wordSet(t, i.language)) >= HEADING_MATCH);
    });

  const missingAlt: ImageMissingAlt[] = [...(i.slotImagesMissingAlt ?? [])];
  $("img").each((_, el) => {
    if (($(el).attr("alt") ?? "").trim() === "") {
      missingAlt.push({ image_id: null, slot: "html", src: $(el).attr("src") ?? null });
    }
  });

  return {
    revision: i.revision,
    version_id: i.versionId,
    computed_at: (i.now ?? new Date()).toISOString(),
    language: i.language,
    words: articleWordCount(i.html, i.language, i.sourcesHeading),
    target_words: i.plan?.target_word_count ?? null,
    requested_words: i.requestedWords,
    title_chars: countCharacters(i.title.trim()),
    meta_title_chars: countCharacters(i.metaTitle.trim()),
    meta_description_chars: countCharacters(i.metaDescription.trim()),
    excerpt_chars: countCharacters((i.excerpt ?? "").trim()),
    slug: i.slug,
    slug_words: i.slug.split("-").filter((w) => w !== "").length,
    headings: headings.filter((h) => h.level > 1),
    h1_in_body: headings.filter((h) => h.level === 1).length,
    paragraphs: paragraphs.length,
    longest_paragraph_words: Math.max(0, ...paragraphs.map((p) => countWords(p, i.language))),
    keyword: keywordMeasure(
      i,
      intro,
      headings.filter((h) => h.level > 1).map((h) => h.text),
      text,
    ),
    external_links: {
      total: external.length,
      by_host: [...hostCounts.entries()]
        .map(([host, count]) => ({ host, count }))
        .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host)),
      links: external,
    },
    internal_links: { total: internal.length, links: internal },
    sources_list: {
      heading: sourcesKey === null ? null : (i.sourcesHeading ?? null),
      total: listed.length,
      links: listed,
      words: sourcesListWordCount(i.html, i.language, i.sourcesHeading),
    },
    requested_links: requested.map((r) => {
      const n = normalizeUrl(r.url);
      return { url: r.url, title: r.title, present: n !== null && present.has(n) };
    }),
    planned_headings_missing: missingHeadings,
    images: { total: $("img").length + (i.slotImageCount ?? 0), missing_alt: missingAlt },
    unverified_links: unverifiedLinks(
      i,
      [...external, ...listed.filter((l) => isExternalLink(l.url, own))],
      internal,
      own,
    ),
  };
}

/**
 * Links that are not shown to work: an external link that is not a verified source of the
 * plan and did not load (or was not checked), and a link to the site that is not one of its
 * known pages. Relative links cannot be checked and are listed too.
 */
function unverifiedLinks(
  i: MeasureInput,
  external: readonly LinkMeasure[],
  internal: readonly LinkMeasure[],
  own: ReadonlySet<string>,
): UnverifiedLink[] {
  const verified = new Set(
    (i.plan?.verified_sources ?? []).map((v) => normalizeUrl(v.url)).filter((u) => u !== null),
  );
  const known = new Set(
    [...(i.knownPages ?? []), ...(i.plan?.link_candidates ?? []).map((c) => c.url)]
      .map((u) => normalizeUrl(u))
      .filter((u) => u !== null),
  );
  const checks = new Map(
    Object.entries(i.linkChecks ?? {}).map(([url, c]) => [normalizeUrl(url) ?? url, c]),
  );
  const out: UnverifiedLink[] = [];
  const seen = new Set<string>();
  const add = (url: string, reason: string) => {
    if (seen.has(url)) return;
    seen.add(url);
    out.push({ url, reason });
  };
  for (const l of external) {
    const n = normalizeUrl(l.url);
    if (n === null) {
      add(l.url, "not a web address");
      continue;
    }
    if (verified.has(n)) continue;
    const c = checks.get(n);
    if (c?.ok) continue;
    add(l.url, c ? c.reason : "not checked: it is not one of the verified sources");
  }
  for (const l of internal) {
    const n = normalizeUrl(l.url);
    if (n === null) {
      add(l.url, "relative or unusual address, not checked");
      continue;
    }
    if (known.has(n)) continue;
    if (own.size > 0 && isOwnLink(l.url, own)) {
      add(l.url, "not one of the site's synced posts");
    }
  }
  return out;
}

/** The measurements as plain lines for the editor's prompt. */
export function renderMeasurements(m: Measurements): string {
  const over =
    m.requested_words && m.words > m.requested_words * (1 + LENGTH_TOLERANCE)
      ? ` Over the length budget by ${Math.round((m.words / m.requested_words - 1) * 100)}% (up to ${Math.round(LENGTH_TOLERANCE * 100)}% is fine).`
      : "";
  const lines = [
    `Words (without the sources list): ${m.words}${m.target_words ? ` (plan's guide: about ${m.target_words})` : ""}${m.requested_words ? ` (brief asked for about ${m.requested_words})` : ""}${over}`,
    `Title: ${m.title_chars} characters. SEO title: ${m.meta_title_chars}. Meta description: ${m.meta_description_chars}. Excerpt: ${m.excerpt_chars}. Slug: "${m.slug}" (${m.slug_words} words).`,
    `Paragraphs: ${m.paragraphs}; the longest has ${m.longest_paragraph_words} words.`,
    `Headings (${m.headings.length}): ${m.headings.map((h) => `h${h.level} "${h.text}"`).join("; ") || "none"}`,
  ];
  if (m.h1_in_body > 0) lines.push(`h1 elements in the body: ${m.h1_in_body}`);
  if (m.keyword) {
    const k = m.keyword;
    lines.push(
      `Target keyword "${k.keyword}", exact phrase: title ${k.in_title ? "yes" : "no"}, SEO title ${k.in_meta_title ? "yes" : "no"}, meta description ${k.in_meta_description ? "yes" : "no"}, slug ${k.in_slug ? "yes" : "no"}, introduction ${k.in_introduction ? "yes" : "no"}, subheadings ${k.headings_with_keyword}, body matches ${k.occurrences}.`,
    );
    if (k.close_occurrences !== undefined) {
      const sub =
        k.longest_subphrase && (k.longest_subphrase_occurrences ?? 0) > 0
          ? ` Longest part of it used in the body: "${k.longest_subphrase}", ${k.longest_subphrase_occurrences} times.`
          : "";
      lines.push(
        `Target keyword, all its words together in one sentence (any order): title ${k.close_in_title ? "yes" : "no"}, introduction ${k.close_in_introduction ? "yes" : "no"}, subheadings ${k.close_headings_with_keyword ?? 0}, body sentences ${k.close_occurrences}.${sub}`,
      );
    }
  }
  lines.push(
    `External links in the body: ${m.external_links.total}${m.external_links.by_host.length > 0 ? ` (${m.external_links.by_host.map((h) => `${h.host} ${h.count}`).join(", ")})` : ""}`,
    `Internal links: ${m.internal_links.total}`,
    m.sources_list.heading === null
      ? "Sources list at the end: none"
      : `Sources list at the end ("${m.sources_list.heading}"): ${m.sources_list.total} links${m.sources_list.words ? `, ${m.sources_list.words} words, not counted in the length` : ""}`,
  );
  if (m.requested_links.length > 0) {
    lines.push(
      `Links the brief's notes asked for: ${m.requested_links.map((r) => `${r.url} ${r.present ? "present" : "missing"}`).join("; ")}`,
    );
  }
  if (m.planned_headings_missing.length > 0) {
    lines.push(`Planned sections not found by heading: ${m.planned_headings_missing.join("; ")}`);
  }
  lines.push(
    `Images: ${m.images.total}; without alt text: ${m.images.missing_alt.length}`,
    m.unverified_links.length > 0
      ? `Links not shown to work: ${m.unverified_links.map((l) => `${l.url} (${l.reason})`).join("; ")}`
      : "Links not shown to work: none",
  );
  return lines.join("\n");
}

/** Measurements of an article's current text, read from the database. Null without text. */
export async function measureStoredArticle(
  ctx: Pick<AppContext, "db" | "config" | "llm" | "enqueue" | "adapters" | "log">,
  siteId: string,
  article: ArticleRow,
): Promise<Measurements | null> {
  const current = await getCurrentVersionRow(ctx.db, article);
  if (!current) return null;
  const profile = await getSiteProfile(ctx.db, siteId);
  const slots = (await getArticleImages(ctx, siteId, article.id)) ?? [];
  const posts = await listSyncedPosts(ctx.db, siteId);
  const known = [...posts.map((p) => p.url), ...(profile.cta?.url ? [profile.cta.url] : [])];
  return measureArticle({
    html: current.html,
    title: article.title,
    metaTitle: article.metaTitle ?? "",
    metaDescription: article.metaDescription ?? "",
    excerpt: article.excerpt ?? "",
    slug: article.slug ?? "",
    targetKeyword: article.targetKeyword,
    language: article.language,
    revision: article.revision,
    versionId: current.id,
    plan: readPlan(article.plan),
    requestedWords: requestedWordsOf(article),
    ownUrls: [profile.site_url, ...(await ownSiteUrls(ctx.db, siteId, profile))].filter(
      (u) => u !== "",
    ),
    // Every synced post and the call to action are known pages, for the editor and the person.
    knownPages: known,
    slotImageCount: slots.length,
    slotImagesMissingAlt: slots
      .filter((s) => s.image.altText.trim() === "")
      .map((s) => ({ image_id: s.image.id, slot: s.slot, src: null })),
    linkChecks: readReport(article.editorialReport)?.link_checks ?? {},
    sourcesHeading: sourcesHeadingOf(article),
  });
}
