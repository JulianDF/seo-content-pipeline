import { describe, expect, it } from "vitest";
import {
  countWords,
  extractHeadings,
  extractImages,
  extractLinks,
  htmlToText,
  joinSections,
  replaceSection,
  SectionNotFoundError,
  sanitizeArticleHtml,
  splitSections,
  withoutAppRel,
} from "../src/lib/html.js";

describe("sanitizeArticleHtml", () => {
  it("keeps the allowed structure", () => {
    const html =
      '<h2>Title</h2><p>Hello <strong>bold</strong> and <em>it</em> <a href="https://example.com/x">link</a></p><ul><li>a</li></ul><table><tbody><tr><td>1</td></tr></tbody></table><figure><img src="https://example.com/a.png" alt="A" width="10" height="20"><figcaption>cap</figcaption></figure><pre><code>x</code></pre><hr><blockquote>q</blockquote>';
    const out = sanitizeArticleHtml(html);
    expect(out).toContain("<h2>Title</h2>");
    expect(out).toContain('<a href="https://example.com/x" rel="noopener">link</a>');
    expect(out).toContain('<img src="https://example.com/a.png" alt="A" width="10" height="20">');
    expect(out).toContain("<table><tbody><tr><td>1</td></tr></tbody></table>");
    expect(out).toContain("<figcaption>cap</figcaption>");
  });

  it("removes scripts, styles, iframes and event handlers", () => {
    const out = sanitizeArticleHtml(
      '<p onclick="x()" style="color:red">Hi</p><script>alert(1)</script><style>p{}</style><iframe src="https://e.com">frame text</iframe><object data="x"></object><img src="https://e.com/a.png" onerror="x()">',
    );
    expect(out).not.toMatch(/script|style|iframe|object|onclick|onerror|alert|frame text/i);
    expect(out).toContain("<p>Hi</p>");
  });

  it("drops javascript:, data: and obfuscated URLs", () => {
    const cases = [
      '<a href="javascript:alert(1)">x</a>',
      '<a href=" JaVa\nScRiPt:alert(1)">x</a>',
      '<a href="&#106;avascript:alert(1)">x</a>',
      '<a href="data:text/html;base64,AAAA">x</a>',
      '<a href="//evil.com">x</a>',
      '<a href="/relative">x</a>',
      '<a href="vbscript:x">x</a>',
    ];
    for (const c of cases) {
      const out = sanitizeArticleHtml(c);
      expect(out, c).not.toMatch(/href/i);
      expect(out, c).toContain("x");
    }
    expect(sanitizeArticleHtml('<img src="data:image/png;base64,AAAA">')).toBe("");
    expect(sanitizeArticleHtml('<img src="javascript:alert(1)">')).toBe("");
  });

  it("allows mailto links and forces rel noopener", () => {
    expect(sanitizeArticleHtml('<a href="mailto:a@b.co" rel="author" target="_blank">m</a>')).toBe(
      '<a href="mailto:a@b.co" rel="noopener">m</a>',
    );
  });

  it("hides the app's own rel from a model and stores it again", () => {
    const stored = '<p><a href="https://a.com" rel="noopener">a</a></p>';
    expect(withoutAppRel(stored)).toBe('<p><a href="https://a.com">a</a></p>');
    expect(sanitizeArticleHtml(withoutAppRel(stored))).toBe(stored);
  });

  it("allows the app's own /media/ paths only", () => {
    const hash = "a".repeat(64);
    expect(sanitizeArticleHtml(`<img src="/media/${hash}.png" alt="">`)).toContain(
      `/media/${hash}.png`,
    );
    expect(sanitizeArticleHtml('<img src="/etc/passwd">')).toBe("");
    expect(sanitizeArticleHtml('<img src="/media/../secret.png">')).toBe("");
    expect(sanitizeArticleHtml('<img src="//evil.com/a.png">')).toBe("");
  });

  it("maps other heading levels and bold/italic to the allowed ones", () => {
    expect(sanitizeArticleHtml("<h1>A</h1><h5>B</h5><b>x</b><i>y</i>")).toBe(
      "<h2>A</h2><h4>B</h4><strong>x</strong><em>y</em>",
    );
  });

  it("removes unknown wrappers but keeps their text", () => {
    expect(sanitizeArticleHtml("<div><span>text</span></div>")).toBe("text");
  });

  it("drops invalid image sizes", () => {
    const out = sanitizeArticleHtml('<img src="https://e.com/a.png" width="100%" height="9">');
    expect(out).toBe('<img src="https://e.com/a.png" height="9">');
  });
});

