import { afterEach, describe, expect, it } from "vitest";
import {
  htmlToText,
  isReadableHtml,
  resolveRelativeUrls,
  sanitizeArticleHtml,
} from "../src/lib/html.js";
import { HTML_LIMITS, parseFragment } from "../src/lib/html-parse.js";
import { loadPages, pageExcerpt, pageText } from "../src/modules/articles/sources.js";
import {
  loadFeed,
  loadPage,
  parseFeed,
  setResearchFetchHooks,
} from "../src/modules/playbook/pages.js";
import { checkPage, robotsAllows } from "../src/modules/wordpress/site-check.js";

/* Pages built to hold the process: each must be read, or refused, in linear time. */

const SIZE = 1_500_000;
/** Each call takes about a second at most. Quadratic code takes many minutes, so a busy machine passes. */
const MAX_MS = 30_000;
const fill = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length));
const count = (unit: (i: number) => string, n: number) =>
  Array.from({ length: n }, (_, i) => unit(i)).join("");
const deep = "<div>".repeat(490);

const HOSTILE: Record<string, string> = {
  "<p>": fill("<p>"),
  "<p> under the limit": "<p>x".repeat(190_000),
  "<div>": fill("<div>"),
  "<b>": fill("<b>"),
  "<ul><li>": fill("<ul><li>"),
  "<table><td>": fill("<table><td>"),
  "<a href=x>": fill("<a href=x>"),
  "closing tags without a start": fill("</div>"),
  "closing tags in deep nesting": deep + fill("</li>"),
  "an unclosed comment": `<p>x<!--${fill("- ")}`,
  comments: fill("<!---->"),
  "many attributes": `<p ${count((i) => `a${i} `, 150_000)}>x`,
  "many attributes on many tags": fill(`<p ${count((i) => `a${i} `, 190)}>`),
  "an unclosed quote": `<p a="${fill("x>")}`,
  "formatting that is opened again in each block": count((i) => `<p><b id=${i}></p>`, 80_000),
  "elements moved out of a table": `<table>${"x<b></b>".repeat(90_000)}`,
  spaces: `x${fill(" \n")}x`,
};

function timed<T>(fn: () => T): T {
  const start = performance.now();
  const out = fn();
  expect(performance.now() - start).toBeLessThan(MAX_MS);
  return out;
}

describe("hostile pages", () => {
  it.each(Object.entries(HOSTILE))(
    "%s",
    (_name, html) => {
      timed(() => htmlToText(html));
      timed(() => pageText(html));
      timed(() => checkPage({ text: html, headers: {} }));
      timed(() => parseFeed(html));
      timed(() => parseFeed(`<rss>${html}</rss>`));
      timed(() => sanitizeArticleHtml(html));
      timed(
        () =>
          isReadableHtml(html) && sanitizeArticleHtml(resolveRelativeUrls(html, "https://a.b/")),
      );
    },
    120_000,
  );

  it("counts a page over a limit as unreadable", () => {
    const over = [
      "<div>".repeat(HTML_LIMITS.depth + 1),
      "<p>".repeat(HTML_LIMITS.nodes + 1),
      `<p ${count((i) => `a${i} `, HTML_LIMITS.attributes + 1)}>`,
      deep + "</li>".repeat(HTML_LIMITS.work / 490 + 1),
    ].map((h) => `${h}text`);
    for (const html of over) {
      expect(parseFragment(html)).toBeNull();
      expect(isReadableHtml(html)).toBe(false);
      expect(htmlToText(html)).toBe("");
      expect(resolveRelativeUrls(html, "https://a.b/")).toBe("");
      expect(pageText(html)).toEqual({ title: "", text: "" });
      expect(checkPage({ text: html, headers: {} })).toBeNull();
    }
    expect(parseFeed(`<rss>${"<x>".repeat(HTML_LIMITS.depth)}`)).toBeNull();
  });

  it("reads a large page that is within the limits", () => {
    const { title, text } = pageText(
      `<title>T</title><main>${"<div>".repeat(300)}${"<p>word</p>".repeat(50_000)}</main>`,
    );
    expect(title).toBe("T");
    expect(text.split("\n\n")).toHaveLength(50_000);
  });

  it("drops tags nested too deeply for an article and keeps the text", () => {
    const out = sanitizeArticleHtml(`${"<table><td>".repeat(300)}<a href="javascript:x">end</a>`);
    expect(out).toContain("end");
    expect(out).not.toContain("javascript");
    expect(htmlToText(out)).toBe("end");
  });

  it("takes an excerpt of a text with very many paragraphs, and reads a huge robots.txt", () => {
    timed(() => pageExcerpt("ab cd\n\n".repeat(280_000), "about", "en"));
    const robots = fill("User-agent: x\n") + fill("Disallow: /a\n");
    expect(timed(() => robotsAllows(robots, "Googlebot", "/a"))).toBe(true);
  });

  it("reads author references without comparing every pair", () => {
    const nodes = count(
      (i) => `{"@type":"Article","@id":"a","name":"n${i}","author":{"@id":"a"}},`,
      25_000,
    );
    const html = `<script type="application/ld+json">[${nodes}1]</script><p>by n24999</p>`;
    const items = timed(() => checkPage({ text: html, headers: {} }));
    expect(items?.find((i) => i.key === "byline")?.status).toBe("ok");
  });
});

