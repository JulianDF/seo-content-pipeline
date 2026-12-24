import type { RuleCategory } from "@scp/shared";
import type {
  EditorialReport,
  MetaField,
  PersonRule,
  WriterSettings,
  WriterSource,
} from "@scp/shared/articles";
import type { Rule } from "@scp/shared/playbook";
import type { SiteProfile } from "@scp/shared/site-profile";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { articles, ideas, wpPosts } from "../../db/schema.js";
import { type JobContext, PermanentJobError } from "../../jobs/runner.js";
import { embeddingsAvailable, nearest } from "../../lib/embeddings.js";
import { recordEvent } from "../../lib/events.js";
import {
  extractLinks,
  imageSources,
  keepKnownImages,
  sanitizeArticleHtml,
  slugifyHeading,
  splitSections,
  withoutAppRel,
} from "../../lib/html.js";
import { isOwnLink, ownHostsOf } from "../../lib/own-links.js";
import { roleCanSearch, roleUsable } from "../../lib/roles.js";
import {
  CapabilityError,
  LlmError,
  ModelRefusalError,
  NotImplementedError,
  ProviderAuthError,
  ProviderRequestError,
  RoleDisabledError,
  RoleNotConfiguredError,
  StoredKeyUnreadableError,
  TruncatedOutputError,
  UsageLimitError,
} from "../../llm/errors.js";
import type { Citation, Llm } from "../../llm/types.js";
import { getSetting } from "../../settings/store.js";
import { generateProposal, setArticleImages, suggestImages } from "../images/service.js";
import { notify as raiseNotification } from "../notifications/service.js";
import { getActiveRules, getCurrentVersion } from "../playbook/store.js";
import { ownSiteUrls } from "../site/own-urls.js";
import { getSiteProfile, textDirection } from "../site/profile.js";
import type { AppContext } from "../types.js";
import { getStyleGuideText, getVoiceRequirementsText } from "../voice/style-guide.js";
import { listSyncedPosts } from "../wordpress/service.js";
import { applyEdits, assessRules, claimsOf, editorOutputSchema } from "./edits.js";
import { chooseExemplars, exemplarTextsOf, NO_EXEMPLARS_WARNING } from "./exemplars.js";
import { rankPostsByWords } from "./links.js";
import { measureStoredArticle, renderMeasurements } from "./measure.js";
import {
  type ArticleBrief,
  compactRules,
  draftUserPrompt,
  type ExistingPost,
  editorSystemPrompt,
  editorUserPrompt,
  type Guidance,
  type SiteBrief,
  type WriterPromptInput,
  writerSystemPrompt,
} from "./prompts.js";
import {
  applyRevision,
  askRevision,
  askSpecialist,
  type RevisionOutput,
  readSpecialist,
  settleRules,
} from "./seo.js";
import {
  type ArticleRow,
  addVersion,
  articleWords,
  countVersions,
  emptyReport,
  emptySearchUsage,
  getArticle,
  getCurrentVersionRow,
  markArticleFailed,
  mergeAttributes,
  notify,
  readReport,
  requestedWordsOf,
  secondaryKeywordsOf,
  WRITE_JOB,
  wordCountOf,
} from "./service.js";
import {
  existingPostHtml,
  type FetchHooks,
  loadPages,
  pageExcerpt,
  textAroundLink,
} from "./sources.js";
import {
  articleWordCount,
  renderSourcesList,
  sourcesHeadingOf,
  withoutLinks,
  withoutSourcesList,
} from "./sources-list.js";

/**
 * The writing job: Write, SEO, Images, Edit, Ready. Four model calls at most.
 *
 * The writer gets a thin brief, the site's guidance and a few voice examples, no playbook rules,
 * and writes in one call. The SEO specialist reads the draft against the playbook and asks for
 * changes, which the writer makes once. The AI editor gets the article, the pages it cites and
 * the rules about trust and sourcing, and returns edits. Code applies the edits of both by exact
 * match. Each runs once: nothing loops. Code
 * enforces only technical contracts: allowed HTML, links that do not exist, untrusted-content
 * wrapping and spending limits.
 */

export { NO_EXEMPLARS_WARNING, WRITE_JOB };

export const writePayloadSchema = z.object({
  articleId: z.uuid(),
  /** Accepted from jobs queued before the planning step was removed; ignored. */
  resume: z.boolean().optional(),
});
export type WritePayload = z.infer<typeof writePayloadSchema>;

export const TRUNCATED_MESSAGE =
  "The draft was cut off by the model's output limit. Lower the target length or choose a model with a larger output limit.";
export const NO_EDITOR_WARNING =
  "No editor model is set up, so the AI editor did not read the draft.";
export const NO_SPECIALIST_WARNING =
  "No editor model is set up, so the SEO specialist did not read the draft.";
export const NO_SEO_RULES_WARNING =
  "The playbook has no rules for the SEO specialist, so it did not read the draft.";

/** Site posts offered to the writer as pages it may link. */
const MAX_SITE_PAGES = 15;
/** Output cap of the editor: edits, claims and notes. A ceiling, not a target. */
export const EDITOR_MAX_OUTPUT_TOKENS = 16000;
/** Cited pages whose text the editor gets, body links first. */
const MAX_CITED_PAGES = 8;
/** Web searches the editor may run, within what is left of the article's cap. */
const EDITOR_SEARCHES = 3;
/** Words assumed for output caps and the stub check when the brief sets no length. */
const DEFAULT_EXPECTED_WORDS = 900;
const IMAGE_MATCH_THRESHOLD = 0.3;
/** Inline images matched to h2 sections at most. */
const MAX_INLINE_IMAGES = 2;
/**
 * A draft below this share of the expected length is treated as broken output (a stub or an
 * error message), not as an article, and the step is retried. It is not a length rule.
 */
