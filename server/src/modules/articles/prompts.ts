import { LENGTH_TOLERANCE, type MetaField, type SeoRequest } from "@scp/shared/articles";
import type { Rule } from "@scp/shared/playbook";
import { UNTRUSTED_CONTENT_RULES, wrapUntrusted } from "../../lib/untrusted.js";

/**
 * Every prompt the writer, the SEO specialist, the AI editor and the rewriter send. They describe
 * roles, inputs and the technical output contract only. How to write comes from data: the SEO
 * playbook rules, the site's editorial guidelines and its style guide. Text from outside the app
 * (web pages, WordPress content, search data, uploaded files) is wrapped with `wrapUntrusted`;
 * every system prompt that may see it carries `UNTRUSTED_CONTENT_RULES`.
 */

export type SiteBrief = {
  siteName: string;
  siteUrl: string;
  audience: string;
  language: string;
  direction: "ltr" | "rtl";
  topicsToAvoid: string[];
  cta: { text: string; url: string } | null;
};

export type ArticleBrief = {
  title: string;
  targetKeyword: string;
  secondaryKeywords: string[];
  kind: "new" | "refresh";
  angle: string;
  intent: string;
  /** A length the person asked for, in words. */
  requestedWords: number | null;
  /** Notes the person wrote for the writer, or null. */
  writerNotes?: string | null;
};

/** The site's own guidance documents, as text. Each may be "". */
export type Guidance = {
  /** The site's editorial guidelines (a setting). */
  guidelines: string;
  /** The style guide: voice profile, brand brief, style notes. */
  styleGuide: string;
  /** The site's voice requirements, rendered from the voice attributes. */
  voice?: string;
};

/** Language name in English for prompts, with the tag, for example "German (de)". */
export function languageLabel(tag: string): string {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(tag);
    return name && name !== tag ? `${name} (${tag})` : tag;
  } catch {
    return tag;
  }
}

function q(s: string): string {
  return JSON.stringify(s);
}

function siteLines(site: SiteBrief): string {
  const lines = [
    `Site: ${site.siteName || "(no name set)"}${site.siteUrl ? ` (${site.siteUrl})` : ""}`,
    `Readers: ${site.audience || "(no audience description set)"}`,
    `Language: ${languageLabel(site.language)}, ${site.direction === "rtl" ? "right-to-left" : "left-to-right"}. The site sets the text direction.`,
  ];
  if (site.topicsToAvoid.length > 0) {
    lines.push(`Topics the site does not cover: ${site.topicsToAvoid.join("; ")}`);
  }
  if (site.cta) lines.push(`Site call to action: ${q(site.cta.text)} at ${site.cta.url}`);
  return lines.join("\n");
}

/** The length as a budget: the requested words and how far over is still fine. */
export function lengthBudgetLine(words: number): string {
  return `Length: about ${words} words. Treat this as a budget: up to ${Math.round(LENGTH_TOLERANCE * 100)}% over is fine, more is not.`;
}

function articleLines(a: ArticleBrief): string {
  const lines = [
    `Title: ${q(a.title)}`,
    `Target search phrase: ${a.targetKeyword ? q(a.targetKeyword) : "(none given)"}`,
  ];
  if (a.secondaryKeywords.length > 0) {
    lines.push(`Related search phrases: ${a.secondaryKeywords.map(q).join(", ")}`);
  }
  if (a.intent) lines.push(`Search intent: ${a.intent}`);
  if (a.angle) lines.push(`Angle: ${a.angle}`);
  lines.push(a.requestedWords ? lengthBudgetLine(a.requestedWords) : "Length: not set");
  lines.push(
    a.kind === "refresh" ? "Kind: refresh of a post already on the site" : "Kind: new article",
  );
  return lines.join("\n");
}

function guidanceParts(g: Guidance): string[] {
  const parts: string[] = [];
  const voice = g.voice?.trim();
  if (voice) parts.push(`## Voice requirements\n${voice}`);
  if (g.guidelines.trim()) parts.push(`## Editorial guidelines\n${g.guidelines.trim()}`);
  if (g.styleGuide.trim()) parts.push(`## Style guide\n${g.styleGuide.trim()}`);
  return parts;
}

