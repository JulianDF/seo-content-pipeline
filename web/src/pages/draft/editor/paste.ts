/**
 * Cleans pasted HTML before ProseMirror parses it.
 *
 * Under the app's CSP (style-src 'self') the browser does not apply inline style attributes, so
 * `element.style` stays empty and style-based parse rules never match. This reads the raw
 * attribute text instead and turns bold and italic styling into <strong> and <em>. Style
 * attributes are renamed in the raw string first: parsing them, even in an inert document,
 * reports a CSP violation.
 */
const STYLE_ATTR = /(<[^>]*?\s)style\s*=/gi;
const KEPT = "data-paste-style";
const BOLD = /font-weight\s*:\s*(bold(er)?|[5-9]\d{2})\b/i;
const NOT_BOLD = /font-weight\s*:\s*(normal|[1-4]\d{2})\b/i;
const UNSAFE_URL = /^(javascript|vbscript|data):/i;
// Browsers ignore tabs, line breaks and spaces inside a scheme ("java\tscript:").
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const CONTROL_OR_SPACE = /[\u0000-\u0020]/g;
const ITALIC = /font-style\s*:\s*(italic|oblique)\b/i;

function wrap(el: Element, tag: "strong" | "em"): void {
  const doc = el.ownerDocument;
  const w = doc.createElement(tag);
  while (el.firstChild) w.appendChild(el.firstChild);
  el.appendChild(w);
}

function unwrap(el: Element): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

export function cleanPastedHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html.replace(STYLE_ATTR, `$1${KEPT}=`), "text/html");
  for (const el of doc.querySelectorAll("script, style, meta, link, title, template, noscript")) {
    el.remove();
  }
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.parentNode?.removeChild(c);
  // Office namespaced tags (o:p, w:sdt and so on) carry no content worth keeping as markup.
  for (const el of [...doc.body.querySelectorAll("*")]) {
    if (el.tagName.includes(":")) unwrap(el);
  }
  // Links that run code or load inline documents lose their address. The text stays.
  for (const a of doc.body.querySelectorAll("[href], [src]")) {
    for (const attr of ["href", "src"]) {
      const v = a.getAttribute(attr);
      if (v !== null && UNSAFE_URL.test(v.replace(CONTROL_OR_SPACE, ""))) a.removeAttribute(attr);
    }
  }
  for (const el of doc.body.querySelectorAll("*")) {
    for (const name of el.getAttributeNames()) {
      if (name.toLowerCase().startsWith("on")) el.removeAttribute(name);
    }
  }
  for (const el of [...doc.body.querySelectorAll(`[${KEPT}]`)]) {
    const style = el.getAttribute(KEPT) ?? "";
    el.removeAttribute(KEPT);
    const tag = el.tagName.toLowerCase();
    // Google Docs wraps whole pastes in <b style="font-weight:normal">.
    if (tag === "b" && NOT_BOLD.test(style)) {
      unwrap(el);
      continue;
    }
    if (BOLD.test(style) && tag !== "strong" && tag !== "b" && !/^h\d$/.test(tag))
      wrap(el, "strong");
    if (ITALIC.test(style) && tag !== "em" && tag !== "i") wrap(el, "em");
  }
  return doc.body.innerHTML;
}
