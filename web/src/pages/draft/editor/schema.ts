import { type MarkSpec, type NodeSpec, Schema } from "@tiptap/pm/model";
import { tableNodes } from "@tiptap/pm/tables";

/**
 * The editor schema mirrors the server's article allowlist (server/src/lib/html.ts) exactly:
 * h2 to h4, p, ul, ol, li, blockquote, strong, em, a (href, rel), img (src, alt, width, height),
 * figure, figcaption, table (thead, tbody, tr, th, td with colspan and rowspan), br, hr, code,
 * pre. Anything else in pasted or loaded HTML is dropped by the parse rules, so paste cleans
 * to the allowlist. No node or mark renders a style attribute (strict CSP).
 */

const MEDIA_PATH = /^\/media\/[A-Za-z0-9._-]+$/;

function compactUrl(value: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: browsers ignore these in a scheme
  return value.replaceAll(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, "");
}

export function isSafeLinkHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(compactUrl(href));
}

export function isSafeImageSrc(src: string): boolean {
  const c = compactUrl(src);
  return /^https?:\/\//i.test(c) || MEDIA_PATH.test(c);
}

function dimension(value: string | null): number | null {
  return value !== null && /^\d{1,5}$/.test(value) ? Number(value) : null;
}

function imageAttrs(dom: HTMLElement): false | Record<string, unknown> {
  const src = dom.getAttribute("src") ?? "";
  if (!isSafeImageSrc(src)) return false;
  return {
    src,
    alt: dom.getAttribute("alt") ?? "",
    width: dimension(dom.getAttribute("width")),
    height: dimension(dom.getAttribute("height")),
  };
}

function imageDom(attrs: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = { src: String(attrs.src), alt: String(attrs.alt ?? "") };
  if (typeof attrs.width === "number") out.width = String(attrs.width);
  if (typeof attrs.height === "number") out.height = String(attrs.height);
  return out;
}

const imageAttrSpec = {
  src: {},
  alt: { default: "" },
  width: { default: null },
  height: { default: null },
};

const nodes: Record<string, NodeSpec> = {
  doc: { content: "block+" },
  paragraph: {
    group: "block",
    content: "inline*",
    parseDOM: [{ tag: "p" }],
    toDOM: () => ["p", 0],
  },
  heading: {
    group: "block",
    content: "inline*",
    attrs: { level: { default: 2 } },
    defining: true,
    parseDOM: [
      { tag: "h1", attrs: { level: 2 } },
      { tag: "h2", attrs: { level: 2 } },
      { tag: "h3", attrs: { level: 3 } },
      { tag: "h4", attrs: { level: 4 } },
      { tag: "h5", attrs: { level: 4 } },
      { tag: "h6", attrs: { level: 4 } },
    ],
    toDOM: (node) => [`h${node.attrs.level}`, 0],
  },
  blockquote: {
    group: "block",
    content: "block+",
    defining: true,
    parseDOM: [{ tag: "blockquote" }],
    toDOM: () => ["blockquote", 0],
  },
  bullet_list: {
    group: "block",
    content: "list_item+",
    parseDOM: [{ tag: "ul" }],
    toDOM: () => ["ul", 0],
  },
  ordered_list: {
    group: "block",
    content: "list_item+",
    parseDOM: [{ tag: "ol" }],
    toDOM: () => ["ol", 0],
  },
  list_item: {
    content: "paragraph block*",
    defining: true,
    parseDOM: [{ tag: "li" }],
    toDOM: () => ["li", 0],
  },
  code_block: {
    group: "block",
    content: "text*",
    marks: "",
    code: true,
    defining: true,
    parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
    toDOM: () => ["pre", ["code", 0]],
  },
  horizontal_rule: {
    group: "block",
    parseDOM: [{ tag: "hr" }],
    toDOM: () => ["hr"],
  },
  figure: {
    group: "block",
    content: "figure_image figcaption?",
    parseDOM: [{ tag: "figure" }],
    toDOM: () => ["figure", 0],
  },
  figure_image: {
    // A default src keeps the node generatable, which ProseMirror requires in a required position.
    attrs: { ...imageAttrSpec, src: { default: "" } },
    draggable: true,
    parseDOM: [{ tag: "img[src]", context: "figure/", getAttrs: imageAttrs }],
    toDOM: (node) => ["img", imageDom(node.attrs)],
  },
  figcaption: {
    content: "inline*",
    parseDOM: [{ tag: "figcaption" }],
    toDOM: () => ["figcaption", 0],
  },
  ...tableNodes({ tableGroup: "block", cellContent: "block+", cellAttributes: {} }),
  text: { group: "inline" },
  image: {
    group: "inline",
    inline: true,
    attrs: imageAttrSpec,
    draggable: true,
    parseDOM: [{ tag: "img[src]", getAttrs: imageAttrs }],
    toDOM: (node) => ["img", imageDom(node.attrs)],
  },
  hard_break: {
    group: "inline",
    inline: true,
    selectable: false,
    parseDOM: [{ tag: "br" }],
    toDOM: () => ["br"],
  },
};

// tableNodes() renders colwidth as data-colwidth and nothing else; drop colwidth on output.
for (const name of ["table_cell", "table_header"]) {
  const spec = nodes[name];
  if (spec) {
    spec.toDOM = (node) => {
      const attrs: Record<string, string> = {};
      if (node.attrs.colspan !== 1) attrs.colspan = String(node.attrs.colspan);
      if (node.attrs.rowspan !== 1) attrs.rowspan = String(node.attrs.rowspan);
      return [name === "table_header" ? "th" : "td", attrs, 0];
    };
  }
}
if (nodes.table) nodes.table.toDOM = () => ["table", ["tbody", 0]];

const marks: Record<string, MarkSpec> = {
  link: {
    attrs: { href: {} },
    inclusive: false,
    parseDOM: [
      {
        tag: "a[href]",
        getAttrs: (dom) => {
          const href = (dom as HTMLElement).getAttribute("href") ?? "";
          if (!isSafeLinkHref(href)) return false;
          return { href };
        },
      },
    ],
    toDOM: (mark) => ["a", { href: mark.attrs.href, rel: "noopener" }, 0],
  },
  em: {
    parseDOM: [
      { tag: "i" },
      { tag: "em" },
      { style: "font-style=italic" },
      { style: "font-style=normal", clearMark: (m) => m.type.name === "em" },
    ],
    toDOM: () => ["em", 0],
  },
  strong: {
    parseDOM: [
      { tag: "strong" },
      // Google Docs wraps whole pastes in <b style="font-weight: normal">.
      {
        tag: "b",
        getAttrs: (dom) => ((dom as HTMLElement).style.fontWeight !== "normal" ? null : false),
      },
      { style: "font-weight=400", clearMark: (m) => m.type.name === "strong" },
      {
        style: "font-weight",
        getAttrs: (value) => (/^(bold(er)?|[5-9]\d{2,})$/.test(String(value)) ? null : false),
      },
    ],
    toDOM: () => ["strong", 0],
  },
  code: {
    parseDOM: [{ tag: "code" }],
    toDOM: () => ["code", 0],
  },
};

export const schema = new Schema({ nodes, marks });