/** The person's own notes. Written by a signed-in user, so not wrapped, but delimited. */
function notesPart(a: Pick<ArticleBrief, "writerNotes">): string | null {
  const notes = a.writerNotes?.trim();
  return notes
    ? `## Notes from the person who requested the article\n<notes>\n${notes}\n</notes>`
    : null;
}

/** Rules as the SEO specialist and the AI editor read them: key, tier and the advice, nothing more. */
export function compactRules(
  rules: readonly Pick<Rule, "key" | "tier" | "title" | "body">[],
): string {
  return rules.map((r) => `- [${r.key}] (${r.tier ?? "should"}) ${r.title}. ${r.body}`).join("\n");
}

function rulesPart(heading: string, rulesText: string): string {
  return `## ${heading}\n${
    rulesText
      ? `Each rule has a tier, by how much it matters.\n${rulesText}`
      : "None: the playbook has no rules for this."
  }`;
}

function sectionsText(sections: readonly { key: string; html: string }[]): string {
  return sections.map((s) => `<section key="${s.key}">\n${s.html}\n</section>`).join("\n");
}

/** The HTML the app accepts. Anything else is removed when the article is stored. */
const ALLOWED_TAGS =
  'h2, h3, h4, p, ul, ol, li, blockquote, strong, em, a (href only; the app adds rel="noopener" itself), table, thead, tbody, tr, th, td';
const ALLOWED_HTML = `${ALLOWED_TAGS}, and for a refresh the images of the existing post as the request states`;
const HTML_CONTRACT = `html is the article body as an HTML fragment using only ${ALLOWED_HTML}. The site's theme shows the title as the page's h1, so the body starts below it (No h1). New images are placed by the app. No styles, classes, scripts, Markdown or code fences.`;

/** A voice example as the writer reads it. Reference texts come from outside the site. */
export type ExemplarText = {
  kind: "site_post" | "reference_text" | "app_article";
  title: string;
  url: string | null;
  /** What to take from it, in the person's words ("" when none). */
  note: string;
  text: string;
};

/** The voice examples, wrapped (they come from WordPress or from outside the site). */
export function exemplarsBlock(exemplars: readonly ExemplarText[]): string | null {
  if (exemplars.length === 0) return null;
  const own = exemplars.filter((e) => e.kind !== "reference_text");
  const refs = exemplars.filter((e) => e.kind === "reference_text");
  const parts: string[] = [];
  if (own.length > 0) {
    parts.push(
      `Posts from this site, to show its voice. What they say about the site's own experience is real. Use it only as the post tells it, and never invent any.\n\n${own
        .map((e, i) =>
          wrapUntrusted(
            `site post ${i + 1}`,
            `${e.url ? `URL: ${e.url}\n` : ""}Title: ${e.title}\n\n${e.text}`,
          ),
        )
        .join("\n\n")}`,
    );
  }
  if (refs.length > 0) {
    parts.push(
      `Reference texts the site chose as examples of the voice it wants. They may come from other publications: take only their voice, never their content.\n\n${refs
        .map((e, i) =>
          wrapUntrusted(
            `reference text ${i + 1}`,
            `Label: ${e.title}${e.note ? `\nWhat to take from it: ${e.note}` : ""}\n\n${e.text}`,
          ),
        )
        .join("\n\n")}`,
    );
  }
  return `## How the site writes\n${parts.join("\n\n")}`;
}

/** The site's own posts as the editor reads them: its real published experience. */
export function sitePostsBlock(posts: readonly ExemplarText[]): string | null {
  const own = posts.filter((e) => e.kind !== "reference_text");
  if (own.length === 0) return null;
  return `## The site's own published posts\nThe writer saw these as voice examples. What they say about the site's own experience is real.\n${own
    .map((e, i) =>
      wrapUntrusted(
        `site post ${i + 1}`,
        `${e.url ? `URL: ${e.url}\n` : ""}Title: ${e.title}\n\n${e.text}`,
      ),
    )
    .join("\n\n")}`;
}

export type ExistingPost = {
  title: string;
  url: string;
  html: string;
  /** Only the first part of a very long post is in `html`. */
  cut: boolean;
} | null;

