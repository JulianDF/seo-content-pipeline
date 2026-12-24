import * as cheerio from "cheerio";
import sanitizeHtml from "sanitize-html";

/**
 * HTML helpers for article bodies. `sanitizeArticleHtml` is mandatory before any model or
 * user HTML is stored. The other helpers read or split HTML that has already been sanitised.
 */

const ALLOWED_TAGS = [
  "h2",
  "h3",
  "h4",
  "p",
  "ul",
  "ol",
  "li",
  "blockquote",
  "strong",
  "em",
  "a",
  "img",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "br",
  "hr",
  "code",
  "pre",
];

/** Tags whose inner text is dropped together with the tag. */
const NON_TEXT_TAGS = [
  "script",
  "style",
  "textarea",
  "option",
  "noscript",
  "iframe",
  "object",
  "embed",
  "template",
  "svg",
  "math",
  "title",
  "head",
];

const MEDIA_PATH = /^\/media\/[A-Za-z0-9._-]+$/;

/** Removes whitespace and control characters that browsers ignore inside a URL scheme. */
function compactUrl(value: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  return value.replaceAll(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, "");
}

export function isSafeLinkHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(compactUrl(href));
}

export function isSafeImageSrc(src: string): boolean {
  const c = compactUrl(src);
  return /^https?:\/\//i.test(c) || MEDIA_PATH.test(c);
}

/** Strict allowlist sanitiser for article bodies. Returns safe HTML. Never throws on odd input. */
export function sanitizeArticleHtml(html: string): string {
  const cleaned = sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      a: ["href", "rel"],
      img: ["src", "alt", "width", "height"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan", "scope"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["http", "https"] },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    nonTextTags: NON_TEXT_TAGS,
    transformTags: {
      h1: "h2",
      h5: "h4",
      h6: "h4",
      b: "strong",
      i: "em",
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, rel: "noopener" } }),
    },
  });

  // Second pass: relative URLs survive the first pass, and the rules differ per element.
  const $ = cheerio.load(cleaned, null, false);
  $("a").each((_, el) => {
    const href = $(el).attr("href");
    if (href === undefined || !isSafeLinkHref(href)) $(el).replaceWith($(el).contents());
  });
  $("img").each((_, el) => {
    const src = $(el).attr("src");
    if (src === undefined || !isSafeImageSrc(src)) $(el).remove();
    for (const name of ["width", "height"] as const) {
      const v = $(el).attr(name);
      if (v !== undefined && !/^\d{1,5}$/.test(v)) $(el).removeAttr(name);
    }
  });
  return $.html();
}

/**
 * HTML with relative link and image addresses resolved against the page they were on. Run it
 * before `sanitizeArticleHtml`, which removes relative ones. Anchors on the same page (`#x`) are
 * left as they are, so the sanitizer drops them: heading ids are not kept.
 */
export function resolveRelativeUrls(html: string, pageUrl: string): string {
  const $ = cheerio.load(html, null, false);
  for (const [selector, name] of [
    ["a[href]", "href"],
    ["img[src]", "src"],
  ] as const) {
    $(selector).each((_, el) => {
      const value = ($(el).attr(name) ?? "").trim();
      const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(compactUrl(value));
      if (value === "" || value.startsWith("#") || hasScheme) return;
      if (URL.canParse(value, pageUrl)) $(el).attr(name, new URL(value, pageUrl).href);
    });
  }
  return $.html();
}

/** The `src` of every image in the HTML. */
export function imageSources(html: string): Set<string> {
  return new Set(extractImages(html).map((i) => i.src));
}

/**
 * Model output without the images it made up: an img stays only when its `src` is in `known`.
 * A figure, link or paragraph that held nothing else goes with it.
 */
export function keepKnownImages(html: string, known: ReadonlySet<string>): string {
  const $ = cheerio.load(html, null, false);
  const invented = $("img").filter((_, el) => !known.has($(el).attr("src") ?? ""));
  if (invented.length === 0) return html;
  invented.each((_, el) => {
    const parents = $(el).parents("a,p,figure");
    $(el).remove();
    parents.each((_, parent) => {
      const rest = $(parent).clone();
      if (parent.tagName === "figure") rest.find("figcaption").remove();
      if (rest.text().trim() === "" && rest.find("img").length === 0) $(parent).remove();
    });
  });
  return $.html();
}

const BLOCK_SELECTOR =
  "p,h1,h2,h3,h4,h5,h6,li,tr,blockquote,pre,figure,figcaption,table,ul,ol,div,section,article,hr,caption";

/**
 * Stored HTML as a model should read it: without the rel="noopener" the sanitizer adds to every
 * link. The output contract asks for href only, so a writer shown the attribute removes it and
 * says so in its notes. The sanitizer adds it again when the text is stored.
 */
export function withoutAppRel(html: string): string {
  return html.replaceAll(' rel="noopener"', "");
}