const MIN_DRAFT_SHARE = 0.25;

let fetchHooks: FetchHooks | undefined;
/** Tests replace DNS and the network call used to load cited pages. */
export function setWriterFetchHooks(hooks: FetchHooks | undefined): void {
  fetchHooks = hooks;
}

// ---- errors ----

const PERMANENT_LLM_ERRORS = [
  ProviderAuthError,
  ProviderRequestError,
  RoleDisabledError,
  RoleNotConfiguredError,
  StoredKeyUnreadableError,
  CapabilityError,
  ModelRefusalError,
  NotImplementedError,
  UsageLimitError,
];

/** Setup problems and refusals cannot be fixed by a retry, so they end the job at once. */
function permanentIfFatal(err: unknown): unknown {
  if (err instanceof UsageLimitError) {
    return new PermanentJobError(usageLimitMessage(err), err.code);
  }
  if (err instanceof LlmError && PERMANENT_LLM_ERRORS.some((c) => err instanceof c)) {
    return new PermanentJobError(err.message, err.code);
  }
  return err;
}

function abortReason(signal: AbortSignal): string {
  if (!signal.aborted) return "";
  const r = signal.reason as unknown;
  return r instanceof Error ? r.message : String(r);
}

/**
 * Whether this failure ends the job for good: a permanent error, a cancel, or the last attempt.
 * A shutdown or a lost lock gives the job back to the queue, so it is not final.
 */
export function isFinalFailure(job: JobContext<unknown>, err: unknown): boolean {
  const reason = abortReason(job.signal);
  if (reason.includes("shutdown") || reason.includes("lock_lost")) return false;
  if (reason.includes("cancel")) return true;
  if (err instanceof PermanentJobError) return true;
  return job.job.attempts >= job.job.maxAttempts;
}

function userReason(job: JobContext<unknown>, err: unknown): string {
  if (abortReason(job.signal).includes("cancel")) return "Writing was cancelled.";
  if (abortReason(job.signal).includes("timeout")) {
    return "Writing took longer than the job's time limit. Try again, or lower the target length.";
  }
  if (err instanceof UsageLimitError) return usageLimitMessage(err);
  const msg = err instanceof Error ? err.message : String(err);
  return msg.slice(0, 600) || "Writing failed for an unknown reason.";
}

/** The message shown on the article when the monthly spending limit stopped the job. */
export function usageLimitMessage(err: UsageLimitError): string {
  return `${err.message} The article was not finished; finished steps are kept, so retry once the limit allows.`;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw permanentIfFatal(err);
  }
}

// ---- inputs shared by the steps ----

type Idea = typeof ideas.$inferSelect;

type Env = {
  ctx: AppContext;
  job: JobContext<WritePayload>;
  siteId: string;
  articleId: string;
  llm: Llm;
  profile: SiteProfile;
  /** Addresses of the site's own pages: profile URL, WordPress URL, synced post origins. */
  ownUrls: string[];
  site: SiteBrief;
  /** Rules the writer acts on, through the SEO specialist's requests. */
  writerRules: Rule[];
  /** Rules the editor reads the text against: trust, sourcing and the planner's. */
  editorRules: Rule[];
  /** Rules for the person, listed in the report. */
  personRules: PersonRule[];
  settings: WriterSettings;
  guidance: Guidance;
  /** The `playbook_not_enforced` list as lines, for the editor. */
  notEnforced: string;
  idea: Idea | null;
};

/** Categories of writer rules that the editor checks, because they need the sources. */
const EDITOR_CATEGORIES: readonly RuleCategory[] = ["trust", "sourcing"];

/**
 * Who gets each rule, all tiers. The writer itself sees none: it acts on what the SEO specialist
 * asks for after reading the draft against `writerRules`. The editor gets the writer rules about
 * trust and sourcing, and the planner rules, which are about the brief. A writer rule that needs
 * input only a person can give (`person_input`) also goes to the person when the brief has no
 * notes. Publisher rules go to nobody
 * here: they are the publishing checklist, handled by the before-push step and the site check.
 */
export function routeRules(
  rules: readonly Rule[],
  brief: Pick<ArticleBrief, "writerNotes">,
): { writerRules: Rule[]; editorRules: Rule[]; personRules: PersonRule[] } {
  const actor = (r: Rule) => r.acted_by ?? "writer";
  const hasNotes = (brief.writerNotes ?? "").trim() !== "";
  const acted = rules.filter((r) => actor(r) === "writer");
  const checked = (r: Rule) => EDITOR_CATEGORIES.includes(r.category);
  return {
    writerRules: acted.filter((r) => !checked(r)),
    editorRules: rules.filter(
      (r) => actor(r) === "planner" || (actor(r) === "writer" && checked(r)),
    ),
    personRules: acted
      .filter((r) => (r.person_input ?? "").trim() !== "" && !hasNotes)
      .map((r) => ({
        key: r.key,
        title: r.title,
        body: r.body,
        reason: "needs_input" as const,
        suggestion: r.person_input.trim(),
      })),
  };
}

function attributesOf(article: ArticleRow): Record<string, unknown> {
  return article.attributes ?? {};
}

