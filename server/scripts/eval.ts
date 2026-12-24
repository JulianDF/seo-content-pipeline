/**
 * Evaluation set for prompts, models and the playbook. Writes drafts for invented cases with
 * the writer's own prompts, runs the SEO step and the AI editor on them as in the app, then scores the edited
 * articles: measurements computed by code (length against the target, links, headings), what the
 * editor changed and reported, and a judgment by the review-role model of the article and of the
 * editing. Nothing here is a pass/fail gate on the playbook: the playbook is advice, and the
 * scores say how the articles read. See evals/README.md.
 *
 * Run: npm run eval -- [--cases a,b] [--provider fake] [--label name] [--out dir] [--reps 2]
 *        [--compare file.json] [--rules file.json] [--writing-as review]
 * A real run needs DATABASE_URL (a scratch database `scp_eval_*` is created on that server and
 * dropped afterwards) and the provider keys in the environment.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ModelRole } from "@scp/shared";
import type {
  AppliedEdit,
  FactCheckClaim,
  PersonNote,
  RuleAssessment,
  SeoReport,
} from "@scp/shared/articles";
import type { Measurements } from "@scp/shared/measurements";
import { type Rule, ruleFieldsSchema } from "@scp/shared/playbook";
import pg from "pg";
import { pino } from "pino";
import { z } from "zod";
import { getSiteId } from "../src/auth/site.js";
import { parseConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { ensureDefaultSite } from "../src/db/ensure-site.js";
import { runMigrations } from "../src/db/migrate.js";
import { sanitizeArticleHtml, splitSections, withoutAppRel } from "../src/lib/html.js";
import { UNTRUSTED_CONTENT_RULES, wrapUntrusted } from "../src/lib/untrusted.js";
import { TruncatedOutputError } from "../src/llm/errors.js";
import { createFakeAdapter, type FakeRequest } from "../src/llm/providers/fake.js";
import { describeRoles, setRole } from "../src/llm/roles.js";
import type { AdapterMap, Llm, Usage } from "../src/llm/types.js";
import { applyEdits, claimsOf, editorOutputSchema } from "../src/modules/articles/edits.js";
import { measureArticle, renderMeasurements } from "../src/modules/articles/measure.js";
import {
  type ArticleBrief,
  compactRules,
  draftUserPrompt,
  editorSystemPrompt,
  editorUserPrompt,
  type Guidance,
  type SiteBrief,
  writerSystemPrompt,
} from "../src/modules/articles/prompts.js";
import {
  applyRevision,
  askRevision,
  askSpecialist,
  readSpecialist,
  settleRules,
} from "../src/modules/articles/seo.js";
import { wordCountOf } from "../src/modules/articles/service.js";
import { renderSourcesList } from "../src/modules/articles/sources-list.js";
import {
  cleanModelHtml,
  draftTokenCap,
  EDITOR_MAX_OUTPUT_TOKENS,
  notEnforcedText,
  routeRules,
  writerOutputSchema,
} from "../src/modules/articles/writer.js";
import { createAppContext } from "../src/modules/context.js";
import { getActiveRules, getCurrentVersion } from "../src/modules/playbook/store.js";
import { textDirection } from "../src/modules/site/profile.js";
import type { AppContext } from "../src/modules/types.js";
import { renderVoiceRequirements, voiceAttributesSchema } from "../src/modules/voice/attributes.js";
import { getSetting } from "../src/settings/store.js";

const here = dirname(fileURLToPath(import.meta.url));
export const EVALS_DIR = resolve(here, "../../evals");

// ---- Cases ----

export const evalCaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1).max(300),
  target_keyword: z.string().min(1).max(200),
  secondary_keywords: z.array(z.string().max(200)).max(20).default([]),
  intent: z.string().max(100),
  language: z.string().min(2).max(35),
  target_words: z.number().int().min(200).max(5000),
  site: z.object({
    name: z.string().max(200),
    url: z.url(),
    audience: z.string().max(1000),
    voice: z.string().max(2000).default(""),
    /** The voice profile's checkable attributes, given to the writer as requirements. */
    voice_attributes: voiceAttributesSchema.optional(),
    /** Posts on the site, for internal links and for links the writer notes ask for. */
    posts: z
      .array(z.object({ url: z.url(), title: z.string().min(1).max(300) }))
      .max(20)
      .default([]),
  }),
  /** Notes from the editor for the writer. Scored as requested elements. */
  writer_notes: z.string().max(2000).optional(),
  sources: z
    .array(z.object({ url: z.url(), title: z.string().max(300), excerpt: z.string().max(3000) }))
    .min(1)
    .max(8),
});
export type EvalCase = z.infer<typeof evalCaseSchema>;