/** Plain text of an HTML fragment. Block elements become paragraph breaks. */
export function htmlToText(html: string): string {
  const $ = cheerio.load(html, null, false);
  $("script,style,noscript,template,head").remove();
  $("br").replaceWith("\n");
  $("td,th").each((_, el) => {
    $(el).append(" ");
  });
  $(BLOCK_SELECTOR).each((_, el) => {
    $(el).append("\n\n");
  });
  return $.root()
    .text()
    .replaceAll(/[ \t\f\v\u00a0]+/g, " ")
    .replaceAll(/ ?\n ?/g, "\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}

const segmenters = new Map<string, Intl.Segmenter>();

function segmenterFor(locale: string | undefined): Intl.Segmenter {
  const key = locale ?? "";
  let seg = segmenters.get(key);
  if (!seg) {
    seg = new Intl.Segmenter(locale, { granularity: "word" });
    segmenters.set(key, seg);
  }
  return seg;
}

/**
 * Counts words in plain text with Intl.Segmenter, so it works for Chinese, Japanese, Thai,
 * Arabic, Hebrew and other scripts. Pass the BCP 47 language of the text when known.
 */
export function countWords(text: string, locale?: string): number {
  let n = 0;
  for (const part of segmenterFor(locale).segment(text)) if (part.isWordLike) n += 1;
  return n;
}

export type Heading = { level: number; text: string };

export function extractHeadings(html: string): Heading[] {
  const $ = cheerio.load(html, null, false);
  return $("h1,h2,h3,h4,h5,h6")
    .map((_, el) => ({
      level: Number(el.tagName.slice(1)),
      text: $(el).text().replaceAll(/\s+/g, " ").trim(),
    }))
    .get();
}

export type ExtractedLink = { href: string; text: string; rel: string | null };

export function extractLinks(html: string): ExtractedLink[] {
  const $ = cheerio.load(html, null, false);
  return $("a[href]")
    .map((_, el) => ({
      href: $(el).attr("href") ?? "",
      text: $(el).text().replaceAll(/\s+/g, " ").trim(),
      rel: $(el).attr("rel") ?? null,
    }))
    .get();
}

export type ExtractedImage = {
  src: string;
  alt: string;
  width: number | null;
  height: number | null;
};

export function extractImages(html: string): ExtractedImage[] {
  const $ = cheerio.load(html, null, false);
  const num = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : null);
  return $("img[src]")
    .map((_, el) => ({
      src: $(el).attr("src") ?? "",
      alt: $(el).attr("alt") ?? "",
      width: num($(el).attr("width")),
      height: num($(el).attr("height")),
    }))
    .get();
}

export type Section = {
  /** "intro" for the part before the first heading, else heading slug plus an occurrence counter. */
  key: string;
  heading: string;
  /** 0 for the intro, else the heading level (2 to 4 in sanitised articles). */
  level: number;
  html: string;
};

export const INTRO_KEY = "intro";

export function slugifyHeading(text: string): string {
  const slug = text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 60)
    .replaceAll(/-+$/g, "");
  return slug === "" ? "section" : slug;
}

const HEADING_TAG = /^h[1-6]$/;

/**
 * Splits an article into ordered sections. Each top-level heading starts a section. A key
 * depends only on its own heading text and on earlier headings with the same slug, so editing
 * another section does not change it. `sections.map(s => s.html).join("")` rebuilds the HTML.
 */
export function splitSections(html: string): Section[] {
  const $ = cheerio.load(html, null, false);
  const sections: Section[] = [];
  const counts = new Map<string, number>([[INTRO_KEY, 1]]);
  let current: { section: Section; parts: string[] } | null = null;
  let introParts: string[] = [];

  const flush = () => {
    if (current) {
      current.section.html = current.parts.join("");
      sections.push(current.section);
    }
  };

  for (const node of $.root().contents().toArray()) {
    const isHeading = node.type === "tag" && HEADING_TAG.test(node.tagName);
    if (isHeading) {
      if (!current && introParts.join("").trim() !== "") {
        sections.push({ key: INTRO_KEY, heading: "", level: 0, html: introParts.join("") });
        introParts = [];
      }
      // Whitespace-only text before the first heading stays attached to the first section.
      flush();
      const text = $(node).text().replaceAll(/\s+/g, " ").trim();
      const slug = slugifyHeading(text);
      const n = (counts.get(slug) ?? 0) + 1;
      counts.set(slug, n);
      current = {
        section: {
          key: n === 1 ? slug : `${slug}-${n}`,
          heading: text,
          level: Number(node.tagName.slice(1)),
          html: "",
        },
        parts: [...introParts, $.html(node)],
      };
      introParts = [];
    } else if (current) {
      current.parts.push($.html(node));
    } else {
      introParts.push($.html(node));
    }
  }
  if (!current && introParts.join("").trim() !== "") {
    sections.push({ key: INTRO_KEY, heading: "", level: 0, html: introParts.join("") });
  } else {
    flush();
  }
  return sections;
}

export function joinSections(sections: readonly Pick<Section, "html">[]): string {
  return sections.map((s) => s.html).join("");
}

export class SectionNotFoundError extends Error {
  constructor(key: string) {
    super(`No section with key "${key}".`);
    this.name = "SectionNotFoundError";
  }
}

/**
 * Replaces one section. `newSectionHtml` should include the heading. Replacing "intro" in an
 * article that has no intro adds one at the start. Any other missing key throws.
 */
export function replaceSection(html: string, key: string, newSectionHtml: string): string {
  const sections = splitSections(html);
  const i = sections.findIndex((s) => s.key === key);
  if (i === -1) {
    if (key === INTRO_KEY) return newSectionHtml + joinSections(sections);
    throw new SectionNotFoundError(key);
  }
  const target = sections[i] as Section;
  return joinSections(sections.map((s) => (s === target ? { html: newSectionHtml } : s)));
}