function existingPostBlock(e: ExistingPost): string | null {
  if (!e) return null;
  return `## The existing post to refresh\n${wrapUntrusted("existing post", `URL: ${e.url}\nTitle: ${e.title}\n\n${e.html}`)}
This is the HTML of the published post${e.cut ? ", which is longer: only its first part is shown" : ""}. The new version replaces the whole post.
Images: the HTML you return may also contain the img elements of this post, with their figure and figcaption, copied unchanged. A program removes every other img. An img you leave out of the HTML, or of the replace text of an edit, is not in the new version.`;
}

function sitePagesBlock(pages: readonly { url: string; title: string }[]): string | null {
  if (pages.length === 0) return null;
  return `## Site pages you may link\n${wrapUntrusted(
    "site posts",
    pages.map((p) => `- ${p.url} | ${p.title}`).join("\n"),
  )}`;
}

// ---- writer ----

/**
 * The writer's system prompt: a short framing, the site, its guidance and the output contract.
 * It changes only with the site's settings, so providers can cache it.
 */
export function writerSystemPrompt(site: SiteBrief, g: Guidance): string {
  return [
    `You are the staff writer of the site below. Write an article its readers will be glad they found. Write it from your own knowledge, the notes in the request and the site's experience. Do not state anything that is demonstrably wrong.

The editorial guidelines and style guide say how the site wants articles written. They serve the reader, and the reader should never notice them. After you, an SEO specialist may ask you for changes, an editor checks and repairs the article, and a person reviews it before it is published.

## The site
${siteLines(site)}`,
    ...guidanceParts(g),
    `## What to return
- meta_title (the title shown in search results), meta_description, slug (lowercase words joined by hyphens; letters of non-Latin scripts kept as they are), excerpt (for listing pages).
- ${HTML_CONTRACT}
- sources_list: when the article should end with a list of the pages it draws on, its heading in the article's language and the items (title and URL). The app adds it below the body as the last section, so leave it out of html. null for no list.
- note: an optional note to the editor, "" for none. For example a claim you are unsure of.
Links: every URL you write must come from this request or from a search you ran in this call. Never write a URL from memory. A program opens the links to other sites and removes the ones that do not exist.`,
    `## Text from outside this application\n${UNTRUSTED_CONTENT_RULES}`,
  ].join("\n\n");
}

export type WriterPromptInput = {
  article: ArticleBrief;
  existingPost: ExistingPost;
  /** Synced posts of the site that may be linked. */
  sitePages: readonly { url: string; title: string }[];
  exemplars: readonly ExemplarText[];
};

/** Whether the writer's call can search, how much, and what for. */
export function searchLine(searches: number): string {
  if (searches <= 0) return "Web search is not available in this call.";
  return `Web search is available in this call: up to ${searches} search${searches === 1 ? "" : "es"}. Use it for two things. First, look at the pages that rank for the target search phrase now: what they cover, and what they leave out or get wrong. Second, check facts that change over time. It is not for collecting sources to quote.`;
}

/** What the writer works from, in the draft request and again in the revision request. */
function writerInputs(d: WriterPromptInput): (string | null)[] {
  const notes = notesPart(d.article);
  return [
    exemplarsBlock(d.exemplars),
    `## Brief\n${articleLines(d.article)}`,
    notes &&
      `${notes}\nThe experience and opinions in these notes are real. Never invent any beyond them.`,
    existingPostBlock(d.existingPost),
    sitePagesBlock(d.sitePages),
  ];
}

export function draftUserPrompt(d: WriterPromptInput, searches = 0): string {
  return [...writerInputs(d), searchLine(searches), "Write the article."]
    .filter((x) => x !== null)
    .join("\n\n");
}

// ---- SEO specialist ----

/** Most changes the specialist may ask for. */
export const MAX_SEO_REQUESTS = 6;

