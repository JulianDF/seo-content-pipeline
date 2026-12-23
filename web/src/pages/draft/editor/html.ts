import { type Fragment, type Mark, type Node, DOMParser as PMParser } from "@tiptap/pm/model";
import { schema } from "./schema.js";

/**
 * Converting between the stored article HTML and the editor document.
 *
 * Sections follow the server's `splitSections` (server/src/lib/html.ts): every top-level
 * heading starts a section, and the part before the first heading is "intro". The key is the
 * heading's slug plus an occurrence counter. Pending rewrite suggestions are only accepted when
 * a section's stored HTML is byte-for-byte unchanged, so `serializeDoc` writes the original HTML
 * of every section the editor did not change, and only re-serialises the sections that changed.
 */

export const INTRO_KEY = "intro";

/** Same as `slugifyHeading` on the server. */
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

export function headingText(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** Assigns keys to an ordered list of heading texts (null = intro), like the server. */
export function sectionKeys(headings: ReadonlyArray<string | null>): string[] {
  const counts = new Map<string, number>([[INTRO_KEY, 1]]);
  return headings.map((h) => {
    if (h === null) return INTRO_KEY;
    const slug = slugifyHeading(headingText(h));
    const n = (counts.get(slug) ?? 0) + 1;
    counts.set(slug, n);
    return n === 1 ? slug : `${slug}-${n}`;
  });
}

// ---- string level split of stored HTML ----

const VOID = new Set(["img", "br", "hr", "wbr", "input", "meta", "link", "source", "col"]);
const TAG =
  /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;

type RawSection = { key: string; heading: string | null; html: string };

/**
 * Splits sanitised article HTML into sections without re-serialising it, so each section's
 * string is exactly what the server's splitSections produces.
 */
export function splitHtmlSections(html: string): RawSection[] {
  // Start offsets of top-level headings, with their text.
  const starts: { at: number; end: number }[] = [];
  let depth = 0;
  let open: { at: number; tag: string } | null = null;
  TAG.lastIndex = 0;
  for (let m = TAG.exec(html); m; m = TAG.exec(html)) {
    const closing = m[1] === "/";
    const tag = (m[2] ?? "").toLowerCase();
    if (VOID.has(tag) || m[4] === "/") continue;
    if (closing) {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && open && open.tag === tag) {
        starts.push({ at: open.at, end: m.index + m[0].length });
        open = null;
      }
    } else {
      if (depth === 0 && /^h[1-6]$/.test(tag)) open = { at: m.index, tag };
      depth += 1;
    }
  }
  const headingTexts = starts.map((s) => textOf(html.slice(s.at, s.end)));
  const out: RawSection[] = [];
  const firstAt = starts[0]?.at ?? html.length;
  const intro = html.slice(0, firstAt);
  const hasIntro = intro.trim() !== "" && textOrMedia(intro);
  const keys = sectionKeys([...(hasIntro ? [null] : []), ...headingTexts]);
  let k = 0;
  if (hasIntro) out.push({ key: keys[k++] ?? INTRO_KEY, heading: null, html: intro });
  starts.forEach((s, i) => {
    const from = i === 0 && !hasIntro ? 0 : s.at;
    const to = starts[i + 1]?.at ?? html.length;
    out.push({ key: keys[k++] ?? "", heading: headingTexts[i] ?? "", html: html.slice(from, to) });
  });
  return out;
}

function textOrMedia(fragment: string): boolean {
  // Mirrors the server: the intro exists when the HTML before the first heading is not blank.
  return fragment.replaceAll(/\s+/g, "") !== "";
}

function textOf(fragment: string): string {
  const doc = new DOMParser().parseFromString(fragment, "text/html");
  return headingText(doc.body.textContent ?? "");
}

// ---- parse ----

const parser = PMParser.fromSchema(schema);

export function parseHtml(html: string): Node {
  const dom = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  return parser.parse(dom.body);
}

// ---- sections of an editor document ----

export type DocSection = {
  key: string;
  heading: string;
  level: number;
  /** Document position of the section's first top-level node. */
  from: number;
  to: number;
  /** Indexes of the top-level children, inclusive start, exclusive end. */
  startIndex: number;
  endIndex: number;
};

