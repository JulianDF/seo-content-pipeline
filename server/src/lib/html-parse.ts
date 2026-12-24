import { DomHandler, DomUtils, Parser as XmlParser } from "htmlparser2";
import { Parser, serialize, Tokenizer } from "parse5";
import { adapter, type Htmlparser2TreeAdapterMap } from "parse5-htmlparser2-tree-adapter";

/**
 * Parsing of HTML and XML that other people wrote. parse5, which cheerio uses, does work
 * proportional to the nesting depth for each tag and to the attribute count for each attribute, so
 * a small hostile page could hold the process for minutes. These functions build the same tree and
 * stop at `HTML_LIMITS`. Everything that reads a tree here runs in linear time without recursion.
 */

export type HtmlDocument = Htmlparser2TreeAdapterMap["document"];
export type HtmlElement = Htmlparser2TreeAdapterMap["element"];
export type HtmlNode = HtmlDocument["children"][number];

/** Far above any real page. A page over one of them counts as unreadable. */
export const HTML_LIMITS = {
  /** Elements open at once. */
  depth: 500,
  /** Elements and comments. */
  nodes: 200_000,
  /** Attributes of one tag. */
  attributes: 200,
  /** Tags times the elements open at each: what parse5 may have to look through. */
  work: 50_000_000,
} as const;

type Limits = Record<keyof typeof HTML_LIMITS, number>;
const NO_LIMITS: Limits = {
  depth: Infinity,
  nodes: Infinity,
  attributes: Infinity,
  work: Infinity,
};

class HtmlLimitError extends Error {}

/** Overrides two protected methods of parse5; the tests with hostile pages fail if they change. */
class LimitedTokenizer extends Tokenizer {
  maxAttributes = Infinity;
  onTag = () => {};

  protected override emitCurrentTagToken(): void {
    this.onTag();
    super.emitCurrentTagToken();
  }

  /** parse5 compares each new attribute with all earlier ones of its tag. */
  protected override _leaveAttrName(): void {
    const token = this.currentToken;
    if (token && "attrs" in token && token.attrs.length >= this.maxAttributes) {
      throw new HtmlLimitError("too many attributes");
    }
    super._leaveAttrName();
  }
}

/** Runs parse5 as cheerio does. Throws `HtmlLimitError` when the input is over a limit. */
function runParse5(html: string, fragment: boolean, limits: Limits): HtmlDocument {
  let nodes = 0;
  let depth = 0;
  let work = 0;
  const count = () => {
    nodes += 1;
    if (nodes > limits.nodes) throw new HtmlLimitError("too many elements");
  };
  const treeAdapter: typeof adapter = {
    ...adapter,
    createElement(...args) {
      count();
      return adapter.createElement(...args);
    },
    createCommentNode(data) {
      count();
      return adapter.createCommentNode(data);
    },
    onItemPush() {
      depth += 1;
      if (depth > limits.depth) throw new HtmlLimitError("nested too deeply");
    },
    onItemPop() {
      depth -= 1;
    },
    // The adapter searches these from the first child; the node is always near the last one.
    insertBefore(parent, node, reference) {
      const { prev } = reference;
      node.prev = prev;
      if (prev) prev.next = node;
      node.next = reference;
      reference.prev = node;
      parent.children.splice(parent.children.lastIndexOf(reference), 0, node);
      node.parent = parent;
    },
    insertTextBefore(parent, text, reference) {
      const { prev } = reference;
      if (prev && adapter.isTextNode(prev)) prev.data += text;
      else treeAdapter.insertBefore(parent, adapter.createTextNode(text), reference);
    },
    detachNode(node) {
      const { parent, prev, next } = node;
      if (!parent) return;
      if (prev) prev.next = next;
      if (next) next.prev = prev;
      parent.children.splice(parent.children.lastIndexOf(node as HtmlNode), 1);
      node.prev = null;
      node.next = null;
      node.parent = null;
    },
  };
  const options = { treeAdapter, scriptingEnabled: true };
  const parser = fragment
    ? Parser.getFragmentParser<Htmlparser2TreeAdapterMap>(null, options)
    : new Parser<Htmlparser2TreeAdapterMap>(options);
  const tokenizer = new LimitedTokenizer(parser.options, parser);
  tokenizer.maxAttributes = limits.attributes;
  tokenizer.onTag = () => {
    work += depth;
    if (work > limits.work) throw new HtmlLimitError("too many tags in deep nesting");
  };
  parser.tokenizer = tokenizer;
  tokenizer.write(html, true);
  if (!fragment) return parser.document;
  // Like parser.getFragment(), which moves the children one by one from the front (quadratic).
  const holder = parser.document.children[0] as HtmlElement;
  const root = adapter.createDocumentFragment();
  setChildren(root, holder.children);
  return root;
}