export function specialistSystemPrompt(site: SiteBrief, g: Guidance): string {
  return [
    `You are the SEO specialist of the site below. A staff writer hands you a finished draft. They wrote it for its readers, knowing the search phrases and the brief but not the SEO playbook. You decide what has to change for the article to be found in search engines and cited in AI answers, and ask the writer for it. The writer makes the changes in their own words; an editor then checks facts, language and length.

First look at what ranks for the target search phrase now, when this call has web search: what searchers get there, which of their questions the draft leaves open, and what the draft has that those pages lack. Then read the draft against the playbook. The rules are advice to weigh, not a checklist: a rule the article serves in its own way is met.

Ask only for changes that make a real difference to whether searchers find the article and get their answer there. At most ${MAX_SEO_REQUESTS} requests, the most valuable first. Fewer is better, and none is right for a draft that already does its job.

In each request name the place, say what is missing there and what the change should achieve, and leave the wording to the writer. Respect the site's guidelines and style guide below. The length in the brief is a budget: when you ask for something new, say what can go. The SEO title, the meta description and the slug are yours to check too. Leave facts, sources, style and grammar to the editor.

## What to return
- assessment: two or three sentences for the person: would this article satisfy the searcher, and what holds it back.
- requests: each with where (the section key or the field), problem, change (what it should achieve), rule_keys (every playbook rule the change puts right, or an empty list) and impact (high or medium). An empty list for none.
- for_person: what would help most but only the site's owner can supply. At most three, or none.
- rules_missed: every playbook rule the draft misses, also where it is not worth a request, each with rule_key and reason. rules_not_applicable: the keys of the rules that do not apply to it.
Write in English.

## The site
${siteLines(site)}`,
    ...guidanceParts(g),
    `## Text from outside this application\n${UNTRUSTED_CONTENT_RULES}`,
  ].join("\n\n");
}

type DraftText = {
  meta: { title: string } & Record<MetaField, string>;
  sections: readonly { key: string; html: string }[];
};

function draftText({ meta: m, sections }: DraftText): string {
  return wrapUntrusted(
    "draft",
    `Title: ${m.title}\nSEO title: ${m.meta_title}\nMeta description: ${m.meta_description}\nSlug: ${m.slug}\nExcerpt: ${m.excerpt}\n\n${sectionsText(sections)}`,
  );
}

/** A refresh updates a published post, whose address does not change. */
function fixedSlugLine(a: ArticleBrief): string | null {
  return a.kind === "refresh" ? "The post is already published, so its slug stays as it is." : null;
}

export type SpecialistPromptInput = DraftText & {
  article: ArticleBrief;
  rulesText: string;
  words: number;
  searches: number;
};

export function specialistUserPrompt(p: SpecialistPromptInput): string {
  return [
    `## Brief\n${articleLines(p.article)}`,
    notesPart(p.article),
    rulesPart("Playbook rules", p.rulesText),
    fixedSlugLine(p.article),
    `## The draft\nWords: ${p.words}, counted by a program.\n${draftText(p)}`,
    p.searches > 0
      ? `Web search is available in this call: up to ${p.searches} search${p.searches === 1 ? "" : "es"}.`
      : "Web search is not available in this call.",
  ]
    .filter((x) => x !== null)
    .join("\n\n");
}

/** The specialist's requests, put to the writer once. */
export function revisionUserPrompt(
  p: DraftText & {
    writer: WriterPromptInput;
    words: number;
    requests: readonly Pick<SeoRequest, "where" | "problem" | "change" | "impact">[];
  },
): string {
  return [
    ...writerInputs(p.writer),
    `## Your article as it stands\nYou wrote it from the material above. Words: ${p.words}, counted by a program. It is wrapped because it draws on outside material; it is yours to change.\n${draftText(p)}`,
    `## What the SEO specialist asks for\n${p.requests
      .map(
        (r, i) =>
          `${i + 1}. (${r.impact}) ${r.where}\n   Problem: ${r.problem}\n   Change: ${r.change}`,
      )
      .join("\n")}`,
    fixedSlugLine(p.writer.article),
    `Work the changes in as if you had written the article that way from the start: rework the sentences around a change so that no seam shows, and keep what is already good. If a request would make the article worse for its reader, do the part that does not, or decline it and say why. Keep to the length budget: when something comes in, something weaker goes out.

This time return only the changes, not the whole article:
- edits: each with section_key (from the keys above), find (exact text copied from that section's HTML, long enough to occur only once in it; "" replaces the whole section, heading included), replace (the new HTML, "" to delete) and request (its number). A program applies them in order, by exact match. To add a section, put it after the end of an existing one. Allowed HTML: ${ALLOWED_HTML}. A new link must come from this request.
- meta_edits: changes to meta_title, meta_description, slug or excerpt, each with field, value and request.
- answers: for every request its number, status (done, adapted or declined) and a short note in English.`,
  ]
    .filter((x) => x !== null)
    .join("\n\n");
}

// ---- AI editor ----

