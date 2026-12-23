import {
  baseKeymap,
  chainCommands,
  exitCode,
  lift,
  setBlockType,
  toggleMark,
  wrapIn,
} from "@tiptap/pm/commands";
import { redo, undo } from "@tiptap/pm/history";
import { inputRules, textblockTypeInputRule, wrappingInputRule } from "@tiptap/pm/inputrules";
import { keymap } from "@tiptap/pm/keymap";
import type { Mark, MarkType, NodeType } from "@tiptap/pm/model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "@tiptap/pm/schema-list";
import { type Command, type EditorState, NodeSelection, type Plugin } from "@tiptap/pm/state";
import {
  addColumnAfter,
  addRowAfter,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
} from "@tiptap/pm/tables";
import { schema } from "./schema.js";

const n = schema.nodes;
const m = schema.marks;

export type BlockKind = "paragraph" | "h2" | "h3" | "h4" | "other";

export function markActive(state: EditorState, type: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return Boolean(type.isInSet(state.storedMarks ?? $from.marks()));
  return state.doc.rangeHasMark(from, to, type);
}

export function blockKind(state: EditorState): BlockKind {
  const parent = state.selection.$from.parent;
  if (parent.type === n.paragraph) return "paragraph";
  if (parent.type === n.heading) return `h${parent.attrs.level}` as BlockKind;
  return "other";
}

function inside(state: EditorState, type: NodeType): boolean {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === type) return true;
  return false;
}

export function listKind(state: EditorState): "bullet" | "ordered" | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const t = $from.node(d).type;
    if (t === n.bullet_list) return "bullet";
    if (t === n.ordered_list) return "ordered";
  }
  return null;
}

export function inBlockquote(state: EditorState): boolean {
  return n.blockquote ? inside(state, n.blockquote) : false;
}

export function inTable(state: EditorState): boolean {
  return isInTable(state);
}

export function selectedImage(state: EditorState): { pos: number; alt: string } | null {
  const sel = state.selection;
  if (
    sel instanceof NodeSelection &&
    (sel.node.type === n.image || sel.node.type === n.figure_image)
  ) {
    return { pos: sel.from, alt: String(sel.node.attrs.alt ?? "") };
  }
  return null;
}

export function linkAt(state: EditorState): string | null {
  const { $from, from, to } = state.selection;
  const type = m.link;
  if (!type) return null;
  const found = type.isInSet($from.marks()) ?? type.isInSet($from.nodeAfter?.marks ?? []);
  const read = (mark: Mark) => String(mark.attrs.href);
  if (found) return read(found);
  let link: string | null = null;
  state.doc.nodesBetween(from, to, (node) => {
    const l = type.isInSet(node.marks);
    if (l) link = read(l);
  });
  return link;
}

function requireNode(t: NodeType | undefined): NodeType {
  if (!t) throw new Error("schema node missing");
  return t;
}
function requireMark(t: MarkType | undefined): MarkType {
  if (!t) throw new Error("schema mark missing");
  return t;
}

