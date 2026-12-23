import type { StoredPlan } from "@scp/shared/articles";
import { describe, expect, it } from "vitest";
import {
  type MeasureInput,
  measureArticle,
  renderMeasurements,
} from "../src/modules/articles/measure.js";

const base: MeasureInput = {
  html: "",
  title: "",
  metaTitle: "",
  metaDescription: "",
  slug: "",
  targetKeyword: "",
  language: "en",
  revision: 1,
  versionId: null,
  plan: null,
  requestedWords: null,
  ownUrls: ["https://example.com"],
  now: new Date("2026-12-21T10:00:00Z"),
};

const measure = (over: Partial<MeasureInput> = {}) => measureArticle({ ...base, ...over });
const words = (n: number, w = "word") => Array.from({ length: n }, () => w).join(" ");

function plan(over: Partial<StoredPlan> = {}): StoredPlan {
  return {
    angle: "a",
    reader_takeaway: "t",
    target_word_count: 800,
    length_note: null,
    outline: [],
    sources: [],
    internal_links: [],
    image_briefs: [],
    refresh: null,
    selected_rules: [],
    verified_sources: [],
    link_candidates: [],
    required_links: [],
    warnings: [],
    created_at: "2026-12-21T00:00:00Z",
    edited_by_editor: false,
    ...over,
  };
}