describe("text helpers", () => {
  it("htmlToText separates blocks and decodes entities", () => {
    expect(htmlToText("<h2>A &amp; B</h2><p>one<br>two</p><ul><li>x</li><li>y</li></ul>")).toBe(
      "A & B\n\none\ntwo\n\nx\n\ny",
    );
  });

  it("counts words in Latin, CJK, Thai, Arabic and Hebrew text", () => {
    expect(countWords("Hello, brave new world!", "en")).toBe(4);
    expect(countWords("今天天气很好，我们去公园散步。", "zh")).toBeGreaterThanOrEqual(5);
    expect(countWords("วันนี้อากาศดีมาก", "th")).toBeGreaterThanOrEqual(2);
    expect(countWords("مرحبا بكم في موقعنا الجديد", "ar")).toBe(5);
    expect(countWords("שלום עולם, זה טקסט בעברית", "he")).toBe(5);
    expect(countWords("   ")).toBe(0);
  });

  it("extracts headings, links and images", () => {
    const html =
      '<h2>One</h2><h3> Two  x </h3><a href="https://a.com" rel="noopener">A  b</a><img src="/media/x.png" alt="x" width="5">';
    expect(extractHeadings(html)).toEqual([
      { level: 2, text: "One" },
      { level: 3, text: "Two x" },
    ]);
    expect(extractLinks(html)).toEqual([{ href: "https://a.com", text: "A b", rel: "noopener" }]);
    expect(extractImages(html)).toEqual([
      { src: "/media/x.png", alt: "x", width: 5, height: null },
    ]);
  });
});

describe("sections", () => {
  const html =
    "<p>Intro text</p><h2>First</h2><p>a</p><h3>Sub</h3><p>b</p><h2>First</h2><p>dup</p><h2>Intro</h2><p>named intro</p>";

  it("splits with stable keys and an intro", () => {
    const s = splitSections(html);
    expect(s.map((x) => x.key)).toEqual(["intro", "first", "sub", "first-2", "intro-2"]);
    expect(s.map((x) => x.level)).toEqual([0, 2, 3, 2, 2]);
    expect(s[1]?.heading).toBe("First");
    expect(s[1]?.html).toBe("<h2>First</h2><p>a</p>");
  });

  it("round trips", () => {
    expect(joinSections(splitSections(html))).toBe(html);
    const spaced = "<h2>A</h2>\n<p>x</p>\n<h2>B</h2>\n<p>y</p>\n";
    expect(joinSections(splitSections(spaced))).toBe(spaced);
    expect(splitSections("")).toEqual([]);
    expect(joinSections(splitSections("<p>only</p>"))).toBe("<p>only</p>");
  });

  it("keeps keys of other sections when one section is edited", () => {
    const before = splitSections(html).map((s) => s.key);
    const edited = replaceSection(html, "sub", "<h3>Sub</h3><p>new body</p><p>more</p>");
    expect(splitSections(edited).map((s) => s.key)).toEqual(before);
    expect(edited).toContain("new body");
    expect(edited).not.toContain("<p>b</p>");
  });

  it("does not change later keys when an earlier body changes", () => {
    const edited = replaceSection(html, "first", "<h2>First</h2><p>totally different</p>");
    expect(splitSections(edited).map((s) => s.key)).toEqual(splitSections(html).map((s) => s.key));
  });

  it("works with non-Latin headings", () => {
    const s = splitSections("<h2>مقدمة</h2><p>x</p><h2>日本語の見出し</h2><p>y</p>");
    expect(s.map((x) => x.key)).toEqual(["مقدمة", "日本語の見出し"]);
  });

  it("replaceSection errors on a missing key, and adds a missing intro", () => {
    expect(() => replaceSection(html, "nope", "<h2>x</h2>")).toThrow(SectionNotFoundError);
    expect(replaceSection("<h2>A</h2><p>x</p>", "intro", "<p>new intro</p>")).toBe(
      "<p>new intro</p><h2>A</h2><p>x</p>",
    );
  });
});