/** The brief as the prompts show it: title, search phrases, intent, angle, length, notes. */
export function briefOf(article: ArticleRow, idea: Idea | null): ArticleBrief {
  const attrs = attributesOf(article);
  const angle = idea?.angle || (typeof attrs.brief_angle === "string" ? attrs.brief_angle : "");
  return {
    title: article.title,
    targetKeyword: article.targetKeyword,
    secondaryKeywords: secondaryKeywordsOf(article, idea?.secondaryKeywords ?? []),
    kind: article.kind,
    angle,
    intent: idea?.intent ?? "",
    requestedWords: requestedWordsOf(article),
    writerNotes: typeof attrs.writer_notes === "string" ? attrs.writer_notes : null,
  };
}

async function loadArticle(env: Pick<Env, "ctx" | "siteId" | "articleId">): Promise<ArticleRow> {
  const a = await getArticle(env.ctx.db, env.siteId, env.articleId);
  if (!a) throw new PermanentJobError("The article no longer exists.", "article_not_found");
  return a;
}

async function currentVersionOf(env: Env, article: ArticleRow) {
  const current = await getCurrentVersionRow(env.ctx.db, article);
  if (!current) throw new PermanentJobError("The draft is missing.", "draft_missing");
  return current;
}

function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** For a post whose HTML is not stored (none was usable, or it is very large): paragraphs. */
function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p !== "")
    .map((p) => `<p>${escapeHtml(p).replaceAll("\n", "<br>")}</p>`)
    .join("");
}

type Post = typeof wpPosts.$inferSelect;

const postHtml = (post: Post): string =>
  sanitizeArticleHtml(post.contentHtml ?? textToHtml(post.contentText));

/** The images of the existing post, which the models may keep. */
const postImages = (post: Post | null): Set<string> => imageSources(post?.contentHtml ?? "");

async function existingPostOf(env: Env, article: ArticleRow) {
  if (article.kind !== "refresh") return null;
  if (!article.refreshPostId) {
    throw new PermanentJobError(
      "This refresh has no post to refresh. Create it from an idea that names a post.",
      "refresh_post_missing",
    );
  }
  const [post] = await env.ctx.db
    .select()
    .from(wpPosts)
    .where(and(eq(wpPosts.siteId, env.siteId), eq(wpPosts.id, article.refreshPostId)))
    .limit(1);
  if (!post) {
    throw new PermanentJobError(
      "The post to refresh is no longer among the synced WordPress posts. Sync WordPress and try again.",
      "refresh_post_missing",
    );
  }
  return post;
}

function existingPostInput(post: Post, article: ArticleRow): ExistingPost {
  return {
    title: post.title,
    url: post.url,
    ...existingPostHtml(withoutAppRel(postHtml(post)), article.language),
  };
}

/** Synced posts the writer may link: closest in meaning, else by shared words. */
async function sitePages(env: Env, article: ArticleRow): Promise<{ url: string; title: string }[]> {
  const posts = (await listSyncedPosts(env.ctx.db, env.siteId)).filter(
    (p) => p.id !== article.refreshPostId,
  );
  if (posts.length === 0) return [];
  const topic = [article.title, article.targetKeyword].filter((s) => s !== "").join(" ");
  if (await embeddingsAvailable(env.ctx, env.siteId)) {
    try {
      const near = await nearest(env.ctx, env.siteId, {
        subjectTypes: ["wp_post"],
        text: topic,
        k: MAX_SITE_PAGES,
        minScore: 0.2,
      });
      const byId = new Map(posts.map((p) => [p.id, p]));
      const picked = near.flatMap((n) => {
        const p = byId.get(n.subjectId);
        return p ? [{ url: p.url, title: p.title }] : [];
      });
      if (picked.length > 0) return picked;
    } catch (err) {
      if (env.job.signal.aborted) throw err;
    }
  }
  return rankPostsByWords(topic, posts, article.language)
    .slice(0, MAX_SITE_PAGES)
    .map((p) => ({ url: p.url, title: p.title }));
}

// ---- step 1: write ----

function tokensPerWord(language: string): number {
  return /^(en|es|fr|de|it|pt|nl|sv|da|nb|nn|no|fi|pl|cs|ro|hu|ca|id|ms)\b/i.test(language)
    ? 2.2
    : 4;
}

export function draftTokenCap(words: number, language: string, retry: boolean): number {
  const base = Math.ceil(words * 1.3 * tokensPerWord(language)) + 1500;
  const cap = Math.min(Math.max(base, 4000), 24000);
  return retry ? Math.min(cap * 2, 48000) : cap;
}

/** Removes code fences and stray text around the HTML that models sometimes add. */
export function cleanModelHtml(text: string): string {
  let t = text.trim();
  const fence = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/.exec(t);
  if (fence?.[1] !== undefined) t = fence[1].trim();
  const first = t.indexOf("<");
  if (first > 0 && first < 300) t = t.slice(first);
  const last = t.lastIndexOf(">");
  if (last >= 0 && t.length - last - 1 < 300) t = t.slice(0, last + 1);
  return t;
}

/** What the writer returns: the article, its metadata and an optional note to the editor. */
export const writerOutputSchema = z.object({
  meta_title: z.string().trim().max(300),
  meta_description: z.string().trim().max(500),
  slug: z.string().trim().max(200),
  excerpt: z.string().trim(),
  html: z.string().min(1),
  sources_list: z
    .object({
      heading: z.string().trim().max(200),
      items: z.array(z.object({ title: z.string().max(400), url: z.string().max(2000) })).max(30),
    })
    .nullable(),
  note: z.string().max(4000),
});

