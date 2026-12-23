import { EditorState, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { cmd, linkAt } from "./commands.js";
import { parseHtml, serializeDoc } from "./html.js";

describe("links in the editor", () => {
  it("are read and changed at the caret, over the whole link", () => {
    const html =
      '<p>At <a href="https://a.com/" rel="noopener">the <strong>big</strong> shop</a> now</p>\n';
    const doc = parseHtml(html);
    // The caret is inside the bold word, the middle one of the link's three parts.
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 10) });
    const run = (href: string | null): string => {
      let next = state;
      cmd.setLink(href)(state, (tr) => {
        next = state.apply(tr);
      });
      return serializeDoc(next.doc, null);
    };
    expect(linkAt(state)).toBe("https://a.com/");
    expect(run("https://b.com/")).toBe(html.replace("a.com", "b.com"));
    expect(run(null)).toBe("<p>At the <strong>big</strong> shop now</p>\n");
  });
});