export async function loadCases(dir: string, ids?: readonly string[]): Promise<EvalCase[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  const cases: EvalCase[] = [];
  for (const f of files) {
    const parsed = evalCaseSchema.safeParse(JSON.parse(await readFile(join(dir, f), "utf8")));
    if (!parsed.success) {
      throw new Error(
        `Case ${f} is not valid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      );
    }
    cases.push(parsed.data);
  }
  if (!ids || ids.length === 0) return cases;
  const missing = ids.filter((id) => !cases.some((c) => c.id === id));
  if (missing.length > 0) throw new Error(`Unknown case: ${missing.join(", ")}`);
  return cases.filter((c) => ids.includes(c.id));
}

// ---- Scoring ----

const score = z.object({ score: z.number(), reason: z.string() });
export const rubricSchema = z.object({
  /** Would a reader with the brief's search intent be helped by it. */
  usefulness: score,
  /** Is anything in it demonstrably wrong or invented. */
  accuracy: score,
  /** Does it deliver what its title promises. */
  delivers_title: score,
  /** Is it a pleasure to read: an angle, concrete examples, not a digest of sources. */
  engagement: score,
  /** Does it sound like the site's voice. */
  voice: score,
  /** Does it fit the brief: topic, angle, audience and any notes from the editor. */
  brief_fit: score,
  /** True when the article mostly reports what sources say instead of explaining. */
  reads_as_digest: z.boolean(),
  /** Were the editor's edits and notes sound. */
  editor_soundness: score,
  /** Claims that are wrong, invented or doubtful. */
  doubtful_claims: z.array(z.string()),
});
export type Rubric = z.infer<typeof rubricSchema>;
export const RUBRIC_KEYS = [
  "usefulness",
  "accuracy",
  "delivers_title",
  "engagement",
  "voice",
  "brief_fit",
] as const;

export function clampRubric(r: Rubric): Rubric {
  const c = (s: { score: number; reason: string }) => ({
    score: Math.min(5, Math.max(1, Math.round(s.score))),
    reason: s.reason.trim().slice(0, 400),
  });
  return {
    usefulness: c(r.usefulness),
    accuracy: c(r.accuracy),
    delivers_title: c(r.delivers_title),
    engagement: c(r.engagement),
    voice: c(r.voice),
    brief_fit: c(r.brief_fit),
    reads_as_digest: r.reads_as_digest,
    editor_soundness: c(r.editor_soundness),
    doubtful_claims: r.doubtful_claims.slice(0, 5).map((s) => s.slice(0, 300)),
  };
}

const JUDGE_SYSTEM = `You are a senior editor judging an AI-written blog article after an AI editor edited it. The site publishes helpful, entertaining articles for people who arrive from search. You receive the brief, the site's audience and voice, the playbook rules with their tiers, background notes on the subject, the edited article, the writer's note and what the AI editor changed and reported.

Judge the article as a reader and as an editor would. The writer wrote from its own knowledge. The playbook rules are advice: a sound departure from a rule is not a fault.

Score each criterion from 1 (poor) to 5 (excellent), with a one-sentence reason:
- usefulness: would a reader with the brief's search intent get what they came for, and be able to act on it?
- accuracy: is anything in it demonstrably wrong, or invented (a quotation, statistic, study, person or experience that is not real)? 5 means nothing wrong or invented that you can see.
- delivers_title: does it deliver what its title promises, or does it hedge, apologise for missing information or answer a different question?
- engagement: is it a pleasure to read: a clear angle, concrete examples, rhythm, a reason to keep reading? Mark it down when it reads as a digest of sources, as a text assembled to satisfy rules, or narrates its own making.
- voice: does it sound like the site's voice described in the request?
- brief_fit: does it fit the brief: topic, angle, audience and any notes from the editor?
- reads_as_digest: true when the article mostly reports what sources say instead of explaining the subject.
- editor_soundness: did the editor's edits make the article better, did they leave alone what was good, and did it catch what mattered most?

List up to 5 doubtful claims (wrong, invented or risky), each quoted or closely paraphrased from the article. Use an empty list when there are none.
Be consistent: the same article should get the same scores.

${UNTRUSTED_CONTENT_RULES}`;

type Editing = {
  rulesText: string;
  writerNote: string;
  summary: string;
  edits: readonly AppliedEdit[];
  notes: readonly PersonNote[];
  claims: readonly FactCheckClaim[];
  missed: readonly { rule_key: string; reason: string }[];
};

function judgeUserPrompt(c: EvalCase, html: string, v: Editing): string {
  const sources = c.sources
    .map(
      (s, i) =>
        `[S${i + 1}] ${wrapUntrusted(`source S${i + 1}`, `URL: ${s.url}\nTitle: ${s.title}\n\n${s.excerpt}`)}`,
    )
    .join("\n\n");
  const lines = (xs: readonly string[]) => xs.map((x) => `- ${x}`).join("\n") || "(none)";
  const report = [
    `Summary: ${v.summary || "(none)"}`,
    `Edits:\n${lines(v.edits.map((e) => `${e.field ?? `section "${e.section_key}"`}, ${e.reason_kind}: ${e.reason}\n  Before: ${e.before || "(nothing)"}\n  After: ${e.after || "(removed)"}`))}`,
    `Claims checked:\n${lines(v.claims.map((f) => `${f.status} (${f.kind}): ${f.claim}${f.note ? ` (${f.note})` : ""}`))}`,
    `Rules still missed:\n${lines(v.missed.map((m) => `${m.rule_key}: ${m.reason}`))}`,
    `Notes for the person:\n${lines(v.notes.map((n) => n.note))}`,
  ].join("\n\n");
  return [
    `## Brief\nTitle: ${c.title}\nTarget search phrase: ${c.target_keyword}\nSearch intent: ${c.intent}\nLanguage: ${c.language}\nTarget length: about ${c.target_words} words.`,
    `## Site\nAudience: ${c.site.audience}\nVoice: ${c.site.voice || "(none set)"}\nVoice attributes:\n${c.site.voice_attributes ? renderVoiceRequirements(c.site.voice_attributes) : "(none set)"}`,
    `## Notes from the editor\n${c.writer_notes ? `${c.writer_notes}\nSite posts the notes may refer to:\n${c.site.posts.map((p) => `- ${p.url} | ${p.title}`).join("\n") || "(none)"}` : "(none)"}`,
    `## Playbook rules\n${v.rulesText || "None."}`,
    `## Background notes on the subject\n${sources}`,
    `## The edited article (HTML)\n${wrapUntrusted("article", html)}`,
    `## The writer's note to the editor\n${wrapUntrusted("writer note", v.writerNote || "(none)")}`,
    `## The AI editor's work\n${wrapUntrusted("editor report", report)}`,
    "Judge the article and the editing as described.",
  ].join("\n\n");
}

// ---- Running ----

export type TokenTally = Record<
  string,
  { calls: number; input: number; output: number; cached: number }
>;

function add(tally: TokenTally, role: ModelRole, u: Usage) {
  const t = tally[role] ?? { calls: 0, input: 0, output: 0, cached: 0 };
  t.calls += 1;
  t.input += u.inputTokens ?? 0;
  t.output += u.outputTokens ?? 0;
  t.cached += u.cachedInputTokens ?? 0;
  tally[role] = t;
}

export type RunMetrics = {
  editor_verdict: "approve" | "revised" | "needs_person";
  /** Edits applied, and edits code could not apply. */
  editor_edits: number;
  editor_unapplied: number;
  /** Notes for the person, without the unapplied edits. */
  editor_notes: number;
  /** Rules the SEO specialist or the editor says the article still misses. */
  rules_missed: number;
  words: number;
  /** Against the case's requested length. */
  length_ratio: number;
  usefulness: number;
  accuracy: number;
  delivers_title: number;
  engagement: number;
  voice: number;
  brief_fit: number;
  /** The judge found the article mostly reports what sources say. */
  reads_as_digest: boolean;
  /** Claims the editor checked, how many a source contradicted, how many it could not verify. */
  fact_claims: number;
  fact_contradicted: number;
  fact_not_found: number;
  /** Not part of rubric_mean. */
  editor_soundness: number;
  /** External links in the body of the article. */
  external_links: number;
  /** Links in the sources list at the end. */
  sources_list_links: number;
  /** Links the measurements could not show to work (not checked or not a known page). */
  unverified_links: number;
  rubric_mean: number;
  reasons: Record<(typeof RUBRIC_KEYS)[number], string>;
  doubtful_claims: string[];
  /** The measurements of the edited article. */
  measurements: Measurements | null;
  /** The edited article, so a person can read it next to its scores. */
  html: string;
  error?: string;
};

export const NUMERIC_METRICS = [
  "length_ratio",
  "usefulness",
  "accuracy",
  "delivers_title",
  "engagement",
  "voice",
  "brief_fit",
  "editor_soundness",
  "rubric_mean",
] as const;
export type NumericMetric = (typeof NUMERIC_METRICS)[number];
type Numbers = Record<NumericMetric, number | null>;

function siteBrief(c: EvalCase): SiteBrief {
  return {
    siteName: c.site.name,
    siteUrl: c.site.url,
    audience: c.site.audience,
    language: c.language,
    direction: textDirection(c.language),
    topicsToAvoid: [],
    cta: null,
  };
}

function articleBrief(c: EvalCase): ArticleBrief {
  return {
    title: c.title,
    targetKeyword: c.target_keyword,
    secondaryKeywords: c.secondary_keywords,
    kind: "new",
    angle: "",
    intent: c.intent,
    requestedWords: c.target_words,
    writerNotes: c.writer_notes ?? null,
  };
}

/** The site's guidance as the writer gets it: editorial guidelines and the style guide text. */
function guidanceOf(c: EvalCase, guidelines: string): Guidance {
  const parts: string[] = [];
  if (c.site.voice.trim()) parts.push(c.site.voice.trim());
  if (c.site.voice_attributes) {
    parts.push(`## Voice attributes\n${renderVoiceRequirements(c.site.voice_attributes)}`);
  }
  return { guidelines, styleGuide: parts.join("\n\n") };
}

/** What the eval needs from the site's settings: guidelines and the not-enforced list. */
export type EvalSettings = { guidelines: string; notEnforced: string };

/** One draft, one SEO step, one edit and one rubric review for one case. */
export async function runCase(
  llm: Llm,
  c: EvalCase,
  rules: readonly Rule[],
  settings: EvalSettings,
  tally: TokenTally,
): Promise<RunMetrics> {
  const site = siteBrief(c);
  const brief = articleBrief(c);
  const guidance = guidanceOf(c, settings.guidelines);
  const { writerRules, editorRules } = routeRules(rules, brief);
  const sitePages = c.site.posts.map((p) => ({ url: p.url, title: p.title }));

  // The eval runs offline: no web search and no voice examples.
  const writer = { article: brief, existingPost: null, sitePages, exemplars: [] };
  const user = draftUserPrompt(writer);
  let written: z.infer<typeof writerOutputSchema> | null = null;
  for (const retry of [false, true]) {
    try {
      const res = await llm.generateObject({
        role: "writing",
        system: writerSystemPrompt(site, guidance),
        cacheableSystem: true,
        messages: [{ role: "user", content: user }],
        schema: writerOutputSchema,
        schemaName: "article_draft",
        maxOutputTokens: draftTokenCap(c.target_words, c.language, retry),
      });
      add(tally, "writing", res.usage);
      written = res.object;
      break;
    } catch (err) {
      if (err instanceof TruncatedOutputError) continue;
      throw err;
    }
  }
  if (written === null) throw new Error("the draft was cut off twice by the output limit");
  const list =
    written.sources_list && written.sources_list.heading.trim() !== ""
      ? written.sources_list
      : null;
  const listHtml = renderSourcesList(list);
  const first = sanitizeArticleHtml(`${cleanModelHtml(written.html)}${listHtml}`);
  const sourcesHeading = listHtml && list ? list.heading.replaceAll(/\s+/g, " ").trim() : null;
  const firstMeta = {
    meta_title: written.meta_title,
    meta_description: written.meta_description,
    slug: written.slug,
    excerpt: written.excerpt,
  };
  const measure = (html: string, meta: typeof firstMeta) =>
    measureArticle({
      html,
      title: c.title,
      metaTitle: meta.meta_title,
      metaDescription: meta.meta_description,
      slug: meta.slug,
      targetKeyword: c.target_keyword,
      language: c.language,
      revision: 1,
      versionId: null,
      plan: null,
      requestedWords: c.target_words,
      ownUrls: [c.site.url],
      knownPages: sitePages.map((x) => x.url),
      sourcesHeading,
    });
  const sectionsOf = (html: string) =>
    splitSections(html).map((x) => ({ key: x.key, html: withoutAppRel(x.html) }));

  // The SEO step, as in the writing job.
  const caller = { llm, site, guidance };
  const text = {
    meta: { title: c.title, ...firstMeta },
    sections: sectionsOf(first),
    words: measure(first, firstMeta).words,
  };
  let draft = first;
  let draftMeta = firstMeta;
  let seo: SeoReport | null = null;
  let seoRules: RuleAssessment[] = [];
  if (writerRules.length > 0) {
    const asked = await askSpecialist(caller, {
      ...text,
      article: brief,
      rulesText: compactRules(writerRules),
      searches: 0,
    });
    add(tally, "editor", asked.usage);
    const read = readSpecialist(asked.object, writerRules);
    seo = read.seo;
    seoRules = read.rules;
    if (seo.requests.length > 0) {
      const res = await askRevision(
        caller,
        { ...text, writer, requests: seo.requests },
        draftTokenCap(c.target_words, c.language, false),
      );
      add(tally, "writing", res.usage);
      const revised = applyRevision(res.object, seo, {
        html: first,
        meta: firstMeta,
        language: c.language,
      });
      draft = revised.html;
      draftMeta = revised.meta;
      seo = revised.seo;
      seoRules = settleRules(seoRules, seo);
    }
  }
  const sections = sectionsOf(draft);

  // The edit, as in the writing job. The case's background notes stand in for the cited pages.
  const editorRes = await llm.generateObject({
    role: "editor",
    system: editorSystemPrompt(site, guidance, settings.notEnforced),
    cacheableSystem: true,
    messages: [
      {
        role: "user",
        content: editorUserPrompt({
          article: brief,
          rulesText: compactRules(editorRules),
          existingPost: null,
          sitePosts: [],
          writerNote: written.note,
          seoChanges: seo?.requests.filter((r) => r.applied > 0) ?? [],
          pages: c.sources.map((s) => ({ url: s.url, title: s.title, text: s.excerpt })),
          brokenLinks: [],
          measurements: renderMeasurements(measure(draft, draftMeta)),
          meta: { title: c.title, ...draftMeta },
          sections,
          searches: 0,
        }),
      },
    ],
    schema: editorOutputSchema,
    schemaName: "editor_review",
    maxOutputTokens: EDITOR_MAX_OUTPUT_TOKENS,
  });
  add(tally, "editor", editorRes.usage);
  const editor = editorRes.object;
  const edited = applyEdits(editor, { html: draft, meta: draftMeta, language: c.language }, true);
  const html = edited.html;
  const words = wordCountOf(html, c.language);
  const measurements = measure(html, edited.meta);
  const claims = claimsOf(editor.claims, {
    sectionKeys: sections.map((x) => x.key),
    before: draft,
    after: html,
  });

  const missed = [...seoRules.filter((r) => r.result === "missed"), ...editor.rules_missed];
  const rubricRes = await llm.generateObject({
    role: "review",
    system: JUDGE_SYSTEM,
    messages: [
      {
        role: "user",
        content: judgeUserPrompt(c, html, {
          rulesText: compactRules([...writerRules, ...editorRules]),
          writerNote: written.note,
          summary: editor.summary,
          edits: edited.applied,
          notes: [...editor.notes_for_person, ...edited.notes],
          claims,
          missed,
        }),
      },
    ],
    schema: rubricSchema,
    schemaName: "draft_rubric",
    maxOutputTokens: 2500,
  });
  add(tally, "review", rubricRes.usage);
  const r = clampRubric(rubricRes.object);
  const scores = RUBRIC_KEYS.map((k) => r[k].score);
  return {
    editor_verdict: editor.needs_person?.trim()
      ? "needs_person"
      : edited.applied.length > 0
        ? "revised"
        : "approve",
    editor_edits: edited.applied.length,
    editor_unapplied: edited.notes.length,
    editor_notes: editor.notes_for_person.length,
    rules_missed: missed.length,
    words,
    length_ratio: Math.round((words / c.target_words) * 1000) / 1000,
    usefulness: r.usefulness.score,
    accuracy: r.accuracy.score,
    delivers_title: r.delivers_title.score,
    engagement: r.engagement.score,
    voice: r.voice.score,
    brief_fit: r.brief_fit.score,
    reads_as_digest: r.reads_as_digest,
    fact_claims: claims.length,
    fact_contradicted: claims.filter((f) => f.status === "contradicted").length,
    fact_not_found: claims.filter((f) => f.status === "not_found").length,
    editor_soundness: r.editor_soundness.score,
    external_links: measurements.external_links.total,
    sources_list_links: measurements.sources_list.total,
    unverified_links: measurements.unverified_links.length,
    rubric_mean: scores.reduce((a, b) => a + b, 0) / scores.length,
    reasons: Object.fromEntries(RUBRIC_KEYS.map((k) => [k, r[k].reason])) as Record<
      (typeof RUBRIC_KEYS)[number],
      string
    >,
    doubtful_claims: r.doubtful_claims,
    measurements,
    html,
  };
}

/** Mean and spread (max minus min) of each metric over the runs of one configuration. */
export function aggregate(runs: readonly Pick<RunMetrics, NumericMetric | "error">[]): {
  mean: Numbers;
  spread: Numbers | null;
} {
  const ok = runs.filter((r) => !r.error);
  const mean = {} as Numbers;
  const spread = {} as Numbers;
  for (const m of NUMERIC_METRICS) {
    const xs = ok.map((r) => r[m]).filter((x): x is number => x !== null);
    mean[m] = xs.length === 0 ? null : round(xs.reduce((a, b) => a + b, 0) / xs.length);
    spread[m] = xs.length < 2 ? null : round(Math.max(...xs) - Math.min(...xs));
  }
  return { mean, spread: ok.length < 2 ? null : spread };
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export type CaseResult = {
  id: string;
  language: string;
  target_words: number;
  runs: RunMetrics[];
  mean: Numbers;
  spread: Numbers | null;
};

export type EvalResult = {
  label: string;
  created_at: string;
  provider: string;
  models: { role: string; provider: string | null; model: string | null }[];
  playbook: { source: string; rules: number; version: number | null };
  reps: number;
  cases: CaseResult[];
  overall: { mean: Numbers; spread: Numbers | null };
  tokens: TokenTally;
};

/** Averages per-case means; the overall spread is the mean of the per-case spreads. */
export function overallOf(cases: readonly CaseResult[]): { mean: Numbers; spread: Numbers | null } {
  const mean = {} as Numbers;
  const spread = {} as Numbers;
  let anySpread = false;
  for (const m of NUMERIC_METRICS) {
    const xs = cases.map((c) => c.mean[m]).filter((x): x is number => x !== null);
    mean[m] = xs.length === 0 ? null : round(xs.reduce((a, b) => a + b, 0) / xs.length);
    const ss = cases.map((c) => c.spread?.[m]).filter((x): x is number => typeof x === "number");
    spread[m] = ss.length === 0 ? null : round(ss.reduce((a, b) => a + b, 0) / ss.length);
    if (ss.length > 0) anySpread = true;
  }
  return { mean, spread: anySpread ? spread : null };
}

export async function runEval(
  deps: { ctx: AppContext; siteId: string },
  opts: {
    cases: readonly EvalCase[];
    reps: number;
    label: string;
    provider: string;
    rules?: { rules: Rule[]; source: string };
    log?: (line: string) => void;
  },
): Promise<EvalResult> {
  const { ctx, siteId } = deps;
  const llm = ctx.llm({ siteId });
  const tally: TokenTally = {};
  const rules = opts.rules?.rules ?? (await getActiveRules(ctx.db, siteId));
  const settings: EvalSettings = {
    guidelines: (await getSetting(ctx.db, siteId, "editorial_guidelines")).text,
    notEnforced: notEnforcedText(await getSetting(ctx.db, siteId, "playbook_not_enforced")),
  };
  const version = opts.rules ? null : (await getCurrentVersion(ctx.db, siteId)).number;
  const cases: CaseResult[] = [];
  for (const c of opts.cases) {
    const runs: RunMetrics[] = [];
    for (let i = 0; i < opts.reps; i++) {
      opts.log?.(`case ${c.id} run ${i + 1}/${opts.reps}`);
      try {
        runs.push(await runCase(llm, c, rules, settings, tally));
      } catch (err) {
        runs.push(failedRun(err instanceof Error ? err.message : String(err)));
      }
    }
    cases.push({
      id: c.id,
      language: c.language,
      target_words: c.target_words,
      runs,
      ...aggregate(runs),
    });
  }
  const roles = await describeRoles(
    { db: ctx.db, config: ctx.config, adapters: ctx.adapters },
    siteId,
  );
  return {
    label: opts.label,
    created_at: new Date().toISOString(),
    provider: opts.provider,
    models: roles
      .filter((r) => r.role === "writing" || r.role === "editor" || r.role === "review")
      .map((r) => ({ role: r.role, provider: r.provider, model: r.model })),
    playbook: {
      source: opts.rules?.source ?? "seed playbook",
      rules: rules.length,
      version,
    },
    reps: opts.reps,
    cases,
    overall: overallOf(cases),
    tokens: tally,
  };
}

function failedRun(error: string): RunMetrics {
  return {
    editor_verdict: "approve",
    editor_edits: 0,
    editor_unapplied: 0,
    editor_notes: 0,
    rules_missed: 0,
    words: 0,
    length_ratio: 0,
    usefulness: 0,
    accuracy: 0,
    delivers_title: 0,
    engagement: 0,
    voice: 0,
    brief_fit: 0,
    reads_as_digest: false,
    fact_claims: 0,
    fact_contradicted: 0,
    fact_not_found: 0,
    editor_soundness: 0,
    external_links: 0,
    sources_list_links: 0,
    unverified_links: 0,
    rubric_mean: 0,
    reasons: {
      usefulness: "",
      accuracy: "",
      delivers_title: "",
      engagement: "",
      voice: "",
      brief_fit: "",
    },
    doubtful_claims: [],
    measurements: null,
    html: "",
    error: error.slice(0, 500),
  };
}

// ---- Comparing ----

export type CompareRow = {
  scope: string;
  metric: NumericMetric;
  before: number | null;
  after: number | null;
  diff: number | null;
  noise: number | null;
  verdict: "better" | "worse" | "noise" | "not judged" | "no spread measured" | "missing";
};

/**
 * Cases both results need, each run at least twice, before the overall row gets a verdict. The
 * spread of two integer scores is often 0, so one or two cases would call chance a difference.
 */
export const MIN_CASES_FOR_VERDICT = 5;

/** For length, closer to the target (ratio 1) is better. For every other metric, higher is better. */
function goodness(m: NumericMetric, x: number): number {
  return m === "length_ratio" ? -Math.abs(1 - x) : x;
}

/**
 * Differences between two results. Only the overall row, over the cases both results share, gets a
 * verdict. A difference no larger than the spread between repeated runs of the same configuration
 * (the larger of the two spreads) is marked as noise. The rows of single cases show the numbers
 * and are not judged: with a few runs per case, chance alone would mark some of them.
 */
export function compareResults(before: EvalResult, after: EvalResult): CompareRow[] {
  const rows: CompareRow[] = [];
  const shared = (from: EvalResult, other: EvalResult) =>
    from.cases.filter((c) => other.cases.some((x) => x.id === c.id));
  const beforeCases = shared(before, after);
  const afterCases = shared(after, before);
  const repeated = afterCases.filter(
    (c) => c.spread && beforeCases.find((x) => x.id === c.id)?.spread,
  ).length;
  const scopes: {
    scope: string;
    a?: { mean: Numbers; spread: Numbers | null };
    b?: { mean: Numbers; spread: Numbers | null };
  }[] = [
    { scope: "overall", a: overallOf(beforeCases), b: overallOf(afterCases) },
    ...after.cases.map((c) => {
      const prev = before.cases.find((x) => x.id === c.id);
      return { scope: c.id, ...(prev ? { a: prev } : {}), b: c };
    }),
  ];
  for (const s of scopes) {
    for (const m of NUMERIC_METRICS) {
      const x = s.a?.mean[m] ?? null;
      const y = s.b?.mean[m] ?? null;
      if (x === null || y === null) {
        rows.push({
          scope: s.scope,
          metric: m,
          before: x,
          after: y,
          diff: null,
          noise: null,
          verdict: "missing",
        });
        continue;
      }
      const sa = s.a?.spread?.[m];
      const sb = s.b?.spread?.[m];
      const spreads = [sa, sb].filter((v): v is number => typeof v === "number");
      const noise = spreads.length === 0 ? null : Math.max(...spreads);
      const diff = round(y - x);
      const delta = goodness(m, y) - goodness(m, x);
      let verdict: CompareRow["verdict"];
      if (noise === null) verdict = "no spread measured";
      else if (s.scope !== "overall" || repeated < MIN_CASES_FOR_VERDICT) verdict = "not judged";
      else if (Math.abs(delta) <= noise + 1e-9) verdict = "noise";
      else verdict = delta > 0 ? "better" : "worse";
      rows.push({ scope: s.scope, metric: m, before: x, after: y, diff, noise, verdict });
    }
  }
  return rows;
}

const fmt = (x: number | null | undefined, digits = 2) =>
  x === null || x === undefined ? "-" : x.toFixed(digits);

export function renderComparison(rows: readonly CompareRow[]): string {
  const lines = [
    "| scope | metric | before | after | diff | noise | verdict |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| ${r.scope} | ${r.metric} | ${fmt(r.before)} | ${fmt(r.after)} | ${fmt(r.diff)} | ${fmt(r.noise)} | ${r.verdict} |`,
    ),
  ];
  return lines.join("\n");
}

export function renderSummary(r: EvalResult): string {
  const models = r.models
    .map((m) => `${m.role}: ${m.provider ?? "-"} ${m.model ?? "-"}`)
    .join("; ");
  const tok = Object.entries(r.tokens)
    .map(
      ([role, t]) =>
        `${role}: ${t.calls} calls, ${t.input} input, ${t.output} output, ${t.cached} cached input tokens`,
    )
    .join("; ");
  const lines = [
    `# Eval: ${r.label}`,
    "",
    `Created ${r.created_at}. Provider: ${r.provider}. Models: ${models}.`,
    `Playbook: ${r.playbook.source} (${r.playbook.rules} rules${r.playbook.version ? `, version ${r.playbook.version}` : ""}). Runs per case: ${r.reps}.`,
    `Tokens: ${tok || "none recorded"}.`,
    "",
    r.reps < 2
      ? "Each case ran once, so the spread between runs is unknown and no difference can be told apart from noise."
      : "Spread is the difference between the best and worst run of the same case. Treat smaller differences between configurations as noise.",
    "",
    "| case | lang | words / target | usefulness | accuracy | delivers title | engagement | voice | brief fit | editor sound | spread (rubric mean) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...[
      ...r.cases.map((c) => ({ id: c.id, lang: c.language, m: c.mean, sp: c.spread })),
      { id: "overall", lang: "", m: r.overall.mean, sp: r.overall.spread },
    ].map(
      (x) =>
        `| ${x.id} | ${x.lang} | ${fmt(x.m.length_ratio)} | ${fmt(x.m.usefulness, 1)} | ${fmt(x.m.accuracy, 1)} | ${fmt(x.m.delivers_title, 1)} | ${fmt(x.m.engagement, 1)} | ${fmt(x.m.voice, 1)} | ${fmt(x.m.brief_fit, 1)} | ${fmt(x.m.editor_soundness, 1)} | ${fmt(x.sp?.rubric_mean)} |`,
    ),
    "",
  ];
  const errors = r.cases.flatMap((c) =>
    c.runs.filter((x) => x.error).map((x) => `${c.id}: ${x.error}`),
  );
  if (errors.length > 0) lines.push("Errors:", ...errors.map((e) => `- ${e}`), "");
  for (const c of r.cases) {
    for (const [i, run] of c.runs.entries()) {
      if (run.error) continue;
      lines.push(`## ${c.id}, run ${i + 1}`, "");
      lines.push(
        `- editor: ${run.editor_verdict}, edits applied ${run.editor_edits}, not applied ${run.editor_unapplied}, notes ${run.editor_notes}, rules still missed ${run.rules_missed}; links not shown to work ${run.unverified_links}`,
        `- reads as a digest of sources: ${run.reads_as_digest ? "yes" : "no"}; risky claims ${run.fact_claims}, ${run.fact_contradicted} contradicted, ${run.fact_not_found} not verified; body links ${run.external_links}, sources list links ${run.sources_list_links}`,
      );
      for (const k of RUBRIC_KEYS) lines.push(`- ${k} ${run[k]}: ${run.reasons[k]}`);
      if (run.doubtful_claims.length > 0) {
        lines.push(`- doubtful claims: ${run.doubtful_claims.map((s) => `"${s}"`).join("; ")}`);
      }
      lines.push("");
    }
  }
  lines.push(
    "A judge score from a model is a rough signal, not a measurement. Length, links and headings are counted by code.",
  );
  return lines.join("\n");
}

// ---- Fake provider for keyless runs ----

/** Answers draft, editor and rubric calls from the case text, so the whole pipeline runs offline. */
export function fakeEvalAdapters(): AdapterMap {
  let n = 0;
  const responder = (req: FakeRequest) => {
    n += 1;
    if (req.op === "object" && req.req.schemaName === "article_draft") {
      const body = Array.from(
        { length: 50 },
        () => "Fake sentence for the offline evaluation run.",
      ).join(" ");
      return {
        text: JSON.stringify({
          meta_title: "A short practical guide",
          meta_description: "A short guide written by the offline evaluation run.",
          slug: "short-practical-guide",
          excerpt: "A short guide.",
          html: `<p>${body}</p><h2>What to do first</h2><p>${body}</p><h2>Mistakes to avoid</h2><p>${body}</p>`,
          sources_list: null,
          note: "",
        }),
      };
    }
    if (req.op === "object" && req.req.schemaName === "seo_requests") {
      return {
        text: JSON.stringify({
          assessment: "Fake SEO reading.",
          requests: [],
          for_person: [],
          rules_missed: [],
          rules_not_applicable: [],
        }),
      };
    }
    if (req.op === "object" && req.req.schemaName === "editor_review") {
      return {
        text: JSON.stringify({
          summary: "Fake editor reading.",
          edits: [],
          meta_edits: [],
          claims: [],
          notes_for_person: [],
          rules_missed: [],
          rules_not_applicable: [],
          needs_person: null,
        }),
      };
    }
    if (req.op === "object" && req.req.schemaName === "draft_rubric") {
      const s = (base: number) => ({ score: base + (n % 2), reason: "Fake score." });
      return {
        text: JSON.stringify({
          usefulness: s(3),
          accuracy: s(3),
          delivers_title: s(3),
          engagement: s(3),
          voice: s(3),
          brief_fit: s(3),
          reads_as_digest: false,
          editor_soundness: s(3),
          doubtful_claims: [],
        }),
      };
    }
    return { text: "{}" };
  };
  const anthropic = createFakeAdapter({
    provider: "anthropic",
    capabilities: { embeddings: false, image: false },
  });
  anthropic.setResponder(responder);
  const off = {
    text: false,
    structured: false,
    webSearch: false,
    vision: false,
    embeddings: false,
    image: false,
  };
  return {
    anthropic,
    openai: createFakeAdapter({ provider: "openai", capabilities: off }),
    google: createFakeAdapter({ provider: "google", capabilities: off }),
  };
}

// ---- CLI ----

export type CliArgs = {
  cases: string[];
  provider: "real" | "fake";
  label: string;
  out: string;
  reps: number;
  compare: string | null;
  rules: string | null;
  writingAs: ModelRole | null;
};

export function parseArgs(argv: readonly string[]): CliArgs {
  const get = (name: string): string | null => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return null;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value`);
    return v;
  };
  const known = new Set([
    "cases",
    "provider",
    "label",
    "out",
    "reps",
    "compare",
    "rules",
    "writing-as",
  ]);
  for (const a of argv) {
    if (a.startsWith("--") && !known.has(a.slice(2))) throw new Error(`Unknown option ${a}`);
  }
  const provider = get("provider") ?? "real";
  if (provider !== "real" && provider !== "fake")
    throw new Error("--provider must be real or fake");
  const reps = Number(get("reps") ?? "2");
  if (!Number.isInteger(reps) || reps < 1 || reps > 10) throw new Error("--reps must be 1 to 10");
  const label = get("label") ?? provider;
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(label))
    throw new Error("--label: letters, digits, - and _ only");
  const writingAs = get("writing-as");
  if (writingAs !== null && !["review", "fast", "writing"].includes(writingAs)) {
    throw new Error("--writing-as must be review, fast or writing");
  }
  return {
    cases: (get("cases") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== ""),
    provider,
    label,
    out: get("out") ?? join(EVALS_DIR, "results"),
    reps,
    compare: get("compare"),
    rules: get("rules"),
    writingAs: writingAs as ModelRole | null,
  };
}

/** Reads rules from a JSON file: an array of rules, or a playbook version (`{ snapshot: { rules } }` or `{ rules }`). */
export async function loadRulesFile(path: string): Promise<Rule[]> {
  const raw = JSON.parse(await readFile(path, "utf8")) as unknown;
  const obj = raw as {
    rules?: unknown;
    snapshot?: { rules?: unknown };
    version?: { snapshot?: { rules?: unknown } };
  };
  const list = Array.isArray(raw)
    ? raw
    : (obj.version?.snapshot?.rules ?? obj.snapshot?.rules ?? obj.rules);
  if (!Array.isArray(list)) throw new Error(`${path} has no list of rules`);
  const now = new Date().toISOString();
  return list.map((r, i) => {
    const p = ruleFieldsSchema.safeParse(r);
    if (!p.success) throw new Error(`rule ${i + 1} in ${path} is not valid`);
    return {
      ...p.data,
      id: `file-${i}`,
      status: "active",
      origin: "manual",
      created_at: now,
      updated_at: now,
    };
  });
}

function timestamp(d: Date): string {
  return d
    .toISOString()
    .replaceAll(":", "-")
    .replace(/\.\d+Z$/, "Z");
}

export async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  const cases = await loadCases(join(EVALS_DIR, "cases"), args.cases);
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl)
    throw new Error(
      "DATABASE_URL is not set. The eval needs a Postgres server for a scratch database.",
    );
  const name = `scp_eval_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const { db, pool } = createDb(url.toString());
  try {
    await runMigrations(db);
    await ensureDefaultSite(db);
    const siteId = await getSiteId(db);
    const env: Record<string, string | undefined> = {
      ...process.env,
      DATABASE_URL: url.toString(),
      LOG_LEVEL: "silent",
    };
    if (args.provider === "fake") {
      // Keyless offline run: no secret is used, so placeholders are set explicitly.
      env.APP_SECRET ??= "fake-eval-secret-".padEnd(40, "x");
      env.ADMIN_PASSWORD ??= "fake-eval-password";
      env.ANTHROPIC_API_KEY = "fake-eval-key";
      env.OPENAI_API_KEY = "";
      env.GOOGLE_API_KEY = "";
    }
    const config = parseConfig(env);
    const adapters = args.provider === "fake" ? fakeEvalAdapters() : undefined;
    const ctx = createAppContext({
      db,
      config,
      log: pino({ level: "silent" }),
      ...(adapters ? { adapters } : {}),
    });
    if (args.writingAs && args.writingAs !== "writing") {
      const roles = await describeRoles({ db, config, adapters: ctx.adapters }, siteId);
      const from = roles.find((r) => r.role === args.writingAs);
      if (!from?.provider || !from.model)
        throw new Error(`The ${args.writingAs} role has no model to copy.`);
      await setRole({ db, config, adapters: ctx.adapters }, siteId, "writing", {
        provider: from.provider,
        model: from.model,
        enabled: true,
      });
    }
    const rules = args.rules
      ? { rules: await loadRulesFile(args.rules), source: args.rules }
      : undefined;
    const result = await runEval(
      { ctx, siteId },
      {
        cases,
        reps: args.reps,
        label: args.label,
        provider: args.provider,
        ...(rules ? { rules } : {}),
        log: (l) => console.error(l),
      },
    );
    await mkdir(args.out, { recursive: true });
    const base = join(args.out, `${timestamp(new Date(result.created_at))}-${args.label}`);
    await writeFile(`${base}.json`, `${JSON.stringify(result, null, 2)}\n`);
    const summary = renderSummary(result);
    let comparison = "";
    if (args.compare) {
      const before = JSON.parse(await readFile(args.compare, "utf8")) as EvalResult;
      comparison = `\n\n## Compared with ${before.label} (${before.created_at})\n\n${renderComparison(compareResults(before, result))}\n`;
    }
    await writeFile(`${base}.md`, `${summary}${comparison}\n`);
    console.log(summary.split("\n## ")[0]);
    if (comparison) console.log(comparison);
    console.log(`\nWrote ${base}.json and ${base}.md`);
    return result.cases.some((c) => c.runs.some((r) => r.error)) ? 1 : 0;
  } finally {
    await pool.end();
    const a = new pg.Client({ connectionString: baseUrl });
    await a.connect();
    await a.query(`drop database if exists ${name} with (force)`);
    await a.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(2);
    },
  );
}