/** One writing call, retried once at a higher cap when cut off. Never returns cut-off text. */
async function callWriter(env: Env, user: string, words: number, searches: number) {
  for (const retry of [false, true]) {
    try {
      return await env.llm.generateObject({
        role: "writing",
        system: writerSystemPrompt(env.site, env.guidance),
        cacheableSystem: true,
        messages: [{ role: "user", content: user }],
        schema: writerOutputSchema,
        schemaName: "article_draft",
        maxOutputTokens: draftTokenCap(words, env.site.language, retry),
        signal: env.job.signal,
        ...(searches > 0 ? { webSearch: { maxSearches: searches } } : {}),
      });
    } catch (err) {
      if (err instanceof TruncatedOutputError) continue;
      throw err;
    }
  }
  throw new PermanentJobError(TRUNCATED_MESSAGE, "draft_truncated");
}

const MAX_WRITER_SOURCES = 30;

/** Pages from the writer's searches, one per URL, capped. */
export function writerSourcesOf(found: readonly Citation[]): WriterSource[] {
  const byUrl = new Map<string, WriterSource>();
  for (const c of found) {
    if (!/^https?:\/\//i.test(c.url)) continue;
    const prev = byUrl.get(c.url);
    byUrl.set(c.url, {
      url: c.url,
      title: (c.title || prev?.title || c.url).slice(0, 300),
      snippet: c.snippet?.trim().slice(0, 600) || prev?.snippet || null,
    });
  }
  return [...byUrl.values()].slice(-MAX_WRITER_SOURCES);
}

async function writeStage(env: Env) {
  const article = await loadArticle(env);
  const current = await getCurrentVersionRow(env.ctx.db, article);
  // A draft saved by an earlier attempt of this job is reused instead of paying for another.
  if (current && current.source === "ai_draft" && current.createdAt >= env.job.job.createdAt) {
    return {
      version_id: current.id,
      words: articleWords(article, current.html),
      reused: true,
    };
  }
  // A refresh starts from the published text, so later diffs show what changed.
  const post = await existingPostOf(env, article);
  if (post && (await countVersions(env.ctx.db, env.siteId, article.id)) === 0) {
    await addVersion(env.ctx.db, {
      siteId: env.siteId,
      articleId: article.id,
      html: postHtml(post),
      source: "import",
      note: `Imported from the published post ${post.url}`,
    });
  }
  const exemplars = await chooseExemplars(env, article);
  const { searches_per_article, search_cap_per_article } = env.settings;
  const granted = (await roleCanSearch(env.ctx, env.siteId, "writing"))
    ? Math.min(searches_per_article, search_cap_per_article)
    : 0;
  const expected = requestedWordsOf(article) ?? DEFAULT_EXPECTED_WORDS;
  const res = await callWriter(
    env,
    draftUserPrompt(
      {
        article: briefOf(article, env.idea),
        existingPost: post && existingPostInput(post, article),
        sitePages: await sitePages(env, article),
        exemplars: exemplars.texts,
      },
      granted,
    ),
    expected,
    granted,
  );
  const out = res.object;
  const body = keepKnownImages(sanitizeArticleHtml(cleanModelHtml(out.html)), postImages(post));
  const words = wordCountOf(body, article.language);
  // Broken output (a refusal in prose, a stub), not an editorial choice. Nothing is stored.
  if (words < Math.max(100, Math.round(expected * MIN_DRAFT_SHARE))) {
    throw new Error(
      `The model returned a draft of only ${words} words where about ${expected} were expected. Nothing was saved.`,
    );
  }
  // The sources list is data in the writer's answer; it becomes the article's last section.
  const listHtml = renderSourcesList(out.sources_list);
  const sourcesHeading = listHtml
    ? (out.sources_list?.heading.replaceAll(/\s+/g, " ").trim() ?? null)
    : null;
  const html = sanitizeArticleHtml(`${body}${listHtml}`);
  const version = await env.ctx.db.transaction(async (tx) => {
    const v = await addVersion(tx, {
      siteId: env.siteId,
      articleId: article.id,
      html,
      source: "ai_draft",
      note: "First draft",
    });
    const report: EditorialReport = {
      ...emptyReport(),
      writer_note: out.note.trim(),
      final_version_id: v.id,
      searches: {
        ...emptySearchUsage(searches_per_article),
        cap: search_cap_per_article,
        writer: res.searchesUsed,
        writer_search_available: res.searchAvailable,
        calls: granted > 0 ? [{ step: "Write", granted, used: res.searchesUsed }] : [],
      },
      exemplars: exemplars.exemplars,
      writer_sources: writerSourcesOf(res.searchResults),
      person_rules: env.personRules,
      warnings: exemplars.warnings,
    };
    await tx
      .update(articles)
      .set({
        // The title stays the one in the brief: a person set or accepted it. A refresh keeps the
        // published URL.
        slug: post ? post.slug : slugifyHeading(out.slug || article.title),
        excerpt: out.excerpt,
        metaTitle: out.meta_title,
        metaDescription: out.meta_description,
        attributes: mergeAttributes({ sources_heading: sourcesHeading }),
        plan: null,
        editorialReport: report,
        updatedAt: new Date(),
      })
      .where(and(eq(articles.id, article.id), eq(articles.siteId, env.siteId)));
    return v;
  });
  return {
    version_id: version.id,
    words: articleWordCount(html, article.language, sourcesHeading),
    exemplars: exemplars.exemplars.length,
    searches: res.searchesUsed,
  };
}

// ---- step 2: SEO ----

/**
 * The SEO specialist reads the draft against the playbook, and the writer makes the changes it
 * asks for, once. Like the editor, a failing call does not fail the article: the text is kept and
 * the report says so. The specialist's answer is stored before the writer is asked, so a retry
 * does not pay for it again.
 */
async function seoStage(env: Env) {
  const { db } = env.ctx;
  const article = await loadArticle(env);
  const draft = await currentVersionOf(env, article);
  // Changes saved by an earlier attempt of this job are reused.
  if (draft.source === "ai_seo" && draft.createdAt >= env.job.job.createdAt) {
    return { version_id: draft.id, reused: true };
  }
  const report = readReport(article.editorialReport) ?? emptyReport();
  const mine = and(eq(articles.id, article.id), eq(articles.siteId, env.siteId));
  const save = () =>
    db.update(articles).set({ editorialReport: report, updatedAt: new Date() }).where(mine);
  const goOn = async (warning: string) => {
    report.warnings = [...report.warnings, warning];
    await save();
    return { version_id: draft.id, warning };
  };
  /** The reason when the call failed for good; otherwise the error goes to the job as usual. */
  const finalReason = (err: unknown): string => {
    const job = env.job as JobContext<unknown>;
    if (env.job.signal.aborted || !isFinalFailure(job, err)) throw err;
    return userReason(job, err);
  };
  if (env.writerRules.length === 0) return goOn(NO_SEO_RULES_WARNING);
  if (!(await roleUsable(env.ctx, env.siteId, "editor"))) return goOn(NO_SPECIALIST_WARNING);

  const caller = {
    llm: env.llm,
    site: env.site,
    guidance: env.guidance,
    signal: env.job.signal,
  };
  const brief = briefOf(article, env.idea);
  const text = {
    meta: { title: article.title, ...metaOf(article) },
    sections: splitSections(draft.html).map((s) => ({ key: s.key, html: withoutAppRel(s.html) })),
    words: articleWords(article, draft.html),
  };

  if (!report.seo) {
    const { seo_searches_per_article, search_cap_per_article: cap } = env.settings;
    const searches = (await roleCanSearch(env.ctx, env.siteId, "editor"))
      ? Math.max(0, Math.min(seo_searches_per_article, cap - report.searches.writer))
      : 0;
    try {
      const res = await guarded(() =>
        askSpecialist(caller, {
          ...text,
          article: brief,
          rulesText: compactRules(env.writerRules),
          searches,
        }),
      );
      const read = readSpecialist(res.object, env.writerRules);
      report.seo = read.seo;
      report.rule_assessment = read.rules;
      report.searches = {
        ...report.searches,
        seo: res.searchesUsed,
        calls: [
          ...report.searches.calls,
          ...(searches > 0 ? [{ step: "SEO", granted: searches, used: res.searchesUsed }] : []),
        ],
      };
    } catch (err) {
      return goOn(`The SEO specialist could not read the draft: ${finalReason(err)}`);
    }
    await save();
  }
  const { seo } = report;
  if (seo.answered) return { version_id: draft.id, requests: seo.requests.length };

  let out: RevisionOutput;
  let images: Set<string>;
  try {
    const post = await existingPostOf(env, article);
    images = postImages(post);
    const writer: WriterPromptInput = {
      article: brief,
      existingPost: post && existingPostInput(post, article),
      sitePages: await sitePages(env, article),
      exemplars: await exemplarTextsOf(env, report.exemplars, article),
    };
    const expected = brief.requestedWords ?? DEFAULT_EXPECTED_WORDS;
    const res = await guarded(() =>
      askRevision(
        caller,
        { ...text, writer, requests: seo.requests },
        draftTokenCap(expected, env.site.language, false),
      ),
    );
    out = res.object;
  } catch (err) {
    return goOn(
      `The writer could not make the changes the SEO specialist asked for: ${finalReason(err)}`,
    );
  }
  const revised = applyRevision(out, seo, {
    html: draft.html,
    meta: metaOf(article),
    language: article.language,
    fixedSlug: article.kind === "refresh",
    images,
  });
  report.seo = revised.seo;
  report.rule_assessment = settleRules(report.rule_assessment, revised.seo);
  if (revised.unlinked > 0) {
    report.warnings = [
      ...report.warnings,
      `Changes the writer returned in the SEO step that belong to no request, and were not made: ${revised.unlinked}.`,
    ];
  }
  const changed = revised.seo.requests.filter((r) => r.applied > 0).length;
  const versionId = await db.transaction(async (tx) => {
    let id = draft.id;
    if (revised.html !== draft.html) {
      const v = await addVersion(tx, {
        siteId: env.siteId,
        articleId: article.id,
        html: revised.html,
        source: "ai_seo",
        note: `SEO changes: ${changed}`,
      });
      id = v.id;
    }
    await tx
      .update(articles)
      .set({
        metaTitle: revised.meta.meta_title,
        metaDescription: revised.meta.meta_description,
        slug: revised.meta.slug,
        excerpt: revised.meta.excerpt,
        editorialReport: { ...report, final_version_id: id },
        updatedAt: new Date(),
      })
      .where(mine);
    return id;
  });
  return {
    version_id: versionId,
    requests: revised.seo.requests.length,
    changed,
    searches: report.searches.seo,
  };
}

// ---- step 3: images ----

async function imagesStage(env: Env) {
  const warnings: string[] = [];
  let featured: string | null = null;
  const inline: { image_id: string; section_key: string; position: number }[] = [];
  let proposalId: string | null = null;
  try {
    const article = await loadArticle(env);
    const current = await getCurrentVersionRow(env.ctx.db, article);
    const sections = current ? splitSections(current.html).filter((s) => s.level === 2) : [];
    const brief = briefOf(article, env.idea);
    const featuredBrief = [article.title, brief.angle].filter((x) => x !== "").join(". ");
    const used = new Set<string>();
    const pick = async (text: string) => {
      const s = await suggestImages(env.ctx, env.siteId, { text, k: 3, excludeIds: [...used] });
      const top = s[0];
      return top && top.score >= IMAGE_MATCH_THRESHOLD ? top.image.id : null;
    };
    featured = await pick(featuredBrief);
    if (featured) used.add(featured);
    for (const s of sections) {
      if (inline.length >= MAX_INLINE_IMAGES) break;
      const id = await pick(`${article.title}: ${s.heading}`);
      if (!id) continue;
      used.add(id);
      inline.push({ image_id: id, section_key: s.key, position: inline.length });
    }
    if (featured || inline.length > 0) {
      await setArticleImages(env.ctx, env.siteId, article.id, { featured, inline });
    }
    if (!featured) {
      if (!env.settings.auto_generate_images) {
        warnings.push(
          "No image in the library fits as the featured image. Automatic image generation is off; pick or generate one in Images.",
        );
      } else if (await roleUsable(env.ctx, env.siteId, "image")) {
        const p = await generateProposal(env.ctx, env.siteId, {
          prompt: featuredBrief,
          articleId: article.id,
          jobId: env.job.job.id,
          signal: env.job.signal,
        });
        proposalId = p.id;
        warnings.push(
          "No image in the library fits as the featured image. A new one was generated as a proposal; accept it in Images to use it.",
        );
      } else {
        warnings.push(
          "No image in the library fits as the featured image, and image generation is not set up.",
        );
      }
    }
  } catch (err) {
    if (env.job.signal.aborted) throw err;
    warnings.push(
      `Images could not be chosen: ${err instanceof Error ? err.message : "unknown error"}`,
    );
  }
  return { featured: featured !== null, inline: inline.length, proposal_id: proposalId, warnings };
}

// ---- step 4: edit ----

/** Links in the text to pages outside the site, each once, in order. */
function citedUrls(env: Env, html: string): string[] {
  const own = ownHostsOf(env.ownUrls);
  const urls = extractLinks(html).map((l) => l.href);
  return [...new Set(urls)].filter((u) => /^https?:/i.test(u) && !isOwnLink(u, own));
}

const checksOf = (pages: Awaited<ReturnType<typeof loadPages>>) =>
  Object.fromEntries(pages.map((p) => [p.url, p.check]));

/** The editor's one call on a draft. */
async function callEditor(
  env: Env,
  article: ArticleRow,
  html: string,
  post: Post | null,
  report: EditorialReport,
  pages: Awaited<ReturnType<typeof loadPages>>,
  searches: number,
) {
  const body = withoutSourcesList(html, sourcesHeadingOf(article));
  // The measurements read the link checks from the article's report, which is not stored yet.
  const measured = await measureStoredArticle(env.ctx, env.siteId, {
    ...article,
    editorialReport: report,
  });
  if (!measured) throw new PermanentJobError("The draft is missing.", "draft_missing");
  return env.llm.generateObject({
    role: "editor",
    system: editorSystemPrompt(env.site, env.guidance, env.notEnforced),
    cacheableSystem: true,
    messages: [
      {
        role: "user",
        content: editorUserPrompt({
          article: briefOf(article, env.idea),
          rulesText: compactRules(env.editorRules),
          existingPost: post && existingPostInput(post, article),
          sitePosts: await exemplarTextsOf(env, report.exemplars, article),
          writerNote: report.writer_note,
          seoChanges: report.seo?.requests.filter((r) => r.applied > 0) ?? [],
          pages: pages
            .filter((p) => p.check.ok)
            .slice(0, MAX_CITED_PAGES)
            .map((p) => ({
              url: p.url,
              title: p.title,
              text: pageExcerpt(p.text, textAroundLink(body, p.url), article.language),
            })),
          brokenLinks: pages
            .filter((p) => !p.check.ok)
            .map((p) => ({
              url: p.url,
              reason: p.check.reason,
              removed: p.check.gone === true && env.settings.editor_edits,
            })),
          measurements: renderMeasurements(measured),
          meta: { title: article.title, ...metaOf(article) },
          sections: splitSections(html).map((s) => ({ key: s.key, html: withoutAppRel(s.html) })),
          searches,
        }),
      },
    ],
    schema: editorOutputSchema,
    schemaName: "editor_review",
    maxOutputTokens: EDITOR_MAX_OUTPUT_TOKENS,
    signal: env.job.signal,
    ...(searches > 0 ? { webSearch: { maxSearches: searches } } : {}),
  });
}

function metaOf(article: ArticleRow): Record<MetaField, string> {
  return {
    meta_title: article.metaTitle ?? "",
    meta_description: article.metaDescription ?? "",
    slug: article.slug ?? "",
    excerpt: article.excerpt ?? "",
  };
}

/**
 * Loads the pages the draft cites, has the AI editor read it once, applies its edits and takes
 * out links to pages that do not exist. A failing editor does not fail the article: the draft is
 * kept and the report says so.
 */
async function editStage(env: Env) {
  const { db } = env.ctx;
  const article = await loadArticle(env);
  const draft = await currentVersionOf(env, article);
  // An edited version saved by an earlier attempt of this job is reused.
  if (draft.source === "ai_revision" && draft.createdAt >= env.job.job.createdAt) {
    return { version_id: draft.id, reused: true };
  }
  const { editor_edits: mayEdit, search_cap_per_article: cap } = env.settings;
  const pages = await loadPages(citedUrls(env, draft.html), fetchHooks);
  const report: EditorialReport = {
    ...(readReport(article.editorialReport) ?? emptyReport()),
    link_checks: checksOf(pages),
  };

  const canSearch = await roleCanSearch(env.ctx, env.siteId, "editor");
  const searches = canSearch
    ? Math.max(0, Math.min(EDITOR_SEARCHES, cap - report.searches.writer - report.searches.seo))
    : 0;
  let res: Awaited<ReturnType<typeof callEditor>> | null = null;
  let images: Set<string> | undefined;
  if (await roleUsable(env.ctx, env.siteId, "editor")) {
    try {
      const post = await existingPostOf(env, article);
      images = postImages(post);
      res = await guarded(() =>
        callEditor(env, article, draft.html, post, report, pages, searches),
      );
    } catch (err) {
      // A cancel, a shutdown or an error with attempts left goes to the job as usual.
      if (env.job.signal.aborted || !isFinalFailure(env.job as JobContext<unknown>, err)) throw err;
      report.warnings = [
        ...report.warnings,
        `The AI editor could not read the draft: ${userReason(env.job as JobContext<unknown>, err)}`,
      ];
    }
  } else {
    report.warnings = [...report.warnings, NO_EDITOR_WARNING];
  }

  const out = res?.object;
  const edited = applyEdits(
    out ?? { edits: [], meta_edits: [] },
    {
      html: draft.html,
      meta: metaOf(article),
      language: article.language,
      fixedSlug: article.kind === "refresh",
      images,
    },
    mayEdit,
  );
  const cited = citedUrls(env, edited.html);
  const added = await loadPages(
    cited.filter((u) => !report.link_checks[u]),
    fetchHooks,
  );
  report.link_checks = { ...report.link_checks, ...checksOf(added) };
  report.broken_links = cited.flatMap((url) => {
    const c = report.link_checks[url];
    return c && !c.ok ? [{ url, reason: c.reason, removed: mayEdit && c.gone === true }] : [];
  });
  const html = withoutLinks(
    edited.html,
    new Set(report.broken_links.filter((b) => b.removed).map((b) => b.url)),
    sourcesHeadingOf(article),
  );

  if (res && out) {
    report.summary = out.summary.trim();
    report.edits = edited.applied;
    report.blocking = out.needs_person?.trim()
      ? [
          {
            id: "b1",
            kind: "broken_promise",
            section_key: "",
            quote: "",
            problem: out.needs_person.trim(),
            suggestion: "",
            rule_key: null,
            claim_id: null,
            status: "open",
          },
        ]
      : [];
    report.verdict =
      report.blocking.length > 0
        ? "needs_person"
        : edited.applied.length > 0
          ? "revised"
          : "approve";
    report.notes_for_person = [...out.notes_for_person, ...edited.notes];
    const checked = new Set(env.editorRules.map((r) => r.key));
    report.rule_assessment = [
      ...report.rule_assessment.filter((r) => !checked.has(r.rule_key)),
      ...assessRules(env.editorRules, out, edited.notes),
    ];
    report.fact_check = {
      version_id: draft.id,
      at: new Date().toISOString(),
      claims: claimsOf(out.claims, {
        sectionKeys: splitSections(draft.html).map((s) => s.key),
        before: draft.html,
        after: html,
      }),
      searches_used: res.searchesUsed,
      error: null,
    };
    report.searches = {
      ...report.searches,
      fact_check: res.searchesUsed,
      fact_check_search_available: canSearch,
      calls: [
        ...report.searches.calls,
        ...(searches > 0 ? [{ step: "Edit", granted: searches, used: res.searchesUsed }] : []),
      ],
    };
  }

  const versionId = await db.transaction(async (tx) => {
    let id = draft.id;
    if (html !== draft.html) {
      const v = await addVersion(tx, {
        siteId: env.siteId,
        articleId: article.id,
        html,
        source: "ai_revision",
        note:
          edited.applied.length > 0
            ? `Edits by the AI editor: ${edited.applied.length}`
            : "Removed links to pages that do not exist",
      });
      id = v.id;
    }
    await tx
      .update(articles)
      .set({
        metaTitle: edited.meta.meta_title,
        metaDescription: edited.meta.meta_description,
        slug: edited.meta.slug,
        excerpt: edited.meta.excerpt,
        editorialReport: { ...report, final_version_id: id },
        updatedAt: new Date(),
      })
      .where(and(eq(articles.id, article.id), eq(articles.siteId, env.siteId)));
    return id;
  });
  return {
    version_id: versionId,
    verdict: report.verdict,
    edits: edited.applied.length,
    searches: res?.searchesUsed ?? 0,
  };
}

// ---- step 5: ready ----

async function readyStage(env: Env, imageWarnings: readonly string[]) {
  const article = await loadArticle(env);
  const current = await currentVersionOf(env, article);
  const stored = readReport(article.editorialReport) ?? emptyReport();
  const words = articleWords(article, current.html);
  const pv = await getCurrentVersion(env.ctx.db, env.siteId);
  const report: EditorialReport = {
    ...stored,
    warnings: [...new Set([...stored.warnings, ...imageWarnings])],
    generated_at: new Date().toISOString(),
  };
  // Removing a dead link also makes an `ai_revision` version, but it is not the editor's work.
  const revised = report.edits.length > 0;
  await env.ctx.db.transaction(async (tx) => {
    await tx
      .update(articles)
      .set({
        status: "review",
        editorialReport: report,
        attributes: mergeAttributes({
          word_count: words,
          revised,
          editor_verdict: report.verdict,
          playbook_version: pv.number,
        }),
        playbookVersionId: article.playbookVersionId ?? pv.id,
        updatedAt: new Date(),
      })
      .where(and(eq(articles.id, article.id), eq(articles.siteId, env.siteId)));
    await notify(tx, {
      siteId: env.siteId,
      kind: "draft_ready",
      articleId: article.id,
      payload: { title: article.title, word_count: words },
    });
    const record = (type: string, data: Record<string, unknown>) =>
      recordEvent(tx as unknown as typeof env.ctx.db, {
        siteId: env.siteId,
        type,
        subjectType: "article",
        subjectId: article.id,
        data: { version_id: current.id, job_id: env.job.job.id, ...data },
      });
    await record("article.drafted", {
      word_count: words,
      editor_verdict: report.verdict,
      edits: report.edits.length,
    });
    if (revised) await record("article.revised", {});
  });
  return {
    version_id: current.id,
    word_count: words,
    editor_verdict: report.verdict,
    edits: report.edits.length,
  };
}

// ---- the job ----

export function notEnforcedText(items: readonly { claim: string; why: string }[]): string {
  return items.map((i) => `- ${i.claim}${i.why ? `: ${i.why}` : ""}`).join("\n");
}

export async function runWrite(ctx: AppContext, job: JobContext<WritePayload>): Promise<unknown> {
  const { siteId } = job;
  const articleId = job.payload.articleId;
  const first = await getArticle(ctx.db, siteId, articleId);
  if (!first) throw new PermanentJobError("The article no longer exists.", "article_not_found");
  // outline_review: articles paused by the planning step that no longer exists.
  if (!["queued", "working", "failed", "outline_review"].includes(first.status)) {
    // Not marked failed: the article is in a state another flow owns.
    throw new PermanentJobError(
      `The article is "${first.status}", so it cannot be written now.`,
      "wrong_status",
    );
  }

  try {
    await ctx.db
      .update(articles)
      .set({ status: "working", lastJobId: job.job.id, updatedAt: new Date() })
      .where(and(eq(articles.id, articleId), eq(articles.siteId, siteId)));

    const profile = await getSiteProfile(ctx.db, siteId);
    const rules = await getActiveRules(ctx.db, siteId);
    const [idea] = first.ideaId
      ? await ctx.db
          .select()
          .from(ideas)
          .where(and(eq(ideas.siteId, siteId), eq(ideas.id, first.ideaId)))
          .limit(1)
      : [];
    const env: Env = {
      ctx,
      job,
      siteId,
      articleId,
      llm: ctx.llm({ siteId, jobId: job.job.id }),
      profile,
      ownUrls: await ownSiteUrls(ctx.db, siteId, profile),
      site: {
        siteName: profile.site_name,
        siteUrl: profile.site_url,
        audience: profile.audience,
        language: first.language,
        direction: textDirection(first.language),
        topicsToAvoid: profile.topics_to_avoid,
        cta: profile.cta,
      },
      ...routeRules(rules, briefOf(first, idea ?? null)),
      settings: await getSetting(ctx.db, siteId, "writer_settings"),
      guidance: {
        guidelines: (await getSetting(ctx.db, siteId, "editorial_guidelines")).text,
        styleGuide: await getStyleGuideText(ctx.db, siteId),
        voice: await getVoiceRequirementsText(ctx.db, siteId),
      },
      notEnforced: notEnforcedText(await getSetting(ctx.db, siteId, "playbook_not_enforced")),
      idea: idea ?? null,
    };

    await job.step("Write", () => guarded(() => writeStage(env)));
    await job.step("SEO", () => guarded(() => seoStage(env)));
    const images = await job.step("Images", () => imagesStage(env));
    await job.step("Edit", () => guarded(() => editStage(env)));
    const ready = await job.step("Ready", () => guarded(() => readyStage(env, images.warnings)));
    return { article_id: articleId, ...ready };
  } catch (err) {
    if (isFinalFailure(job as JobContext<unknown>, err)) {
      const reason = userReason(job as JobContext<unknown>, err);
      await markArticleFailed(ctx.db, siteId, articleId, reason);
      // A cancel is the user's own action, so it raises nothing. The subject is the job, so the
      // notifications watcher, which looks for failed jobs later, does not raise it again.
      if (!abortReason(job.signal).includes("cancel")) {
        await raiseNotification(ctx.db, {
          siteId,
          kind: "job_failed",
          subjectType: "job",
          subjectId: job.job.id,
          payload: {
            job_type: WRITE_JOB,
            error: reason,
            title: first.title,
            article_id: articleId,
          },
        });
      }
    }
    throw err;
  }
}