export function editorSystemPrompt(site: SiteBrief, g: Guidance, notEnforced: string): string {
  const parts = [
    `You are the senior editor of the site below. A staff writer hands you an article. You check it and repair it in one pass; after you, a person reviews it before it is published. Ask, in this order:
1. Does it deliver what its title promises, and answer what the reader searched for?
2. Are its risky claims right? These are the specific ones: figures, dates, names, quotations, studies, first-hand claims, and anything about health, safety, law or money. Check them against the cited pages in the request and what you know, and use web search, when this call has it, for what those leave open. A first-hand claim ("we tried") is true only when the site's own posts or the person's notes say so.
3. Does it follow the playbook rules? They serve the reader: a rule set aside for a good reason is not missed.
4. Does it read like something a knowledgeable person wrote for a reader, or like a text assembled to satisfy rules and sources? Repair the second kind wherever you find it, also where a rule or a source is the cause.

Repair by editing passages, in the writer's voice. Leave alone what is good: a sound article needs few edits or none. Correct or remove a claim that is wrong. A claim you could not settle may stay, reported as not_found.

The measurements in the request are counted by a program and are exact. The app places new images.

## What to return
- summary: two or three sentences for the person, starting with whether the article delivers its title.
- edits: each with section_key (from the keys in the request); find (exact text copied from that section's HTML, long enough to occur only once in it; "" replaces the whole section, heading included); replace (the new HTML, "" to delete); reason_kind (rule, claim, voice, promise, length or link); rule_key (the rule, or null); reason (one sentence). A program applies them in order, by exact match. Allowed HTML: ${ALLOWED_HTML}. A new link must come from this request or from a search you ran in this call.
- meta_edits: changes to meta_title, meta_description, slug or excerpt, each with field, value and reason.
- claims: the risky claims only, the most important first, up to 20. claim (as the draft states it, a short quote); section_key; kind (figure, date, name, quotation, study, health, safety, law, money, first_hand or other); status (supported, contradicted or not_found); source_url (the page that says so, or null); checked_against (writer_source for a cited page in the request, site_post, person_notes, search or none); note (what the page says, or where you looked).
- notes_for_person: what only the person can decide or add, each with section_key (or null), quote (or ""), note and rule_key (or null).
- rules_missed: the rules the article still misses after your edits, each with rule_key and reason. rules_not_applicable: the keys of the rules that do not apply to it.
- needs_person: null, or one sentence when the article has a problem that edits cannot repair, such as not delivering its title.
Write in English, and the article's text in its own language.

## The site
${siteLines(site)}`,
    ...guidanceParts(g),
  ];
  if (notEnforced.trim()) {
    parts.push(
      `## Beliefs the playbook research found unsupported\nThese are not reasons for an edit:\n${notEnforced.trim()}`,
    );
  }
  parts.push(`## Text from outside this application\n${UNTRUSTED_CONTENT_RULES}`);
  return parts.join("\n\n");
}

export type EditorPromptInput = DraftText & {
  article: ArticleBrief;
  /** The rules the editor checks, all tiers (`compactRules`), or "". */
  rulesText: string;
  existingPost: ExistingPost;
  /** The site's own posts the writer saw (not reference texts). */
  sitePosts: readonly ExemplarText[];
  writerNote: string;
  /** What the SEO specialist asked for and the writer changed. */
  seoChanges: readonly Pick<SeoRequest, "where" | "problem" | "change">[];
  /** Pages the draft cites, with the passages closest to its text ("" when there is none). */
  pages: readonly { url: string; title: string; text: string }[];
  brokenLinks: readonly { url: string; reason: string; removed: boolean }[];
  measurements: string;
  searches: number;
};

