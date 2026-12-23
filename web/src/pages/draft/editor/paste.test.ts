import { describe, expect, it } from "vitest";
import { cleanPastedHtml } from "./paste.js";

describe("cleanPastedHtml", () => {
  it("removes scripts, styles, comments and other non-content elements", () => {
    const out = cleanPastedHtml(
      '<p>Hi</p><script>alert(1)</script><style>p{}</style><!-- note --><meta charset="utf-8"><link rel="x">',
    );
    expect(out).toBe("<p>Hi</p>");
  });

  it("removes javascript: links but keeps the text, and event handler attributes", () => {
    const out = cleanPastedHtml(
      '<a href="javascript:alert(1)">x</a> <a href=" JaVa\tScript:alert(1)">y</a> <a href="https://example.com/">ok</a> <img src="x" onerror="alert(1)">',
    );
    expect(out).not.toMatch(/javascript/i);
    expect(out).not.toContain("onerror");
    expect(out).toContain('<a href="https://example.com/">ok</a>');
    expect(out).toContain("<a>x</a>");
  });

  it("turns style-based bold and italic into strong and em", () => {
    const out = cleanPastedHtml(
      '<p><span style="font-weight:700">bold</span> <span style="font-style: italic">it</span> <span style="font-weight:400">plain</span></p>',
    );
    expect(out).toContain("<span><strong>bold</strong></span>");
    expect(out).toContain("<span><em>it</em></span>");
    expect(out).not.toContain("<strong>plain");
    expect(out).not.toContain("style");
  });

  it("unwraps the Google Docs <b style=font-weight:normal> wrapper", () => {
    const out = cleanPastedHtml('<b style="font-weight:normal"><p>Text</p></b>');
    expect(out).toBe("<p>Text</p>");
  });

  it("unwraps Office namespaced tags", () => {
    const out = cleanPastedHtml("<p>a<o:p></o:p>b</p>");
    expect(out).toBe("<p>ab</p>");
  });
});
