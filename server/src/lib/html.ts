import * as cheerio from "cheerio";
import sanitizeHtml from "sanitize-html";
import {
  elementsNamed,
  type HtmlElement,
  isElement,
  parseFragment,
  parseSanitized,
  replaceNodes,
  textOf,
  toHtml,
  walk,
} from "./html-parse.js";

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
    // Deeper tags are dropped and their text stays. No article is nested like this, and the code
    // that reads the result would run out of stack.
    nestingLimit: 200,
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
  const root = parseSanitized(cleaned);
  replaceNodes(root, (n) => {
    if (!isElement(n)) return "keep";
    if (n.name === "a") {
      const { href } = n.attribs;
      return href === undefined || !isSafeLinkHref(href) ? "unwrap" : "keep";
    }
    if (n.name !== "img") return "keep";
    const { src } = n.attribs;
    if (src === undefined || !isSafeImageSrc(src)) return "remove";
    for (const name of ["width", "height"] as const) {
      const v = n.attribs[name];
      if (v !== undefined && !/^\d{1,5}$/.test(v)) delete n.attribs[name];
    }
    return "keep";
  });
  return toHtml(root);
}

/**
 * HTML with relative link and image addresses resolved against the page they were on. Run it
 * before `sanitizeArticleHtml`, which removes relative ones. Anchors on the same page (`#x`) are
 * left as they are, so the sanitizer drops them: heading ids are not kept. HTML over the limits
 * of `lib/html-parse.ts` gives "".
 */
export function resolveRelativeUrls(html: string, pageUrl: string): string {
  const root = parseFragment(html);
  if (!root) return "";
  for (const el of elementsNamed(root, ["a", "img"])) {
    const name = el.name === "a" ? "href" : "src";
    const value = (el.attribs[name] ?? "").trim();
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(compactUrl(value));
    if (value === "" || value.startsWith("#") || hasScheme) continue;
    if (URL.canParse(value, pageUrl)) el.attribs[name] = new URL(value, pageUrl).href;
  }
  return toHtml(root);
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

const BLOCK_TAGS = new Set(
  "p,h1,h2,h3,h4,h5,h6,li,tr,blockquote,pre,figure,figcaption,table,ul,ol,div,section,article,hr,caption".split(
    ",",
  ),
);
const TEXTLESS_TAGS = new Set(["script", "style", "noscript", "template", "head"]);

/**
 * Stored HTML as a model should read it: without the rel="noopener" the sanitizer adds to every
 * link. The output contract asks for href only, so a writer shown the attribute removes it and
 * says so in its notes. The sanitizer adds it again when the text is stored.
 */
export function withoutAppRel(html: string): string {
  return html.replaceAll(' rel="noopener"', "");
}

/**
 * Whether outside HTML is within the limits of `lib/html-parse.ts`. The functions here give an
 * empty result for HTML that is not.
 */
export function isReadableHtml(html: string): boolean {
  return parseFragment(html) !== null;
}

/**
 * Plain text of an HTML fragment. Block elements become paragraph breaks. HTML over the limits of
 * `lib/html-parse.ts` gives "".
 */
export function htmlToText(html: string): string {
  const root = parseFragment(html);
  if (!root) return "";
  const parts: string[] = [];
  walk(
    root,
    (n) => {
      if (n.type === "text") parts.push(n.data);
      else if (isElement(n)) {
        if (TEXTLESS_TAGS.has(n.name)) return false;
        if (n.name === "br") parts.push("\n");
      }
      return undefined;
    },
    (n) => {
      if (!isElement(n)) return;
      if (n.name === "td" || n.name === "th") parts.push(" ");
      else if (BLOCK_TAGS.has(n.name)) parts.push("\n\n");
    },
  );
  return parts
    .join("")
    .replaceAll(/[ \t\f\v\u00a0]+/g, " ")
    .replaceAll(/ ?\n ?/g, "\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}

const segmenters = new Map<string, Intl.Segmenter>();

/** One word segmenter per language: making one is slow. Throws on an invalid language tag. */
export function segmenterFor(locale: string | undefined): Intl.Segmenter {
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

/** An element's text on one line. */
const lineOf = (el: HtmlElement) => textOf(el).replaceAll(/\s+/g, " ").trim();

export type Heading = { level: number; text: string };

export function extractHeadings(html: string): Heading[] {
  return elementsNamed(parseSanitized(html), ["h1", "h2", "h3", "h4", "h5", "h6"]).map((el) => ({
    level: Number(el.name.slice(1)),
    text: lineOf(el),
  }));
}

export type ExtractedLink = { href: string; text: string; rel: string | null };

export function extractLinks(html: string): ExtractedLink[] {
  return elementsNamed(parseSanitized(html), ["a"]).flatMap((el) =>
    el.attribs.href === undefined
      ? []
      : [{ href: el.attribs.href, text: lineOf(el), rel: el.attribs.rel ?? null }],
  );
}

export type ExtractedImage = {
  src: string;
  alt: string;
  width: number | null;
  height: number | null;
};

export function extractImages(html: string): ExtractedImage[] {
  const num = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : null);
  return elementsNamed(parseSanitized(html), ["img"]).flatMap(({ attribs }) =>
    attribs.src === undefined
      ? []
      : [
          {
            src: attribs.src,
            alt: attribs.alt ?? "",
            width: num(attribs.width),
            height: num(attribs.height),
          },
        ],
  );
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