export function editorUserPrompt(p: EditorPromptInput): string {
  const note = p.writerNote.trim();
  return [
    `## Brief\n${articleLines(p.article)}`,
    notesPart(p.article),
    existingPostBlock(p.existingPost),
    rulesPart("Playbook rules", p.rulesText),
    sitePostsBlock(p.sitePosts),
    p.pages.length > 0
      ? `## Pages the article cites\nThe passages closest to the article's text.\n${p.pages
          .map((x, i) =>
            wrapUntrusted(
              `cited page ${i + 1}`,
              `URL: ${x.url}\nTitle: ${x.title}\n\n${x.text || "(The page loads. Its text is not available.)"}`,
            ),
          )
          .join("\n\n")}`
      : null,
    p.brokenLinks.length > 0
      ? `## Links that did not load\n${p.brokenLinks
          .map(
            (l) =>
              `- ${l.url} (${l.reason}): ${l.removed ? "the app removes this link" : "it stays, since the site may only refuse programs"}`,
          )
          .join("\n")}`
      : null,
    `## The writer's note\n${note ? wrapUntrusted("writer note", note) : "(none)"}`,
    p.seoChanges.length > 0
      ? `## What was changed for search\nThe site's SEO specialist read the article against the playbook's other rules, and the writer changed it for the reasons below. Keep what these changes achieve. Smooth a passage that reads as inserted.\n${wrapUntrusted(
          "seo changes",
          p.seoChanges
            .map((r, i) => `${i + 1}. ${r.where}: ${r.problem} Wanted: ${r.change}`)
            .join("\n"),
        )}`
      : null,
    `## Measurements\n${p.measurements}`,
    `## The article\n${draftText(p)}`,
    `${p.searches > 0 ? `Web search is available in this call: up to ${p.searches} search${p.searches === 1 ? "" : "es"}, for risky claims the cited pages do not settle.` : "Web search is not available in this call."}\n\nEdit the article. It is wrapped because it draws on outside material; it is yours to change.`,
  ]
    .filter((x) => x !== null)
    .join("\n\n");
}

// ---- rewrite: one section at a time, on a person's request ----

export function rewriteSystemPrompt(site: SiteBrief, g: Guidance, rulesText: string): string {
  const parts = [
    `You are the staff writer for the site below. A person asked for a change to one section of an article. You rewrite that section. Your version is shown to them next to the original, and they decide whether to take it.

Do what the request asks and keep the rest of the section as it is. If they quoted a passage, change only that passage.

## The site
${siteLines(site)}`,
    ...guidanceParts(g),
  ];
  if (rulesText) parts.push(rulesPart("Playbook rules", rulesText));
  parts.push(
    `## Output contract
Reply with exactly two parts and nothing else:
<rewrite>
the complete new HTML of the section, including its heading element if it has one
</rewrite>
<summary>one sentence, in English, saying what you changed</summary>

Allowed HTML: ${ALLOWED_TAGS}, and the img, figure and figcaption elements the section already has, copied unchanged. A program removes every other img. No h1, styles, scripts or Markdown. Keep the section's heading level. Links to URLs that already appear in the article are known to work; any other link is checked and reported.`,
    `## Text from outside this application\n${UNTRUSTED_CONTENT_RULES}`,
  );
  return parts.join("\n\n");
}

export function rewriteUserPrompt(p: {
  articleHtml: string;
  sectionKey: string;
  sectionHtml: string;
  instructions: { instruction: string; quote: string | null }[];
  generalInstruction: string | null;
  language: string;
  /** The article's brief (search phrases, intent), when known. */
  article?: ArticleBrief;
}): string {
  const asks = p.instructions
    .map(
      (x, i) =>
        `${i + 1}. ${x.instruction}${x.quote ? `\n   Change only this passage: ${q(x.quote)}` : ""}`,
    )
    .join("\n");
  return `${p.article ? `## Brief\n${articleLines(p.article)}\n\n` : ""}The whole article, for context only. Do not change or return it:
${wrapUntrusted("article", p.articleHtml)}

The section to rewrite (key "${p.sectionKey}"):
${wrapUntrusted("section", p.sectionHtml)}

The request:
${asks}${p.generalInstruction ? `\n\nThe general note for the whole article, which applies here too: ${p.generalInstruction}` : ""}

Write in ${languageLabel(p.language)}. Reply in the <rewrite> and <summary> format.`;
}

/** Decides which sections a general instruction applies to. */
export function rewritePlanSystemPrompt(): string {
  return `You are an editor's assistant. The editor gave one instruction for a whole article. Decide which sections must change to carry it out, and say for each what to change. Sections that do not need to change must not be listed. Use the section keys exactly as given. If no section needs to change, return an empty list.`;
}

export function rewritePlanUserPrompt(p: {
  instruction: string;
  sections: { key: string; html: string }[];
}): string {
  return `Instruction: ${p.instruction}

The article, by section:
${sectionsText(p.sections)}`;
}
