import sanitizeHtml from "sanitize-html";
import { parseXml, walk } from "../../lib/html-parse.js";

/**
 * SVG sanitiser for brand logos. It is an allowlist: only the shapes, paths, groups, gradients,
 * clip paths, masks and titles listed here survive, with a fixed list of presentation attributes.
 * Everything else is dropped, including scripts, event handlers, foreignObject, <style>,
 * animation, <image>, <text>, filters, external references and any data: or javascript: value.
 * DOCTYPE, ENTITY and CDATA are refused outright (no entity expansion).
 *
 * The output is never served as SVG. The caller rasterises it to PNG, so even a sanitiser gap
 * cannot reach a browser.
 */

export class SvgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SvgError";
  }
}

const TAGS = [
  "svg",
  "g",
  "defs",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "use",
];
const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);

/** Tags whose content is dropped as well, not just the tag. */
const DROP_WITH_CONTENT = [
  "script",
  "style",
  "foreignObject",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "image",
  "text",
  "tspan",
  "textPath",
  "switch",
  "animate",
  "animateMotion",
  "animateTransform",
  "set",
  "filter",
  "pattern",
  "marker",
  "symbol",
  "a",
  "metadata",
  "view",
  "cursor",
  "font",
];

const PRESENTATION = [
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "clip-rule",
  "stop-color",
  "stop-opacity",
  "color",
  "display",
  "visibility",
];
const REFERENCING = ["clip-path", "mask", "href", "xlink:href"];
const GEOMETRY = [
  "x",
  "y",
  "width",
  "height",
  "rx",
  "ry",
  "cx",
  "cy",
  "r",
  "x1",
  "y1",
  "x2",
  "y2",
  "fx",
  "fy",
  "points",
  "d",
  "offset",
  "transform",
  "gradientTransform",
  "gradientUnits",
  "spreadMethod",
  "clipPathUnits",
  "maskUnits",
  "maskContentUnits",
  "viewBox",
  "preserveAspectRatio",
  "id",
  "style",
];
const ALLOWED_ATTRS = new Set([...PRESENTATION, ...REFERENCING, ...GEOMETRY]);
const STYLE_PROPS = new Set([...PRESENTATION, "clip-path", "mask"]);

const MAX_ELEMENTS = 3000;
const MAX_USE = 20;
const MAX_DIMENSION = 100_000;
const ID = /^[A-Za-z_][\w.:-]{0,63}$/;
// Every pattern here must run in linear time: no two repeats that can match the same characters.
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]*$/;
const NUMBER_LIST = /^[0-9eE+\-.,\s]*$/;
const ONE_TRANSFORM =
  /\s*(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([0-9eE+\-.,\s]*\)\s*,?/y;
const KEYWORDS = /^[A-Za-z-]+$/;
const COLOR_FN = /^(?:rgb|rgba|hsl|hsla)\([0-9eE+\-.,%\s/]*\)$/;
const LENGTH_OR_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:px|%)?$/;
const DASH = /^[0-9eE+\-.,%\spx]*$/;

/** Reads one transform function after another, without going back. */
function isTransformList(value: string): boolean {
  let end = 0;
  while (end < value.length) {
    ONE_TRANSFORM.lastIndex = end;
    if (!ONE_TRANSFORM.test(value)) return false;
    end = ONE_TRANSFORM.lastIndex;
  }
  return true;
}

/** Whether only an XML declaration, comments and space come before the root `<svg>` tag. */
function startsWithSvg(text: string): boolean {
  let rest = text.trimStart();
  if (/^<\?xml/i.test(rest)) {
    const end = rest.indexOf(">");
    if (end < 0 || rest[end - 1] !== "?") return false;
    rest = rest.slice(end + 1).trimStart();
  }
  let at = 0;
  while (rest.startsWith("<!--", at)) {
    const end = rest.indexOf("-->", at + 4);
    if (end < 0) return false;
    at = end + 3;
    while (/\s/.test(rest.charAt(at))) at += 1;
  }
  return /^<svg[\s>]/i.test(rest.slice(at, at + 5));
}

/**
 * Refuses a `<use>` that points at something with a `<use>` in it (or at itself): each level can
 * multiply what has to be drawn.
 */
function refuseNestedUse(svg: string): void {
  const doc = parseXml(svg);
  if (!doc) throw new SvgError("The SVG is nested too deeply.");
  const withUse = new Set<string>();
  const targets = new Set<string>();
  const openIds: string[] = [];
  walk(
    doc,
    (n) => {
      if (!("attribs" in n)) return undefined;
      openIds.push(n.attribs.id ?? "");
      if (n.name === "use") {
        for (const id of openIds) withUse.add(id);
        targets.add((n.attribs["xlink:href"] ?? "").slice(1));
      }
      return undefined;
    },
    (n) => {
      if ("attribs" in n) openIds.pop();
    },
  );
  withUse.delete("");
  for (const id of targets) {
    if (withUse.has(id)) throw new SvgError("Nested <use> elements are not allowed.");
  }
}

