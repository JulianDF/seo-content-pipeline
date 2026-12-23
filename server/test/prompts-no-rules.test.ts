import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { UNTRUSTED_CONTENT_RULES } from "../src/lib/untrusted.js";
import {
  draftUserPrompt,
  editorSystemPrompt,
  editorUserPrompt,
  revisionUserPrompt,
  specialistSystemPrompt,
  specialistUserPrompt,
  writerSystemPrompt,
} from "../src/modules/articles/prompts.js";

const GUIDELINES = JSON.parse(
  readFileSync(new URL("../src/seed/editorial-guidelines.json", import.meta.url), "utf8"),
) as { text: string };

/** With no guidance and no rules, the prompts describe roles and the output contract only. */

const site = {
  siteName: "Garden notes",
  siteUrl: "https://garden.example.com",
  audience: "Home gardeners",
  language: "en",
  direction: "ltr" as const,
  topicsToAvoid: [],
  cta: null,
};

const article = {
  title: "Compost bins",
  targetKeyword: "compost bins",
  secondaryKeywords: [],
  kind: "new" as const,
  angle: "",
  intent: "",
  requestedWords: null,
};

const none = { guidelines: "", styleGuide: "" };

const writerSystem = writerSystemPrompt(site, none);
const draftUser = draftUserPrompt({
  article,
  existingPost: null,
  sitePages: [],
  exemplars: [],
});
const text = {
  meta: { title: "T", meta_title: "", meta_description: "", slug: "t", excerpt: "" },
  sections: [{ key: "intro", html: "<p>Hello.</p>" }],
  words: 10,
};
const specialistSystem = specialistSystemPrompt(site, none);
const specialistUser = specialistUserPrompt({ ...text, article, rulesText: "", searches: 2 });
const revisionUser = revisionUserPrompt({
  ...text,
  writer: { article, existingPost: null, sitePages: [], exemplars: [] },
  requests: [{ where: "intro", problem: "P", change: "C", impact: "high" }],
});
const editorSystem = editorSystemPrompt(site, none, "");
const editorUser = editorUserPrompt({
  article,
  rulesText: "",
  existingPost: null,
  sitePosts: [],
  writerNote: "",
  seoChanges: [],
  pages: [],
  brokenLinks: [],
  measurements: "Words: 10",
  meta: { title: "T", meta_title: "", meta_description: "", slug: "t", excerpt: "" },
  sections: [{ key: "intro", html: "<p>Hello.</p>" }],
  searches: 0,
});

const PROMPTS = {
  "writer system prompt": writerSystem,
  "draft user prompt": draftUser,
  "specialist system prompt": specialistSystem,
  "specialist user prompt": specialistUser,
  "revision user prompt": revisionUser,
  "editor system prompt": editorSystem,
  "editor user prompt": editorUser,
};

const INSTRUCTIONS = [
  "keyword",
  "meta description must",
  "words per",
  "paragraph",
  "first person",
  "per hour",
  "commercial source",
  "at most one",
  "Never invent",
  "at most once",
  "never drop",
  "Never write about",
  "passive voice",
  "reading level",
  "no more than",
  "characters",
];

describe("prompts without rules or guidance", () => {
  for (const [name, text] of Object.entries(PROMPTS)) {
    it(`${name} has no SEO or style instructions`, () => {
      const lower = text.toLowerCase();
      for (const phrase of INSTRUCTIONS) {
        // The brief names the target search phrase; that is input data, not an instruction.
        const hits = lower
          .split("\n")
          .filter((l) => l.includes(phrase.toLowerCase()))
          .filter((l) => !l.startsWith("target search phrase:"));
        expect(hits, `"${phrase}" in ${name}`).toEqual([]);
      }
    });
  }

  it("shows no guidance or rule sections when there are none", () => {
    expect(writerSystem).not.toContain("## Editorial guidelines");
    expect(writerSystem).not.toContain("## Style guide");
    expect(editorSystem).not.toContain("## Editorial guidelines");
    expect(editorSystem).not.toContain("## Style guide");
    expect(`${writerSystem}${draftUser}${revisionUser}`.toLowerCase()).not.toContain("playbook");
    expect(specialistUser).toContain("## Playbook rules\nNone: the playbook has no rules");
    expect(editorUser).toContain("## Playbook rules\nNone: the playbook has no rules for this.");
  });

  it("the writer system prompt carries the HTML contract and the untrusted-content rules", () => {
    expect(writerSystem).toContain("No h1");
    expect(writerSystem).toContain(UNTRUSTED_CONTENT_RULES);
    expect(editorSystem).toContain(UNTRUSTED_CONTENT_RULES);
  });

  it("lets the writer write from its own knowledge instead of tying claims to the sources", () => {
    const text = `${writerSystem}\n${draftUser}`.toLowerCase();
    for (const phrase of [
      "only state",
      "only what the sources",
      "only use the sources",
      "only the verified sources",
      "only from the sources",
      "supported by the sources",
      "supported by a source",
      "every claim",
      "each claim",
      "link a fact",
      "cite a source for",
      "do not use your own knowledge",
      "not in the sources",
    ]) {
      expect(text, phrase).not.toContain(phrase);
    }
    expect(writerSystem).toContain("from your own knowledge");
    expect(writerSystem).toContain("demonstrably wrong");
    expect(draftUser).not.toContain("## Sources");
  });

  it("gives web search a purpose, and only when the call has it", () => {
    const input = { article, existingPost: null, sitePages: [], exemplars: [] };
    expect(draftUser).toContain("Web search is not available");
    expect(draftUserPrompt(input, 3)).toContain("the pages that rank for the target search phrase");
    expect(draftUserPrompt(input, 3)).toContain("not for collecting sources to quote");
  });

  it("says what the notes are, and leaves how to use them to the guidelines", () => {
    const input = { existingPost: null, sitePages: [], exemplars: [] };
    const text = draftUserPrompt({ ...input, article: { ...article, writerNotes: "I tried it." } });
    expect(text).toContain("The experience and opinions in these notes are real.");
    expect(text).not.toContain("most valuable");
    expect(GUIDELINES.text).toContain("the most valuable material");
  });

  it("keeps the writer's instructions short: the brief and the rules carry the rest", () => {
    // The role framing and the output contract, without site, guidance or rules.
    expect(writerSystem.length).toBeLessThan(3000);
    expect(draftUser.length).toBeLessThan(1000);
    expect(specialistSystem.length).toBeLessThan(3500);
    expect(editorSystem.length).toBeLessThan(5500);
  });
});
