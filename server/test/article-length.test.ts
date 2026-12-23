import { describe, expect, it } from "vitest";
import {
  type MeasureInput,
  measureArticle,
  renderMeasurements,
} from "../src/modules/articles/measure.js";
import { wordCountOf } from "../src/modules/articles/service.js";
import {
  articleWordCount,
  renderSourcesList,
  sourcesListWordCount,
  withoutSourcesList,
} from "../src/modules/articles/sources-list.js";

const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");

/** A body of exactly `n` words (a 2-word heading and one paragraph) plus a 40-word sources list. */
function article(bodyWords: number) {
  const body = `<h2>Second section</h2><p>${words(bodyWords - 2)}</p>`;
  const list = renderSourcesList({
    heading: "Sources",
    // 1 heading word + 3 items of 13 words = 40.
    items: [1, 2, 3].map((n) => ({ title: words(13), url: `https://example.org/${n}` })),
  });
  return { body, list, html: `${body}${list}` };
}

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
  requestedWords: 800,
  ownUrls: ["https://example.com"],
  sourcesHeading: "Sources",
  now: new Date("2026-12-21T10:00:00Z"),
};

describe("article length", () => {
  it("measures an article without its sources list and reports the list separately", () => {
    const a = article(870);
    expect(wordCountOf(a.html, "en")).toBe(910);
    const m = measureArticle({ ...base, html: a.html });
    expect(m.words).toBe(870);
    expect(m.sources_list.words).toBe(40);
    expect(m.sources_list.total).toBe(3);
    expect(sourcesListWordCount(a.html, "en", "Sources")).toBe(40);
    expect(renderMeasurements(m)).toContain("40 words, not counted in the length");
  });

  it("counts the whole text when the list was renamed or there is no stored heading", () => {
    const a = article(870);
    expect(articleWordCount(a.html, "en", "Other heading")).toBe(910);
    expect(articleWordCount(a.html, "en", null)).toBe(910);
  });

  it("has no over-budget line for 870 body words plus a 40-word list against 800", () => {
    const a = article(870);
    const text = renderMeasurements(measureArticle({ ...base, html: a.html }));
    expect(text).toContain("Words (without the sources list): 870");
    expect(text).not.toContain("Over the length budget");
  });

  it("has the over-budget line when the body alone is over", () => {
    const a = article(900);
    const text = renderMeasurements(measureArticle({ ...base, html: a.html }));
    expect(text).toContain("Over the length budget by 13%");
  });

  it("agrees with the count the revision prompt gives the writer", () => {
    const a = article(870);
    const m = measureArticle({ ...base, html: a.html });
    // The writer's revision step measures the body that withoutSourcesList returns.
    expect(m.words).toBe(wordCountOf(withoutSourcesList(a.html, "Sources"), "en"));
  });
});
