import { LENGTH_TOLERANCE } from "@scp/shared/articles";
import { describe, expect, it } from "vitest";
import { measureArticle, renderMeasurements } from "../src/modules/articles/measure.js";
import { draftUserPrompt, lengthBudgetLine } from "../src/modules/articles/prompts.js";

describe("length budget", () => {
  const article = (requestedWords: number | null) => ({
    title: "Compost bins",
    targetKeyword: "compost bins",
    secondaryKeywords: [],
    kind: "new" as const,
    angle: "",
    intent: "",
    requestedWords,
  });
  const input = (requestedWords: number | null) => ({
    article: article(requestedWords),
    rulesText: "",
    existingPost: null,
    sitePages: [],
    exemplars: [],
  });

  it("states the budget line with the tolerance", () => {
    expect(lengthBudgetLine(800)).toBe(
      `Length: about 800 words. Treat this as a budget: up to ${Math.round(LENGTH_TOLERANCE * 100)}% over is fine, more is not.`,
    );
  });

  it("puts the budget line in the writer brief for a set length", () => {
    const text = draftUserPrompt(input(800));
    expect(text).toContain(lengthBudgetLine(800));
  });

  it("says the length is not set when there is none", () => {
    const text = draftUserPrompt(input(null));
    expect(text).toContain("Length: not set");
    expect(text).not.toContain("Treat this as a budget");
  });

  const measureWords = (n: number, requestedWords: number | null) =>
    renderMeasurements(
      measureArticle({
        html: `<p>${Array.from({ length: n }, () => "word").join(" ")}</p>`,
        title: "",
        metaTitle: "",
        metaDescription: "",
        slug: "",
        targetKeyword: "",
        language: "en",
        revision: 0,
        versionId: null,
        plan: null,
        requestedWords,
        ownUrls: ["https://example.com"],
        now: new Date("2026-12-21T10:00:00Z"),
      }),
    );

  it("tells the editor when the article is over budget: 982 words for 800", () => {
    const text = measureWords(982, 800);
    expect(text).toContain("Words (without the sources list): 982");
    expect(text).toContain("Over the length budget by 23%");
  });

  it("does not at 870 words for 800, nor when no length was asked for", () => {
    expect(measureWords(870, 800)).not.toContain("Over the length budget");
    expect(measureWords(982, null)).not.toContain("Over the length budget");
  });
});