export const cmd = {
  bold: toggleMark(requireMark(m.strong)),
  italic: toggleMark(requireMark(m.em)),
  code: toggleMark(requireMark(m.code)),
  paragraph: setBlockType(requireNode(n.paragraph)),
  heading: (level: 2 | 3 | 4) => setBlockType(requireNode(n.heading), { level }),
  bulletList: wrapInList(requireNode(n.bullet_list)),
  orderedList: wrapInList(requireNode(n.ordered_list)),
  liftList: liftListItem(requireNode(n.list_item)),
  blockquote: wrapIn(requireNode(n.blockquote)),
  lift,
  undo,
  redo,
  addRow: addRowAfter,
  addColumn: addColumnAfter,
  deleteRow,
  deleteColumn,
  deleteTable,
  insertTable: ((state, dispatch) => {
    const cell = () => requireNode(n.table_cell).create(null, requireNode(n.paragraph).create());
    const header = () =>
      requireNode(n.table_header).create(null, requireNode(n.paragraph).create());
    const row = (make: () => ReturnType<typeof cell>) =>
      requireNode(n.table_row).create(null, [make(), make(), make()]);
    const table = requireNode(n.table).create(null, [row(header), row(cell), row(cell)]);
    if (dispatch) dispatch(state.tr.replaceSelectionWith(table).scrollIntoView());
    return true;
  }) as Command,
  horizontalRule: ((state, dispatch) => {
    if (dispatch) dispatch(state.tr.replaceSelectionWith(requireNode(n.horizontal_rule).create()));
    return true;
  }) as Command,
  setLink:
    (href: string | null): Command =>
    (state, dispatch) => {
      const type = requireMark(m.link);
      let { from, to } = state.selection;
      if (state.selection.empty) {
        // Extend over the link the caret is in.
        const $pos = state.selection.$from;
        const start = $pos.parent.childAfter($pos.parentOffset);
        const mark = start.node && type.isInSet(start.node.marks);
        if (!start.node || !mark) return false;
        from = $pos.start() + start.offset;
        to = from + start.node.nodeSize;
        // A link with bold or italic words is several nodes that carry the same mark.
        const linked = (i: number) => {
          const node = $pos.parent.maybeChild(i);
          return node && mark.isInSet(node.marks) ? node.nodeSize : 0;
        };
        for (let i = start.index - 1; linked(i) > 0; i--) from -= linked(i);
        for (let i = start.index + 1; linked(i) > 0; i++) to += linked(i);
      }
      if (dispatch) {
        const tr = state.tr.removeMark(from, to, type);
        if (href !== null) tr.addMark(from, to, type.create({ href }));
        dispatch(tr.scrollIntoView());
      }
      return true;
    },
  setImageAlt:
    (pos: number, alt: string): Command =>
    (state, dispatch) => {
      const node = state.doc.nodeAt(pos);
      if (!node) return false;
      if (dispatch) dispatch(state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, alt }));
      return true;
    },
};

function hardBreak(): Command {
  const br = requireNode(n.hard_break);
  return chainCommands(exitCode, (state, dispatch) => {
    if (dispatch) dispatch(state.tr.replaceSelectionWith(br.create()).scrollIntoView());
    return true;
  });
}

/** Keyboard shortcuts. `onLink` opens the link editor (Mod-k). */
export function editorKeymaps(onLink: () => void): Plugin[] {
  const li = requireNode(n.list_item);
  const custom: Record<string, Command> = {
    "Mod-z": undo,
    "Shift-Mod-z": redo,
    "Mod-y": redo,
    "Mod-b": cmd.bold,
    "Mod-B": cmd.bold,
    "Mod-i": cmd.italic,
    "Mod-I": cmd.italic,
    "Mod-e": cmd.code,
    "Mod-k": () => {
      onLink();
      return true;
    },
    "Shift-Enter": hardBreak(),
    "Mod-Enter": hardBreak(),
    Enter: splitListItem(li),
    Tab: chainCommands(goToNextCell(1), sinkListItem(li)),
    "Shift-Tab": chainCommands(goToNextCell(-1), liftListItem(li)),
    "Mod-Alt-0": cmd.paragraph,
    "Mod-Alt-2": cmd.heading(2),
    "Mod-Alt-3": cmd.heading(3),
    "Mod-Alt-4": cmd.heading(4),
    "Mod-Shift-8": cmd.bulletList,
    "Mod-Shift-7": cmd.orderedList,
    "Mod-Shift-9": cmd.blockquote,
  };
  return [keymap(custom), keymap(baseKeymap)];
}

export function editorInputRules(): Plugin {
  return inputRules({
    rules: [
      textblockTypeInputRule(/^(#{2,4})\s$/, requireNode(n.heading), (match) => ({
        level: (match[1] ?? "##").length,
      })),
      wrappingInputRule(/^\s*>\s$/, requireNode(n.blockquote)),
      wrappingInputRule(/^\s*([-+*])\s$/, requireNode(n.bullet_list)),
      wrappingInputRule(/^1\.\s$/, requireNode(n.ordered_list)),
    ],
  });
}
