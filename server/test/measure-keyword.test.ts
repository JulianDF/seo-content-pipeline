import { describe, expect, it } from "vitest";
import { allWordsMatcher, splitSentences, wordTokens } from "../src/lib/text-match.js";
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
const kw = (over: Partial<MeasureInput>) => measureArticle({ ...base, ...over }).keyword;

describe("close keyword matches", () => {
  it("allWordsMatcher needs every word, in any order", () => {
    const m = allWordsMatcher("tomato blossom end rot", "en");
    expect(m.test(wordTokens("Rot at the blossom end of a Tomato", "en"))).toBe(true);
    expect(m.test(wordTokens("Blossom end rot is common", "en"))).toBe(false);
  });

  it("splits sentences across lines", () => {
    const parts = splitSentences("One two.\n\nThree four. Five", "en").map((x) => x.trim());
    expect(parts).toEqual(["One two.", "Three four.", "Five"]);
  });

  it("English: no single sentence with all words is false, with all words is true", () => {
    const k = "tomato blossom end rot";
    const apart = kw({
      targetKeyword: k,
      html: "<p>You find a fat green tomato with a dark, leathery patch on its bottom. That's blossom end rot.</p><h2>Why it happens</h2><p>Calcium moves slowly. Blossom end rot follows uneven water.</p>",
    });
    expect(apart).toMatchObject({
      in_introduction: false,
      occurrences: 0,
      headings_with_keyword: 0,
      close_in_introduction: false,
      close_occurrences: 0,
      longest_subphrase: "blossom end rot",
      longest_subphrase_occurrences: 2,
    });
    const together = kw({
      targetKeyword: k,
      html: "<p>Tomato plants get blossom end rot when watering is uneven.</p><h2>Fixing rot in a tomato bed, at the blossom end</h2><p>Water evenly.</p>",
    });
    // The exact matcher tolerates two words between neighbours, so it finds this one too; the
    // heading has the words in another order, so only the close match counts it.
    expect(together).toMatchObject({
      in_introduction: true,
      occurrences: 1,
      close_in_introduction: true,
      close_occurrences: 2,
      close_headings_with_keyword: 1,
      longest_subphrase: "blossom end rot",
      longest_subphrase_occurrences: 1,
    });
  });

  it("counts close matches in the title and leaves the exact facts alone", () => {
    const k = kw({
      targetKeyword: "green tea",
      title: "Tea, the green kind",
      html: "<p>Green tea is good.</p>",
    });
    expect(k).toMatchObject({
      in_title: false,
      close_in_title: true,
      in_introduction: true,
      occurrences: 1,
      close_occurrences: 1,
      longest_subphrase: null,
    });
  });

  it("Hebrew: four-word keyword", () => {
    const k = "השקיה בטפטוף בערוגות מוגבהות";
    const apart = kw({
      targetKeyword: k,
      language: "he",
      html: "<p>בערוגה מוגבהת ביתית מחברים לברז</p>",
    });
    expect(apart).toMatchObject({ close_in_introduction: false, close_occurrences: 0 });
    const together = kw({
      targetKeyword: k,
      language: "he",
      html: "<p>בערוגות מוגבהות עדיף להתקין השקיה בטפטוף קבוע.</p>",
    });
    expect(together).toMatchObject({
      in_introduction: false,
      close_in_introduction: true,
      close_occurrences: 1,
    });
  });

  it("Hebrew: prefixes still count", () => {
    const m = allWordsMatcher("השקיה בטפטוף", "he");
    expect(m.test(wordTokens("וההשקיה נעשית בטפטוף", "he"))).toBe(true);
  });

  it("tells the editor both exact and close figures", () => {
    const m = measureArticle({
      ...base,
      targetKeyword: "tomato blossom end rot",
      html: "<p>Tomato plants get blossom end rot when watering is uneven.</p>",
    });
    const text = renderMeasurements(m);
    expect(text).toContain("exact phrase");
    expect(text).toContain("body matches 1");
    expect(text).toContain("all its words together in one sentence");
    expect(text).toContain("body sentences 1");
    expect(text).toContain('"blossom end rot", 1 times');
  });

  it("renders older stored measurements without the close figures", () => {
    const m = measureArticle({ ...base, targetKeyword: "green tea", html: "<p>Green tea.</p>" });
    const old = {
      ...m,
      keyword: {
        keyword: "green tea",
        in_title: false,
        in_meta_title: false,
        in_meta_description: false,
        in_slug: false,
        in_introduction: true,
        headings_with_keyword: 0,
        occurrences: 1,
      },
    };
    expect(renderMeasurements(old)).not.toContain("all its words together");
  });
});