describe("measureArticle", () => {
  it("carries the revision, version, language and time it was computed for", () => {
    const m = measure({ revision: 4, versionId: "v-1", language: "de" });
    expect(m).toMatchObject({
      revision: 4,
      version_id: "v-1",
      language: "de",
      computed_at: "2026-12-21T10:00:00.000Z",
    });
  });

  it("counts words per language and reports the plan's and the brief's length", () => {
    expect(measure({ html: `<p>${words(7)}</p>` }).words).toBe(7);
    expect(measure({ html: "<p>שלום עולם וכולם</p>", language: "he" }).words).toBe(3);
    expect(measure({ html: "<p>東京で旅行する</p>", language: "ja" }).words).toBeGreaterThan(1);
    const m = measure({ html: "<p>x</p>", plan: plan(), requestedWords: 1200 });
    expect(m).toMatchObject({ target_words: 800, requested_words: 1200 });
    expect(measure().target_words).toBeNull();
    expect(measure().requested_words).toBeNull();
  });

  it("counts characters of title, SEO title and meta description as grapheme clusters", () => {
    const m = measure({
      title: "  A good title ",
      metaTitle: "שָׁלוֹם",
      metaDescription: "東京旅行",
    });
    expect(m).toMatchObject({ title_chars: 12, meta_title_chars: 4, meta_description_chars: 4 });
    const empty = measure();
    expect(empty).toMatchObject({ title_chars: 0, meta_title_chars: 0, meta_description_chars: 0 });
    expect(measure({ metaDescription: "x".repeat(187) }).meta_description_chars).toBe(187);
  });

  it("reports the slug and its words", () => {
    expect(measure({ slug: "how-to-brew-green-tea" })).toMatchObject({
      slug: "how-to-brew-green-tea",
      slug_words: 5,
    });
    expect(measure({ slug: "" }).slug_words).toBe(0);
  });

  it("lists the heading outline without h1, counts h1 in the body, paragraphs and the longest", () => {
    const html = `<h1>Big</h1><p>${words(5)}</p><h2>A</h2><p>${words(30)}</p><h3>B</h3><h4>Deep</h4><p>${words(12)}</p><p></p>`;
    const m = measure({ html });
    expect(m.headings).toEqual([
      { level: 2, text: "A" },
      { level: 3, text: "B" },
      { level: 4, text: "Deep" },
    ]);
    expect(m.h1_in_body).toBe(1);
    expect(m.paragraphs).toBe(3);
    expect(m.longest_paragraph_words).toBe(30);
    expect(measure({ html: "<h2>A</h2>" }).h1_in_body).toBe(0);
  });

  it("counts external links per host and internal links, using the site's own hosts", () => {
    const html =
      '<p><a href="https://www.example.com/a">a</a> <a href="https://example.com/b">b</a> <a href="/rel">r</a> <a href="https://other.org/x">o1</a> <a href="https://other.org/y">o2</a> <a href="https://www.third.net/">t</a></p>';
    const m = measure({ html });
    expect(m.internal_links.total).toBe(3);
    expect(m.internal_links.links.map((l) => l.url)).toEqual([
      "https://www.example.com/a",
      "https://example.com/b",
      "/rel",
    ]);
    expect(m.external_links.total).toBe(3);
    expect(m.external_links.by_host).toEqual([
      { host: "other.org", count: 2 },
      { host: "third.net", count: 1 },
    ]);
    expect(m.external_links.links[0]).toMatchObject({
      url: "https://other.org/x",
      text: "o1",
      section_key: "intro",
    });
  });

  it("records the section of each link", () => {
    const m = measure({
      html: '<p>i</p><h2>Why it works</h2><p><a href="https://other.org/">o</a></p>',
    });
    expect(m.external_links.links[0]?.section_key).toBe("why-it-works");
  });

  it("reports requested links as present or missing, ignoring www, slashes and case of host", () => {
    const required = [
      { url: "https://example.com/guide/", title: "Guide" },
      { url: "https://example.com/other", title: "Other" },
    ];
    const m = measure({
      html: '<p><a href="https://www.EXAMPLE.com/guide">g</a></p>',
      plan: plan({ required_links: required }),
    });
    expect(m.requested_links).toEqual([
      { url: "https://example.com/guide/", title: "Guide", present: true },
      { url: "https://example.com/other", title: "Other", present: false },
    ]);
    expect(measure({ html: "<p>x</p>" }).requested_links).toEqual([]);
  });

  it("reports planned headings the text no longer has", () => {
    const outline = [
      { heading: "How to brew green tea", level: 2 as const, points: [], target_words: 200 },
      { heading: "Common mistakes", level: 2 as const, points: [], target_words: 200 },
    ];
    const m = measure({
      html: "<h2>Brewing green tea at home</h2><p>x</p>",
      plan: plan({ outline }),
    });
    expect(m.planned_headings_missing).toEqual(["Common mistakes"]);
  });

  it("counts images without alt text from the HTML and from slot images", () => {
    const html =
      '<p><img src="https://x/a.png" alt="A cup of tea"></p><h2>Gallery</h2><img src="https://x/b.png"><img src="https://x/c.png" alt="  ">';
    const m = measure({
      html,
      slotImageCount: 2,
      slotImagesMissingAlt: [{ image_id: "img-1", slot: "featured", src: null }],
    });
    expect(m.images.total).toBe(5);
    expect(m.images.missing_alt).toEqual([
      { image_id: "img-1", slot: "featured", src: null },
      { image_id: null, slot: "html", src: "https://x/b.png" },
      { image_id: null, slot: "html", src: "https://x/c.png" },
    ]);
    expect(measure({ html: "<p>none</p>" }).images).toEqual({ total: 0, missing_alt: [] });
  });

  it("lists external links that are not verified sources, with the reason from the link check", () => {
    const html =
      '<p><a href="https://src.org/a">verified</a> <a href="https://dead.org/x">dead</a> <a href="https://fine.org/y">fine</a> <a href="https://unchecked.org/z">unchecked</a></p>';
    const m = measure({
      html,
      plan: plan({
        verified_sources: [{ url: "https://src.org/a/", title: "Src", excerpt: "text" }],
      }),
      linkChecks: {
        "https://dead.org/x": {
          ok: false,
          reason: "The page answered 404.",
          checked_at: "2026-12-21T09:00:00Z",
        },
        "https://fine.org/y": { ok: true, reason: "", checked_at: "2026-12-21T09:00:00Z" },
      },
    });
    const urls = m.unverified_links.map((l) => l.url);
    expect(urls).toEqual(["https://dead.org/x", "https://unchecked.org/z"]);
    expect(m.unverified_links[0]?.reason).toBe("The page answered 404.");
    expect(m.unverified_links[1]?.reason).toContain("not checked");
  });

  it("flags internal links that are not known pages of the site", () => {
    const m = measure({
      html: '<p><a href="https://example.com/known">k</a> <a href="https://example.com/made-up">m</a></p>',
      knownPages: ["https://example.com/known/"],
    });
    expect(m.unverified_links).toEqual([
      { url: "https://example.com/made-up", reason: "not one of the site's synced posts" },
    ]);
  });

  it("places the target keyword with the language-aware matcher", () => {
    const html =
      "<p>Green tea is calming. More text follows here.</p><h2>Brewing green tea</h2><p>Use green tea leaves. Green  tea again.</p><h2>Other</h2>";
    const m = measure({
      html,
      title: "All about Green Tea",
      metaTitle: "Tea guide",
      metaDescription: "How to brew green tea well.",
      slug: "how-to-brew-green-tea",
      targetKeyword: "green tea",
    });
    expect(m.keyword).toMatchObject({
      keyword: "green tea",
      in_title: true,
      in_meta_title: false,
      in_meta_description: true,
      in_slug: true,
      in_introduction: true,
      headings_with_keyword: 1,
      occurrences: 4,
    });
    expect(measure({ html, targetKeyword: "" }).keyword).toBeNull();
    expect(measure({ html, targetKeyword: "—" }).keyword).toBeNull();
    const fr = measure({
      html: "<p>Un café à Paris.</p>",
      title: "Le meilleur café à Paris",
      targetKeyword: "cafe paris",
      language: "fr",
    });
    expect(fr.keyword).toMatchObject({ in_title: true, in_introduction: true });
  });

  it("renders the measurements as plain lines for the editor", () => {
    const m = measure({
      html: `<p>${words(10)}</p><h2>A</h2><p><a href="https://other.org/x">o</a></p>`,
      title: "Title",
      slug: "a-b",
      plan: plan({ required_links: [{ url: "https://example.com/g", title: "G" }] }),
    });
    const text = renderMeasurements(m);
    expect(text).toContain("Words (without the sources list): 12 (plan's guide: about 800)");
    expect(text).toContain("External links in the body: 1 (other.org 1)");
    expect(text).toContain("https://example.com/g missing");
    expect(text).toContain("Links not shown to work: https://other.org/x");
  });
});