export function docSections(doc: Node): DocSection[] {
  const bounds: { index: number; pos: number; node: Node | null }[] = [];
  let pos = 0;
  doc.forEach((child, offset, index) => {
    if (child.type.name === "heading") bounds.push({ index, pos: offset, node: child });
    pos = offset + child.nodeSize;
  });
  const out: DocSection[] = [];
  const firstIndex = bounds[0]?.index ?? doc.childCount;
  // Like the server: anything before the first heading is the intro.
  const hasIntro = firstIndex > 0;
  const keys = sectionKeys([
    ...(hasIntro ? [null] : []),
    ...bounds.map((b) => b.node?.textContent ?? ""),
  ]);
  let k = 0;
  if (hasIntro) {
    out.push({
      key: keys[k++] ?? INTRO_KEY,
      heading: "",
      level: 0,
      from: 0,
      to: bounds[0]?.pos ?? pos,
      startIndex: 0,
      endIndex: firstIndex,
    });
  }
  bounds.forEach((b, i) => {
    const next = bounds[i + 1];
    const startIndex = i === 0 && !hasIntro ? 0 : b.index;
    out.push({
      key: keys[k++] ?? "",
      heading: headingText(b.node?.textContent ?? ""),
      level: Number(b.node?.attrs.level ?? 2),
      from: startIndex === 0 ? 0 : b.pos,
      to: next ? next.pos : pos,
      startIndex,
      endIndex: next ? next.index : doc.childCount,
    });
  });
  return out;
}

export function sectionAt(doc: Node, pos: number): DocSection | null {
  const sections = docSections(doc);
  for (const s of sections) if (pos >= s.from && pos <= s.to) return s;
  return sections[sections.length - 1] ?? null;
}

function sectionFragment(doc: Node, s: DocSection): Fragment {
  return doc.content.cut(childPos(doc, s.startIndex), childPos(doc, s.endIndex));
}

function childPos(doc: Node, index: number): number {
  let pos = 0;
  for (let i = 0; i < index && i < doc.childCount; i++) pos += doc.child(i).nodeSize;
  return pos;
}

// ---- serialise ----