/** `url(#id)` is the only functional reference allowed. */
function onlyInternalUrls(value: string): boolean {
  const rest = value.replace(/url\(\s*#[A-Za-z_][\w.:-]*\s*\)/g, "");
  return !/url\s*\(/i.test(rest);
}

function plainValue(value: string): boolean {
  const compact = value.toLowerCase().replace(/[\s\p{Cc}]+/gu, "");
  if (value.length > 4000) return false;
  if (/[<>\\&]/.test(value) || value.includes("/*")) return false;
  for (const bad of [
    "javascript:",
    "data:",
    "http:",
    "https:",
    "file:",
    "ftp:",
    "@import",
    "expression(",
    "script",
  ]) {
    if (compact.includes(bad)) return false;
  }
  return onlyInternalUrls(value);
}

function paintValue(value: string): boolean {
  const v = value.trim();
  if (!plainValue(v)) return false;
  const withoutRefs = v.replace(/url\(\s*#[A-Za-z_][\w.:-]*\s*\)/g, "").trim();
  if (withoutRefs === "") return true;
  return (
    /^#[0-9a-fA-F]{3,8}$/.test(withoutRefs) ||
    KEYWORDS.test(withoutRefs) ||
    COLOR_FN.test(withoutRefs) ||
    LENGTH_OR_NUMBER.test(withoutRefs)
  );
}

function cleanValue(name: string, raw: string): string | null {
  const value = raw.trim();
  if (!plainValue(value)) return null;
  switch (name) {
    case "id":
      return ID.test(value) ? value : null;
    case "d":
      return PATH_DATA.test(value) ? value : null;
    case "points":
    case "viewBox":
      return NUMBER_LIST.test(value) ? value : null;
    case "transform":
    case "gradientTransform":
      return isTransformList(value) ? value : null;
    case "href":
    case "xlink:href":
      return /^#[A-Za-z_][\w.:-]*$/.test(value) ? value : null;
    case "clip-path":
    case "mask":
      return /^(?:none|url\(\s*#[A-Za-z_][\w.:-]*\s*\))$/.test(value) ? value : null;
    case "stroke-dasharray":
      return DASH.test(value) ? value : null;
    case "x":
    case "y":
    case "width":
    case "height":
    case "rx":
    case "ry":
    case "cx":
    case "cy":
    case "r":
    case "x1":
    case "y1":
    case "x2":
    case "y2":
    case "fx":
    case "fy":
    case "offset":
    case "stroke-width":
    case "stroke-miterlimit":
    case "stroke-dashoffset":
    case "opacity":
    case "fill-opacity":
    case "stroke-opacity":
    case "stop-opacity":
      return LENGTH_OR_NUMBER.test(value) ? value : null;
    case "fill":
    case "stroke":
    case "stop-color":
    case "color":
      return paintValue(value) ? value : null;
    default:
      return KEYWORDS.test(value) || /^[A-Za-z0-9 -]+$/.test(value) ? value : null;
  }
}

function cleanStyle(raw: string): string | null {
  if (!plainValue(raw)) return null;
  const out: string[] = [];
  for (const decl of raw.split(";")) {
    const at = decl.indexOf(":");
    if (at < 1) continue;
    const prop = decl.slice(0, at).trim().toLowerCase();
    if (!STYLE_PROPS.has(prop)) continue;
    const value = cleanValue(prop, decl.slice(at + 1));
    if (value !== null) out.push(`${prop}:${value}`);
  }
  return out.length > 0 ? out.join(";") : null;
}

type Counters = {
  elements: number;
  roots: number;
  use: number;
  shapes: number;
  rootAttrs: Record<string, string>;
};

function numberOf(value: string | undefined): number | null {
  if (value === undefined) return null;
  const v = value.trim().replace(/px$/i, "");
  if (!NUMBER.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export type CleanSvg = { svg: string; width: number; height: number };

/**
 * Sanitises an SVG document. Returns a clean SVG with an explicit viewBox and its natural
 * aspect ratio, or throws SvgError for anything unparseable, oversized or empty.
 */
export function sanitizeSvg(input: Uint8Array): CleanSvg {
  if (input.includes(0)) throw new SvgError("The file is not a text SVG.");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    throw new SvgError("The SVG is not valid UTF-8 text.");
  }
  text = text.replace(/^\uFEFF/, "");
  if (/<!\s*(DOCTYPE|ENTITY|ELEMENT|ATTLIST)/i.test(text) || text.includes("<![CDATA[")) {
    throw new SvgError("The SVG uses a DOCTYPE, entity or CDATA section, which is not allowed.");
  }
  if (!startsWithSvg(text)) {
    throw new SvgError("The file does not start with an <svg> element.");
  }

  const c: Counters = { elements: 0, roots: 0, use: 0, shapes: 0, rootAttrs: {} };
  const clean = sanitizeHtml(text, {
    allowedTags: TAGS,
    allowedAttributes: { "*": [...ALLOWED_ATTRS, "xmlns", "xmlns:xlink"] },
    disallowedTagsMode: "discard",
    nonTextTags: DROP_WITH_CONTENT,
    allowVulnerableTags: false,
    parser: { xmlMode: true, lowerCaseTags: false, lowerCaseAttributeNames: false },
    transformTags: {
      "*": (tagName, attribs) => {
        c.elements += 1;
        if (c.elements > MAX_ELEMENTS) throw new SvgError("The SVG has too many elements.");
        const out: Record<string, string> = {};
        for (const [name, raw] of Object.entries(attribs)) {
          if (!ALLOWED_ATTRS.has(name)) continue;
          const value = name === "style" ? cleanStyle(raw) : cleanValue(name, raw);
          if (value !== null) out[name === "href" ? "xlink:href" : name] = value;
        }
        if (tagName === "svg") {
          c.roots += 1;
          if (c.roots > 1) throw new SvgError("Nested <svg> elements are not allowed.");
          c.rootAttrs = {
            ...(attribs.viewBox !== undefined ? { viewBox: attribs.viewBox } : {}),
            ...(attribs.width !== undefined ? { width: attribs.width } : {}),
            ...(attribs.height !== undefined ? { height: attribs.height } : {}),
          };
          return { tagName, attribs: {} };
        }
        if (tagName === "use") {
          c.use += 1;
          if (c.use > MAX_USE) throw new SvgError("The SVG has too many <use> elements.");
          if (!out["xlink:href"]) return { tagName: "g", attribs: {} };
        }
        if (SHAPES.has(tagName)) c.shapes += 1;
        return { tagName, attribs: out };
      },
    },
  });

  if (c.use > 0) refuseNestedUse(clean);
  if (c.roots !== 1) throw new SvgError("The file does not contain an <svg> element.");
  if (c.shapes === 0) {
    throw new SvgError(
      "The SVG has no shapes or paths. Text, images and filters are not supported; convert text to outlines.",
    );
  }

  // Natural size: viewBox first, then width and height. Percentages and other units are ignored.
  let width: number | null = null;
  let height: number | null = null;
  const vb = c.rootAttrs.viewBox
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (vb && vb.length === 4 && vb.every(Number.isFinite) && (vb[2] ?? 0) > 0 && (vb[3] ?? 0) > 0) {
    width = vb[2] as number;
    height = vb[3] as number;
  }
  const w = numberOf(c.rootAttrs.width);
  const h = numberOf(c.rootAttrs.height);
  const viewBox =
    width !== null && height !== null
      ? (vb as number[]).join(" ")
      : w !== null && h !== null && w > 0 && h > 0
        ? `0 0 ${w} ${h}`
        : null;
  if (width === null || height === null) {
    width = w;
    height = h;
  }
  if (viewBox === null || width === null || height === null) {
    throw new SvgError("The SVG needs a viewBox, or a width and height in pixels.");
  }
  for (const n of [width, height, w ?? 0, h ?? 0]) {
    if (n > MAX_DIMENSION) throw new SvgError("The SVG declares an unreasonably large size.");
  }
  const ratio = width / height;
  if (ratio > 50 || ratio < 1 / 50) throw new SvgError("The SVG has an extreme aspect ratio.");

  const svg = clean.replace(
    /^\s*<svg\b[^>]*>/,
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${viewBox}" width="WIDTHpx" height="HEIGHTpx">`,
  );
  if (!svg.startsWith("<svg ") || svg === clean) {
    throw new SvgError("The SVG could not be read.");
  }
  return { svg, width, height };
}

/** Sets the pixel size placeholders from `sanitizeSvg` for a render at the given long side. */
export function sizeSvg(clean: CleanSvg, longSide: number): string {
  const scale = longSide / Math.max(clean.width, clean.height);
  const w = Math.max(1, Math.round(clean.width * scale));
  const h = Math.max(1, Math.round(clean.height * scale));
  return clean.svg.replace("WIDTHpx", String(w)).replace("HEIGHTpx", String(h));
}