function orNull(parse: () => HtmlDocument): HtmlDocument | null {
  try {
    return parse();
  } catch (err) {
    if (err instanceof HtmlLimitError) return null;
    throw err;
  }
}

/** A whole page, without its comments. Null when it is over a limit: treat it as unreadable. */
export function parsePage(html: string): HtmlDocument | null {
  const doc = orNull(() => runParse5(html, false, HTML_LIMITS));
  if (doc) removeNodes(doc, (n) => adapter.isCommentNode(n));
  return doc;
}

/** A piece of HTML from outside. Null when it is over a limit: treat it as unreadable. */
export function parseFragment(html: string): HtmlDocument | null {
  return orNull(() => runParse5(html, true, HTML_LIMITS));
}

/** HTML that `sanitizeArticleHtml` or `toHtml` made: never nested deeply, so without limits. */
export function parseSanitized(html: string): HtmlDocument {
  return runParse5(html, true, NO_LIMITS);
}

class LimitedDomHandler extends DomHandler {
  private nodes = 0;

  protected override addNode(node: HtmlNode): void {
    this.nodes += 1;
    // The root is in tagStack too.
    if (this.nodes > HTML_LIMITS.nodes * 2 || this.tagStack.length > HTML_LIMITS.depth) {
      throw new HtmlLimitError("too many or too deeply nested elements");
    }
    super.addNode(node);
  }
}

/** An XML document (a feed). Null when it is over a limit: treat it as unreadable. */
export function parseXml(xml: string): HtmlDocument | null {
  return orNull(() => {
    const handler = new LimitedDomHandler(undefined, { xmlMode: true });
    new XmlParser(handler, { xmlMode: true }).end(xml);
    return handler.root;
  });
}

export function toHtml(root: HtmlDocument): string {
  return serialize<Htmlparser2TreeAdapterMap>(root, { treeAdapter: adapter });
}

export const isElement = (node: HtmlNode): node is HtmlElement => DomUtils.isTag(node);

function setChildren(parent: HtmlNode["parent"], children: HtmlNode[]): void {
  if (!parent) return;
  parent.children = children;
  for (const [i, node] of children.entries()) {
    node.parent = parent;
    node.prev = children[i - 1] ?? null;
    node.next = children[i + 1] ?? null;
  }
}

/**
 * Visits all nodes below `root` in document order. `enter` returns false to skip what is inside a
 * node; `leave` runs after the children of a node that was not skipped.
 */
export function walk(
  root: HtmlDocument | HtmlElement,
  enter: (node: HtmlNode) => boolean | undefined,
  leave?: (node: HtmlNode) => void,
): void {
  const open: { node: HtmlNode | null; children: HtmlNode[]; next: number }[] = [
    { node: null, children: root.children, next: 0 },
  ];
  for (let top = open.at(-1); top; top = open.at(-1)) {
    const node = top.children[top.next];
    if (!node) {
      open.pop();
      if (top.node) leave?.(top.node);
      continue;
    }
    top.next += 1;
    if (enter(node) === false) continue;
    if ("children" in node) open.push({ node, children: node.children, next: 0 });
    else leave?.(node);
  }
}

/** The elements below `root` with one of these names, in document order. */
export function elementsNamed(
  root: HtmlDocument | HtmlElement,
  names: readonly string[],
): HtmlElement[] {
  const wanted = new Set(names);
  const found: HtmlElement[] = [];
  walk(root, (n) => {
    if (isElement(n) && wanted.has(n.name)) found.push(n);
    return undefined;
  });
  return found;
}

/** The text below `root`, comments left out. */
export function textOf(root: HtmlDocument | HtmlElement): string {
  const parts: string[] = [];
  walk(root, (n) => {
    if (adapter.isTextNode(n)) parts.push(n.data);
    return undefined;
  });
  return parts.join("");
}

/** Removes nodes with all that is in them, in one pass. */
export function removeNodes(
  root: HtmlDocument | HtmlElement,
  remove: (node: HtmlNode) => boolean,
): void {
  replaceNodes(root, (n) => (remove(n) ? "remove" : "keep"));
}

/** Removes nodes, or replaces them with their children ("unwrap"), in one pass. */
export function replaceNodes(
  root: HtmlDocument | HtmlElement,
  decide: (node: HtmlNode) => "keep" | "remove" | "unwrap",
): void {
  const kept: HtmlNode[][] = [[]];
  const unwrapped = new Set<HtmlNode>();
  walk(
    root,
    (n) => {
      const d = decide(n);
      if (d === "remove") return false;
      if (d === "unwrap") unwrapped.add(n);
      else {
        kept.at(-1)?.push(n);
        if ("children" in n) kept.push([]);
      }
      return undefined;
    },
    (n) => {
      if ("children" in n && !unwrapped.has(n)) setChildren(n, kept.pop() ?? []);
    },
  );
  setChildren(root, kept[0] ?? []);
}