describe("loading hostile pages", () => {
  const serve = (pages: Record<string, string>, type = "text/html") => ({
    request: async (req: { url: URL }) => ({
      status: 200,
      headers: { "content-type": type },
      body: (async function* () {
        yield Buffer.from(pages[req.url.toString()] ?? "");
      })(),
      destroy() {},
    }),
    resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
  });
  afterEach(() => setResearchFetchHooks(undefined));

  it("still gives the text of a good page next to one", async () => {
    const good = "https://good.example.com/";
    const bad = "https://bad.example.com/";
    const pages = await loadPages(
      [bad, good],
      serve({ [bad]: HOSTILE["<div>"] as string, [good]: "<title>G</title><p>Good text</p>" }),
    );
    expect(pages).toMatchObject([
      { url: bad, title: "", text: "", check: { ok: true, reason: "loaded" } },
      { url: good, title: "G", text: "Good text", check: { ok: true } },
    ]);
  });

  it("reports a source of the watch list as unreadable", async () => {
    const url = "https://bad.example.com/";
    setResearchFetchHooks(serve({ [url]: HOSTILE["<ul><li>"] as string }));
    expect(await loadPage(url)).toMatchObject({ ok: false });
    setResearchFetchHooks(serve({ [url]: `<rss>${fill("<x>")}` }, "application/rss+xml"));
    expect(await loadFeed(url)).toMatchObject({ ok: false });
  });
});

describe("text of normal HTML", () => {
  // The expected texts are what the earlier cheerio version of htmlToText returned.
  it.each([
    ["<table><tr><th>A<th>B<tr><td>1<td>2</table>", "A B\n\n1 2"],
    ["a<br>b<br/>c</br>d", "a\nb\nc\nd"],
    ["<ul><li>a<ul><li>b</ul><li>c</ul>", "ab\n\nc"],
    ["<div><p>x<div>y</div>z</p></div>", "x\n\ny\n\nz"],
    ["&amp;&nbsp;&lt;b&gt;&#8212;&bogus;&copy", "& <b>\u2014&bogus;\u00a9"],
    ["<style>x</style><script>y</script><template><p>t</p></template><noscript>n</noscript>k", "k"],
    ["<head><title>T</title></head><p>a", "Ta"],
    ["<h2>שלום עולם</h2><p>مرحبا <b>بكم</b></p>", "שלום עולם\n\nمرحبا بكم"],
    ["<p>今天天气很好</p><p>日本語<br>テスト</p>", "今天天气很好\n\n日本語\nテスト"],
    [" \t x \n\n\n\n y\u00a0\u00a0z ", "x\n\ny z"],
    ["<p>a<!-- c -->b</p><hr>c", "ab\n\nc"],
  ])("%s", (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it("keeps the choice of title and main text of a page", () => {
    const page = (body: string, head = "<title> A\n title </title>") =>
      pageText(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`);
    expect(page("<nav>Menu</nav><p>Body</p><form>f</form><footer>x</footer>")).toEqual({
      title: "A title",
      text: "Body",
    });
    expect(page("<p>out</p><article>art</article><main><aside>s</aside>in</main>").text).toBe("in");
    expect(page("<p>out</p><article>art</article>").text).toBe("art");
    expect(page("x", '<meta property="og:title" content=" OG "><title>T</title>').title).toBe("OG");
    expect(pageText("just text")).toEqual({ title: "", text: "just text" });
  });
});
