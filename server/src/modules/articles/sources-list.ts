import * as cheerio from "cheerio";
import { countWords, htmlToText, joinSections, splitSections } from "../../lib/html.js";

/**
 * The optional sources list at the end of an article. The writer returns it as data (a heading
 * and items); the app renders it as the article's last section and remembers its heading in the
 * article's attributes (`sources_heading`). Measurements use the stored heading to tell the list's
 * links from links in the body. Whether an article has a list, and which links belong in the
 * body, is decided by the playbook and the editorial guidelines, not here.
 */

export type SourcesListItem = { title: string; url: string };
export type SourcesList = { heading: string; items: SourcesListItem[] };

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const norm = (s: string) => s.replaceAll(/\s+/g, " ").trim();

/** The list as HTML: an h2 with the heading and a bulleted list of links. "" for no items. */
export function renderSourcesList(list: SourcesList | null): string {
  if (!list || norm(list.heading) === "") return "";
  const items = list.items.filter((i) => /^https?:\/\//i.test(i.url.trim()));
  if (items.length === 0) return "";
  const lis = items
    .map(
      (i) =>
        `<li><a href="${escapeHtml(i.url.trim())}">${escapeHtml(norm(i.title) || i.url.trim())}</a></li>`,
    )
    .join("");
  return `<h2>${escapeHtml(norm(list.heading))}</h2><ul>${lis}</ul>`;
}

/**
 * The key of the sources list section: the last section of the article, when its heading is
 * the stored one. Null when the article has no list or a person renamed or moved it.
 */
export function sourcesSectionKey(html: string, heading: string | null | undefined): string | null {
  if (!heading || norm(heading) === "") return null;
  const last = splitSections(html).at(-1);
  return last && last.level > 0 && norm(last.heading) === norm(heading) ? last.key : null;
}

/** The article without its sources list section, for showing the body to the writer. */
export function withoutSourcesList(html: string, heading: string | null | undefined): string {
  const key = sourcesSectionKey(html, heading);
  if (!key) return html;
  return joinSections(splitSections(html).filter((s) => s.key !== key));
}

/** The stored heading of an article's sources list (article attribute `sources_heading`), or null. */
export function sourcesHeadingOf(article: {
  attributes?: Record<string, unknown> | null;
}): string | null {
  const h = article.attributes?.sources_heading;
  return typeof h === "string" && h.trim() !== "" ? h : null;
}

/**
 * The article's length: the words of the text without the sources list at the end. Headings and
 * table text count. This is the one count compared with the requested length and shown as the
 * article's word count.
 */
export function articleWordCount(
  html: string,
  language: string,
  heading: string | null | undefined,
): number {
  return countWords(htmlToText(withoutSourcesList(html, heading)), language);
}

/** The words of the sources list section alone (heading and items); 0 when there is none. */
export function sourcesListWordCount(
  html: string,
  language: string,
  heading: string | null | undefined,
): number {
  const key = sourcesSectionKey(html, heading);
  if (!key) return 0;
  const list = splitSections(html).find((s) => s.key === key);
  return list ? countWords(htmlToText(list.html), language) : 0;
}

/**
 * The article without links to these URLs: a link in the body becomes plain text, an item of the
 * sources list goes, and so does the list when nothing is left in it.
 */
export function withoutLinks(
  html: string,
  urls: ReadonlySet<string>,
  heading: string | null | undefined,
): string {
  if (urls.size === 0) return html;
  const listKey = sourcesSectionKey(html, heading);
  return joinSections(
    splitSections(html).map((s) => {
      const $ = cheerio.load(s.html, null, false);
      const dead = $("a").filter((_, el) => urls.has($(el).attr("href") ?? ""));
      if (dead.length === 0) return s;
      if (s.key !== listKey) {
        dead.each((_, el) => {
          $(el).replaceWith($(el).contents());
        });
        return { html: $.html() };
      }
      dead.closest("li").remove();
      return { html: $("li").length > 0 ? $.html() : "" };
    }),
  );
}
