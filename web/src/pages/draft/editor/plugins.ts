import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { docSections } from "./html.js";

/**
 * Decorations only add classes and data attributes. Nothing here writes a style attribute,
 * so the editor works under `style-src 'self'`.
 */

export function placeholderPlugin(text: string, className: string): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const doc = state.doc;
        const first = doc.firstChild;
        if (doc.childCount !== 1 || !first || !first.isTextblock || first.content.size > 0)
          return null;
        return DecorationSet.create(doc, [
          Decoration.node(0, first.nodeSize, { class: className, "data-placeholder": text }),
        ]);
      },
    },
  });
}

export type Highlight = { sectionKey: string; quote?: string | undefined } | null;

export const highlightKey = new PluginKey<{ highlight: Highlight; set: DecorationSet }>(
  "draftHighlight",
);

function findQuote(doc: Node, from: number, to: number, quote: string) {
  const needle = quote.replaceAll(/\s+/g, " ").trim().toLowerCase();
  if (needle.length < 3) return null;
  let found: { from: number; to: number } | null = null;
  doc.nodesBetween(from, to, (node, pos) => {
    if (found || !node.isTextblock) return !found;
    const text = node.textContent.toLowerCase();
    const at = text.indexOf(needle);
    if (at >= 0) {
      // Map the text offset to a document position inside this textblock.
      let offset = 0;
      let start = -1;
      let end = -1;
      node.forEach((child, childOffset) => {
        const len = child.isText ? (child.text ?? "").length : child.isLeaf ? 0 : 0;
        if (start < 0 && at < offset + len) start = pos + 1 + childOffset + (at - offset);
        if (end < 0 && at + needle.length <= offset + len)
          end = pos + 1 + childOffset + (at + needle.length - offset);
        offset += len;
      });
      if (start >= 0 && end > start) found = { from: start, to: end };
      return false;
    }
    return true;
  });
  return found as { from: number; to: number } | null;
}

function build(doc: Node, h: Highlight, sectionClass: string, quoteClass: string) {
  if (!h) return DecorationSet.empty;
  const section = docSections(doc).find((s) => s.key === h.sectionKey);
  if (!section) return DecorationSet.empty;
  const decos: Decoration[] = [];
  let pos = section.from;
  for (let i = section.startIndex; i < section.endIndex; i++) {
    const child = doc.child(i);
    decos.push(Decoration.node(pos, pos + child.nodeSize, { class: sectionClass }));
    pos += child.nodeSize;
  }
  if (h.quote) {
    const q = findQuote(doc, section.from, section.to, h.quote);
    if (q) decos.push(Decoration.inline(q.from, q.to, { class: quoteClass }));
  }
  return DecorationSet.create(doc, decos);
}

/** Marks a section (and optionally a quoted phrase in it) set through a transaction meta. */
export function highlightPlugin(sectionClass: string, quoteClass: string): Plugin {
  return new Plugin({
    key: highlightKey,
    state: {
      init: (): { highlight: Highlight; set: DecorationSet } => ({
        highlight: null,
        set: DecorationSet.empty,
      }),
      apply(tr, prev, _old, state) {
        const meta = tr.getMeta(highlightKey) as { highlight: Highlight } | undefined;
        if (meta) {
          return {
            highlight: meta.highlight,
            set: build(state.doc, meta.highlight, sectionClass, quoteClass),
          };
        }
        if (!tr.docChanged) return prev;
        // Rebuild on edits so the highlight follows the section.
        return {
          highlight: prev.highlight,
          set: build(state.doc, prev.highlight, sectionClass, quoteClass),
        };
      },
    },
    props: {
      decorations: (state) => highlightKey.getState(state)?.set ?? null,
    },
  });
}

/** Locates a quote in the section, for scrolling. */
export function quotePosition(doc: Node, sectionKey: string, quote: string) {
  const section = docSections(doc).find((s) => s.key === sectionKey);
  if (!section) return null;
  return findQuote(doc, section.from, section.to, quote);
}