const esc = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("\u00a0", "&nbsp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const escAttr = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("\u00a0", "&nbsp;").replaceAll('"', "&quot;");

function img(attrs: Record<string, unknown>): string {
  let out = `<img src="${escAttr(String(attrs.src))}" alt="${escAttr(String(attrs.alt ?? ""))}"`;
  if (typeof attrs.width === "number") out += ` width="${attrs.width}"`;
  if (typeof attrs.height === "number") out += ` height="${attrs.height}"`;
  return `${out}>`;
}

const MARK_ORDER = ["link", "strong", "em", "code"];

function openMark(m: Mark): string {
  if (m.type.name === "link") {
    return `<a href="${escAttr(String(m.attrs.href))}" rel="noopener">`;
  }
  return `<${m.type.name}>`;
}
function closeMark(m: Mark): string {
  return m.type.name === "link" ? "</a>" : `</${m.type.name}>`;
}

function inline(node: Node): string {
  let out = "";
  let active: readonly Mark[] = [];
  const sorted = (marks: readonly Mark[]) =>
    [...marks].sort((a, b) => MARK_ORDER.indexOf(a.type.name) - MARK_ORDER.indexOf(b.type.name));
  node.forEach((child) => {
    const marks = sorted(child.marks);
    // Close marks that end here (and everything opened after them).
    let keep = 0;
    while (keep < active.length && keep < marks.length && active[keep]?.eq(marks[keep] as Mark))
      keep++;
    for (let i = active.length - 1; i >= keep; i--) out += closeMark(active[i] as Mark);
    for (let i = keep; i < marks.length; i++) out += openMark(marks[i] as Mark);
    active = marks;
    if (child.isText) out += esc(child.text ?? "");
    else if (child.type.name === "hard_break") out += "<br>";
    else if (child.type.name === "image") out += img(child.attrs);
  });
  for (let i = active.length - 1; i >= 0; i--) out += closeMark(active[i] as Mark);
  return out;
}

function block(node: Node): string {
  const children = () => {
    let s = "";
    node.forEach((c) => {
      s += block(c);
    });
    return s;
  };
  switch (node.type.name) {
    case "paragraph":
      return `<p>${inline(node)}</p>`;
    case "heading":
      return `<h${node.attrs.level}>${inline(node)}</h${node.attrs.level}>`;
    case "blockquote":
      return `<blockquote>${children()}</blockquote>`;
    case "bullet_list":
      return `<ul>${children()}</ul>`;
    case "ordered_list":
      return `<ol>${children()}</ol>`;
    case "list_item": {
      // A list item with one paragraph is stored as <li>text</li>, as the writer stores it.
      const first = node.firstChild;
      if (node.childCount === 1 && first?.type.name === "paragraph")
        return `<li>${inline(first)}</li>`;
      return `<li>${children()}</li>`;
    }
    case "code_block":
      return `<pre><code>${esc(node.textContent)}</code></pre>`;
    case "horizontal_rule":
      return "<hr>";
    case "figure":
      return `<figure>${children()}</figure>`;
    case "figure_image":
      return img(node.attrs);
    case "figcaption":
      return `<figcaption>${inline(node)}</figcaption>`;
    case "table":
      return `<table><tbody>${children()}</tbody></table>`;
    case "table_row":
      return `<tr>${children()}</tr>`;
    case "table_cell":
    case "table_header": {
      const tag = node.type.name === "table_header" ? "th" : "td";
      let attrs = "";
      if (node.attrs.colspan !== 1) attrs += ` colspan="${node.attrs.colspan}"`;
      if (node.attrs.rowspan !== 1) attrs += ` rowspan="${node.attrs.rowspan}"`;
      // A cell with one paragraph is stored without the <p>.
      const first = node.firstChild;
      const body =
        node.childCount === 1 && first?.type.name === "paragraph" ? inline(first) : children();
      return `<${tag}${attrs}>${body}</${tag}>`;
    }
    default:
      return "";
  }
}

export type Baseline = {
  /** Section key to its stored HTML and the editor fragment it parsed to. */
  sections: Map<string, { html: string; fragment: Fragment }>;
  html: string;
};

/** Remembers the stored HTML of every section, to write unchanged sections back verbatim. */
export function makeBaseline(html: string, doc: Node): Baseline {
  const raw = splitHtmlSections(html);
  const parsed = docSections(doc);
  const map = new Map<string, { html: string; fragment: Fragment }>();
  for (const s of parsed) {
    const r = raw.find((x) => x.key === s.key);
    if (r) map.set(s.key, { html: r.html, fragment: sectionFragment(doc, s) });
  }
  return { sections: map, html };
}

/** The document as article HTML. Unchanged sections keep their stored HTML exactly. */
export function serializeDoc(doc: Node, baseline: Baseline | null): string {
  const sections = docSections(doc);
  if (sections.length === 0) return "";
  let out = "";
  for (const s of sections) {
    const frag = sectionFragment(doc, s);
    const base = baseline?.sections.get(s.key);
    if (base?.fragment.eq(frag)) {
      out += base.html;
      continue;
    }
    for (let i = s.startIndex; i < s.endIndex; i++) out += `${block(doc.child(i))}\n`;
  }
  return out;
}

/** Plain text of one section of stored HTML, for diffs. */
export function sectionHtml(html: string, key: string): string | null {
  return splitHtmlSections(html).find((s) => s.key === key)?.html ?? null;
}

/** Serialises one section of the editor document. */
export function docSectionHtml(doc: Node, key: string, baseline: Baseline | null): string | null {
  const s = docSections(doc).find((x) => x.key === key);
  if (!s) return null;
  const base = baseline?.sections.get(s.key);
  const frag = sectionFragment(doc, s);
  if (base?.fragment.eq(frag)) return base.html;
  let out = "";
  for (let i = s.startIndex; i < s.endIndex; i++) out += `${block(doc.child(i))}\n`;
  return out;
}

const segmenters = new Map<string, Intl.Segmenter>();
/** Word count with Intl.Segmenter (works for CJK, Thai, Hebrew, Arabic), like the server. */
export function countWords(text: string, locale: string): number {
  let seg = segmenters.get(locale);
  if (!seg) {
    seg = new Intl.Segmenter(locale, { granularity: "word" });
    segmenters.set(locale, seg);
  }
  let n = 0;
  for (const part of seg.segment(text)) if (part.isWordLike) n += 1;
  return n;
}

/**
 * The article's length for display: words of the document without its sources list, the last
 * section when its heading is the stored one (`attributes.sources_heading`). Same definition as
 * the server's article length.
 */
export function bodyWordCount(doc: Node, sourcesHeading: string | null, locale: string): number {
  const last = docSections(doc).at(-1);
  const norm = (x: string) => x.replaceAll(/\s+/g, " ").trim();
  if (sourcesHeading && last && last.level > 0 && norm(last.heading) === norm(sourcesHeading)) {
    return countWords(doc.textBetween(0, last.from, "\n\n", " "), locale);
  }
  return countWords(docText(doc), locale);
}

export function docText(doc: Node): string {
  return doc.textBetween(0, doc.content.size, "\n\n", " ");
}
