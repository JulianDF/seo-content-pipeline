import { history } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { EditorState, Selection, TextSelection } from "@tiptap/pm/state";
import { tableEditing } from "@tiptap/pm/tables";
import { EditorView } from "@tiptap/pm/view";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { editorInputRules, editorKeymaps } from "./commands.js";
import s from "./editor.module.css";
import {
  type Baseline,
  docSections,
  makeBaseline,
  parseHtml,
  sectionAt,
  serializeDoc,
} from "./html.js";
import { cleanPastedHtml } from "./paste.js";
import {
  type Highlight,
  highlightKey,
  highlightPlugin,
  placeholderPlugin,
  quotePosition,
} from "./plugins.js";

/** Where the caret was, as a section and a text offset in it, so it survives a reload of the text. */
export type CaretContext = { sectionKey: string; offset: number };

export type ArticleEditorHandle = {
  view: () => EditorView | null;
  html: () => string;
  focus: () => void;
  caret: () => CaretContext | null;
  /** Marks a section and scrolls to it (or to the quote inside it). False when not found. */
  reveal: (sectionKey: string, quote?: string) => boolean;
  clearHighlight: () => void;
  /** Replaces the whole text as one undoable edit (restoring a local copy). */
  replaceContent: (html: string) => void;
};

export type ArticleEditorProps = {
  html: string;
  editable: boolean;
  label: string;
  placeholder: string;
  /** Restore the caret here after mounting. */
  initialCaret?: CaretContext | null;
  /** Called after every document change with the serialised HTML. */
  onChange: (html: string, doc: Node) => void;
  /** Called when the caret moves into another section. */
  onSectionChange?: (key: string | null) => void;
  /** Called on every transaction, for toolbar state. */
  onTransaction?: (view: EditorView) => void;
  onLinkShortcut?: () => void;
  describedBy?: string;
};

/**
 * The article body: a ProseMirror view with the article allowlist as its schema. It owns its
 * document after mount; to replace the text, remount it with a new `key`.
 */
export const ArticleEditor = forwardRef<ArticleEditorHandle, ArticleEditorProps>(
  function ArticleEditor(props, ref) {
    const mount = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const baseline = useRef<Baseline | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;
    const lastSection = useRef<string | null>(null);

    useLayoutEffect(() => {
      const el = mount.current;
      if (!el) return;
      const doc = parseHtml(propsRef.current.html);
      baseline.current = makeBaseline(propsRef.current.html, doc);
      const state = EditorState.create({
        doc,
        plugins: [
          editorInputRules(),
          ...editorKeymaps(() => propsRef.current.onLinkShortcut?.()),
          history(),
          tableEditing(),
          placeholderPlugin(propsRef.current.placeholder, s.placeholder ?? "placeholder"),
          highlightPlugin(s.highlightSection ?? "hl", s.highlightQuote ?? "hlq"),
        ],
      });
      const view = new EditorView(el, {
        state,
        editable: () => propsRef.current.editable,
        attributes: {
          class: s.prosemirror ?? "",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": propsRef.current.label,
          spellcheck: "true",
          ...(propsRef.current.describedBy
            ? { "aria-describedby": propsRef.current.describedBy }
            : {}),
        },
        transformPastedHTML: cleanPastedHtml,
        dispatchTransaction(tr) {
          const v = viewRef.current;
          if (!v) return;
          const next = v.state.apply(tr);
          v.updateState(next);
          if (tr.docChanged) {
            propsRef.current.onChange(serializeDoc(next.doc, baseline.current), next.doc);
          }
          if (tr.selectionSet || tr.docChanged) {
            const key = sectionAt(next.doc, next.selection.from)?.key ?? null;
            if (key !== lastSection.current) {
              lastSection.current = key;
              propsRef.current.onSectionChange?.(key);
            }
          }
          propsRef.current.onTransaction?.(v);
        },
      });
      viewRef.current = view;
      const caret = propsRef.current.initialCaret;
      if (caret) restoreCaret(view, caret);
      propsRef.current.onTransaction?.(view);
      return () => {
        view.destroy();
        viewRef.current = null;
      };
    }, []);

    // Editable changes need a state update so the view re-reads the prop.
    useEffect(() => {
      const v = viewRef.current;
      if (v) v.setProps({ editable: () => props.editable });
    }, [props.editable]);

    useImperativeHandle(
      ref,
      () => ({
        view: () => viewRef.current,
        html: () => {
          const v = viewRef.current;
          return v ? serializeDoc(v.state.doc, baseline.current) : "";
        },
        focus: () => viewRef.current?.focus(),
        caret: () => {
          const v = viewRef.current;
          if (!v) return null;
          const sec = sectionAt(v.state.doc, v.state.selection.from);
          if (!sec) return null;
          return {
            sectionKey: sec.key,
            offset: v.state.doc.textBetween(sec.from, v.state.selection.from, "\n").length,
          };
        },
        reveal: (sectionKey, quote) => {
          const v = viewRef.current;
          if (!v) return false;
          const section = docSections(v.state.doc).find((x) => x.key === sectionKey);
          if (!section) return false;
          const h: Highlight = { sectionKey, quote };
          v.dispatch(v.state.tr.setMeta(highlightKey, { highlight: h }));
          const q = quote ? quotePosition(v.state.doc, sectionKey, quote) : null;
          const target = q ? q.from : Math.min(section.from + 1, v.state.doc.content.size);
          const dom = v.domAtPos(target).node;
          const el = dom instanceof HTMLElement ? dom : dom.parentElement;
          el?.scrollIntoView({ block: "center", behavior: "smooth" });
          return true;
        },
        clearHighlight: () => {
          const v = viewRef.current;
          if (v) v.dispatch(v.state.tr.setMeta(highlightKey, { highlight: null }));
        },
        replaceContent: (html) => {
          const v = viewRef.current;
          if (!v) return;
          const doc = parseHtml(html);
          v.dispatch(v.state.tr.replaceWith(0, v.state.doc.content.size, doc.content));
        },
      }),
      [],
    );

    return <div ref={mount} className={s.mount} />;
  },
);

function restoreCaret(view: EditorView, caret: CaretContext) {
  const doc = view.state.doc;
  const section = docSections(doc).find((x) => x.key === caret.sectionKey);
  if (!section) return;
  // Walk text positions until the offset is reached.
  let remaining = caret.offset;
  let target = section.from;
  let done = false;
  doc.nodesBetween(section.from, section.to, (node, pos) => {
    if (done) return false;
    if (node.isText) {
      const len = (node.text ?? "").length;
      if (remaining <= len) {
        target = pos + remaining;
        done = true;
        return false;
      }
      remaining -= len;
      target = pos + len;
    } else if (node.isBlock && pos > section.from) {
      remaining -= 1; // block separator counted by textBetween
    }
    return true;
  });
  try {
    const $pos = doc.resolve(Math.min(target, doc.content.size));
    const sel = $pos.parent.inlineContent
      ? TextSelection.create(doc, $pos.pos)
      : Selection.near($pos);
    view.dispatch(view.state.tr.setSelection(sel));
    view.focus();
    const dom = view.domAtPos(sel.from).node;
    const el = dom instanceof HTMLElement ? dom : dom.parentElement;
    el?.scrollIntoView({ block: "center" });
  } catch {
    // The text changed too much to place the caret; leave it at the start.
  }
}
