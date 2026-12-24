import { z } from "zod";
import {
  ARTICLE_STATUSES,
  articleStatusSchema,
  commentStatusSchema,
  type RuleTier,
  type VersionSource,
} from "./model.js";

/**
 * Articles: the editorial report (the AI editor's edits, claims and rule assessment),
 * the stored plan of older articles, and the request bodies of the articles API.
 * Model output schemas use `nullable` instead of `optional`, because some providers' structured
 * output modes require every key to be present.
 */

const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1).max(max);

/** Canonical form of a BCP 47 language tag ("en-gb" becomes "en-GB"), or null when invalid. */
export function canonicalLanguageTag(tag: string): string | null {
  try {
    const [c] = Intl.getCanonicalLocales(tag.trim());
    return c ?? null;
  } catch {
    return null;
  }
}

/** Title, target length and notes limits, the same everywhere a person can type them. */
export const TITLE_MIN = 3;
export const TITLE_MAX = 300;
/** The length a person can ask for, in words. */
export const TARGET_WORDS_MIN = 150;
export const TARGET_WORDS_MAX = 8000;
export const targetWordsSchema = z.number().int().min(TARGET_WORDS_MIN).max(TARGET_WORDS_MAX);
export const WRITER_NOTES_MAX = 2000;
export const writerNotesSchema = z.string().trim().max(WRITER_NOTES_MAX);

/**
 * An article's or idea's own language, as a BCP 47 tag. Canonicalised. Null (or left out)
 * means the site's language.
 */
export const languageTagSchema = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .refine((t) => canonicalLanguageTag(t) !== null, { message: "not a valid BCP 47 language tag" })
  .transform((t) => canonicalLanguageTag(t) as string);

// ---- the plan (articles written before the planning step was removed) ----

export const outlineItemSchema = z.object({
  heading: required(200),
  level: z.union([z.literal(2), z.literal(3)]),
  points: z.array(required(600)).max(12),
  target_words: z.number().int().min(0).max(5000),
  /**
   * URLs of the verified sources whose excerpts give this section its material. Plans from
   * before this field existed have none; an editor may leave it empty.
   */
  source_urls: z.array(z.string().trim().min(1).max(2000)).max(8).optional(),
});
export type OutlineItem = z.infer<typeof outlineItemSchema>;

export const planSourceSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  title: text(300),
  use_for: text(600),
});
export type PlanSource = z.infer<typeof planSourceSchema>;

/** A playbook rule the planner chose for this article, with why it applies. */
export const selectedRuleSchema = z.object({
  key: z.string().trim().min(1).max(64),
  reason: text(600),
});
export type SelectedRule = z.infer<typeof selectedRuleSchema>;

export const planInternalLinkSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  anchor_hint: text(200),
  section_heading: text(200),
});
export type PlanInternalLink = z.infer<typeof planInternalLinkSchema>;

export const imageBriefSchema = z.object({
  slot: z.enum(["featured", "section"]),
  section_heading: text(200).nullable(),
  description: required(800),
});
export type ImageBrief = z.infer<typeof imageBriefSchema>;

export const refreshPlanSchema = z.object({
  keep: z.array(required(400)).max(20),
  update: z.array(required(400)).max(20),
  add: z.array(required(400)).max(20),
  remove: z.array(required(400)).max(20),
});
export type RefreshPlan = z.infer<typeof refreshPlanSchema>;

/** What the planning call returns, and what an editor may change at outline review. */
export const editablePlanSchema = z.object({
  angle: required(1000),
  reader_takeaway: required(1000),
  /** A guide for the writer, not a band the article must hit. */
  target_word_count: targetWordsSchema,
  /** Why the planned length differs from the length the brief asked for, or null. */
  length_note: text(1000).nullable().default(null),
  outline: z.array(outlineItemSchema).min(1).max(25),
  sources: z.array(planSourceSchema).max(12),
  internal_links: z.array(planInternalLinkSchema).max(15),
  image_briefs: z.array(imageBriefSchema).max(8),
  refresh: refreshPlanSchema.nullable(),
  /** Playbook rules that apply to this article. The writer gets these in full. */
  selected_rules: z.array(selectedRuleSchema).max(60).default([]),
});
export type EditablePlan = z.output<typeof editablePlanSchema>;
export type EditablePlanInput = z.input<typeof editablePlanSchema>;

export const verifiedSourceSchema = z.object({
  url: z.string(),
  title: z.string(),
  /**
   * The page text the writer may use: one or more passages, chosen for the article's topic and
   * outline, separated by a line with "...". Up to about 4,000 characters.
   */
  excerpt: z.string(),
});
export type VerifiedSource = z.infer<typeof verifiedSourceSchema>;

export const linkCandidateSchema = z.object({ url: z.string(), title: z.string() });
export type LinkCandidate = z.infer<typeof linkCandidateSchema>;

/** The plan as stored in `articles.plan`. */
export const storedPlanSchema = editablePlanSchema.extend({
  verified_sources: z.array(verifiedSourceSchema),
  link_candidates: z.array(linkCandidateSchema),
  /** Site posts the editor's notes ask to link, as the planner read the notes. */
  required_links: z.array(linkCandidateSchema).default([]),
  warnings: z.array(z.string()),
  created_at: z.string(),
  edited_by_editor: z.boolean().default(false),
});
export type StoredPlan = z.output<typeof storedPlanSchema>;
export type StoredPlanInput = z.input<typeof storedPlanSchema>;

// ---- the editorial report ----

/**
 * A problem the editor's edits could not settle. New reports hold at most one, of kind
 * `broken_promise` (the article does not deliver its title) and status `open`. Reports from
 * before the editor edited the text itself hold its reasons for sending the draft back.
 */
export const BLOCKING_KINDS = ["must_rule", "wrong_claim", "broken_promise"] as const;
export type BlockingKind = (typeof BLOCKING_KINDS)[number];

export type BlockingComment = {
  id: string;
  kind: BlockingKind;
  section_key: string;
  /** A short passage of the article the comment is about, or "". */
  quote: string;
  problem: string;
  suggestion: string;
  rule_key: string | null;
  claim_id: string | null;
  /**
   * open: left for the person. handled: the person marked it as dealt with. revised: the writer
   * revised the draft for it (older reports).
   */
  status: "revised" | "open" | "handled";
};

/** Why the editor made an edit. */
export const EDIT_REASONS = ["rule", "claim", "voice", "promise", "length", "link"] as const;
export type EditReason = (typeof EDIT_REASONS)[number];

export const META_FIELDS = ["meta_title", "meta_description", "slug", "excerpt"] as const;
export type MetaField = (typeof META_FIELDS)[number];

/** One change the AI editor made to the draft, as plain text, for the person to see. */
export type AppliedEdit = {
  /** The section changed, or null for a field outside the text. */
  section_key: string | null;
  /** The field changed, for an edit outside the text. */
  field: MetaField | null;
  before: string;
  after: string;
  reason_kind: EditReason;
  rule_key: string | null;
  reason: string;
};

/** A note for the person: a suggestion not applied, taste, something only a person can add. */
export type PersonNote = {
  section_key: string | null;
  quote: string;
  note: string;
  rule_key: string | null;
};

// ---- the claims ----

/** The kinds of claim the editor reports on: the specific, high-risk ones. */
export const FACT_CLAIM_KINDS = [
  "figure",
  "date",
  "name",
  "quotation",
  "study",
  "health",
  "safety",
  "law",
  "money",
  /** The site's own experience ("we tried"): only the site's posts or the person's notes support it. */
  "first_hand",
  "other",
] as const;
export type FactClaimKind = (typeof FACT_CLAIM_KINDS)[number];

/**
 * supported: a source states it (with its URL). contradicted: a source says otherwise (the note
 * says what). not_found: nothing was found either way.
 */
export const FACT_STATUSES = ["supported", "contradicted", "not_found"] as const;
export type FactStatus = (typeof FACT_STATUSES)[number];

/**
 * Where a claim was checked. writer_source: a page the article cites (in older reports, a page the
 * writer found). "none" means it was not checked; the note says why.
 */
export const CHECKED_AGAINST = [
  "writer_source",
  "site_post",
  "person_notes",
  "search",
  "none",
] as const;
export type CheckedAgainst = (typeof CHECKED_AGAINST)[number];

export type FactCheckClaim = {
  /** Set by the app, for example "f3". */
  id: string;
  /** The claim as the article states it (a short quote or close paraphrase). */
  claim: string;
  kind: FactClaimKind;
  status: FactStatus;
  /** The page that supports or contradicts it, or null. */
  source_url: string | null;
  /** What the source says, or why nothing was found. */
  note: string;
  checked_against: CheckedAgainst | null;
  /** The section of the article the claim is in, when the editor named one. */
  section_key: string | null;
  /**
   * False when an edit (or, in older reports, a revision) took the claim out of the article.
   */
  in_final?: boolean;
};

/** The risky claims of the draft as the editor checked them. */
export type FactCheckReport = {
  /** The version that was checked (the writer's draft). */
  version_id: string;
  at: string;
  claims: FactCheckClaim[];
  searches_used: number;
  /** Why the check failed, in reports from when it was its own step; else null. */
  error: string | null;
};

/**
 * One rule against the edited article. The editor names the rules still missed and the ones that
 * do not apply; the app counts the rest as met and adds each rule's tier at that time.
 */
export const RULE_RESULTS = ["met", "missed", "not_applicable"] as const;
export type RuleResult = (typeof RULE_RESULTS)[number];
export type RuleAssessment = {
  rule_key: string;
  tier: RuleTier;
  result: RuleResult;
  /** A short reason, or "". */
  reason: string;
};

/**
 * Where a voice example came from:
 * - site_post: a post synced from the site;
 * - reference_text: a text a person added by hand (pasted, or fetched once from a URL); an
 *   example of voice only, often from another site;
 * - app_article: an article written in this app and pushed to the site.
 */
export const EXEMPLAR_KINDS = ["site_post", "reference_text", "app_article"] as const;
export type ExemplarKind = (typeof EXEMPLAR_KINDS)[number];

/**
 * A text given to the writer as an example of voice. Order of preference: pinned examples
 * (pinned posts and pinned reference texts), then pushed app articles (those a person edited
 * first), then synced posts chosen automatically, then none.
 */
export type Exemplar = {
  kind: ExemplarKind;
  /** The post, reference text or article id. */
  id: string;
  title: string;
  url: string | null;
  /** True when a person pinned it; false when chosen automatically. */
  pinned: boolean;
  /** For reference texts: what to take from it, in the person's words ("" when none). */
  note: string;
};

/** How the writer answered a request of the SEO specialist. */
export const SEO_ANSWERS = ["done", "adapted", "declined"] as const;
export type SeoAnswer = (typeof SEO_ANSWERS)[number];

/** One change the SEO specialist asked the writer for, and what came of it. */
export type SeoRequest = {
  /** The place in the article, in the specialist's words. */
  where: string;
  problem: string;
  /** What the change should achieve. */
  change: string;
  /** The playbook rules the change serves. */
  rule_keys: string[];
  impact: "high" | "medium";
  /** Null when the writer gave no answer. */
  answer: SeoAnswer | null;
  /** The writer's note with the answer, or "". */
  note: string;
  /** The writer's edits for this request that are in the text. */
  applied: number;
  /** The writer's edits for it that could not be applied, as plain text. */
  not_applied: string[];
};

/** The SEO specialist's reading of the draft. */
export type SeoReport = {
  assessment: string;
  requests: SeoRequest[];
  /** What only the site's owner can supply. */
  for_person: string[];
  /** False while the writer has not answered the requests, or when that call failed. */
  answered: boolean;
};

/** Hosted web searches used for one article. */
export type SearchUsage = {
  /** `writer_settings.searches_per_article` when the article was written. */
  budget: number;
  /** `writer_settings.search_cap_per_article`: the most searches the article may use in all. */
  cap: number | null;
  writer: number;
  /** Searches the SEO specialist used. 0 in reports from before that step. */
  seo: number;
  /** Searches the AI editor used to check claims (in older reports, the fact check). */
  fact_check: number;
  /** False when the provider of the role has no hosted search, so none could run. */
  writer_search_available: boolean;
  fact_check_search_available: boolean;
  /** One row per call that could search: its job step, its allowance and its use. */
  calls: SearchCall[];
};

export type SearchCall = { step: string; granted: number; used: number };

/** A page the writer found by its own web search. */
export type WriterSource = {
  url: string;
  title: string;
  /** The passage the writer cited, when the provider returns it; else null. */
  snippet: string | null;
};

/**
 * A playbook rule for the person rather than the writer: a writer rule that needs input only a
 * person can give, when the brief has none. Reports from before the before-push step also list
 * publisher rules (`reason: "publisher"`).
 */
export type PersonRule = {
  key: string;
  title: string;
  body: string;
  reason: "publisher" | "needs_input";
  /** What the person could add, from the rule's `person_input`. Null when nothing. */
  suggestion: string | null;
};

/**
 * How far over the requested length an article may run before the editor notes it: a budget, not
 * a gate. 0.1 is 10%.
 */
export const LENGTH_TOLERANCE = 0.1;

/**
 * - approve: the editor read the draft and changed nothing.
 * - revised: the editor's edits were applied (in older reports, the writer revised the draft).
 * - needs_person: the editor found a problem edits cannot repair.
 * - not_reviewed: no editor read it (no editor model, or it failed).
 */
export const EDITOR_VERDICTS = ["approve", "revised", "needs_person", "not_reviewed"] as const;
export type EditorVerdict = (typeof EDITOR_VERDICTS)[number];

/** A cited page that did not load, and whether the app took the link out of the text. */
export type BrokenLink = { url: string; reason: string; removed: boolean };

/** Stored in `articles.editorial_report`. Nothing in it blocks a push. */
export type EditorialReport = {
  verdict: EditorVerdict;
  /** The editor's summary ("" when it did not read). */
  summary: string;
  /** What the editor changed, in order. [] in older reports. */
  edits: AppliedEdit[];
  blocking: BlockingComment[];
  notes_for_person: PersonNote[];
  /** The risky claims the editor checked, or null when it did not read. */
  fact_check: FactCheckReport | null;
  /** The SEO specialist's reading, or null when it did not read (and in older reports). */
  seo: SeoReport | null;
  /** Every rule the SEO specialist and the editor had, for rule health. */
  rule_assessment: RuleAssessment[];
  /** Only in older reports: the share of rules met. Null in new ones. */
  score: number | null;
  /** The writer's free-text note to the editor ("" when none). */
  writer_note: string;
  /** The AI version this report is about. */
  final_version_id: string | null;
  warnings: string[];
  searches: SearchUsage;
  /** The voice examples the writer had. [] when none was available. */
  exemplars: Exemplar[];
  /** Pages the writer found by its own searches. */
  writer_sources: WriterSource[];
  /** Cited pages that did not load. */
  broken_links: BrokenLink[];
  /** Playbook rules that need something from the person, shown with the article. */
  person_rules: PersonRule[];
  /** Links the writing job tried to load, by URL: whether it loaded and why not. */
  link_checks: Record<string, LinkCheck>;
  generated_at: string;
  /** Set when writing failed for good. A plain sentence for the editor. */
  error?: string;
};

export type LinkCheck = {
  ok: boolean;
  reason: string;
  checked_at: string;
  /** True when the page does not exist, not merely did not answer: the app removes such links. */
  gone?: boolean;
};

/** Readable labels of `article_versions.source`, returned with each version as `source_label`. */
export const VERSION_SOURCE_LABELS: Record<VersionSource, string> = {
  ai_draft: "First draft by the writer",
  ai_seo: "Changed by the writer for SEO",
  ai_revision: "Edited by the AI editor",
  ai_rewrite: "Accepted AI suggestion",
  human_edit: "Edited by hand",
  restore: "Restored from an earlier version",
  import: "Imported from WordPress",
};

export function versionSourceLabel(source: string): string {
  return (VERSION_SOURCE_LABELS as Record<string, string>)[source] ?? source;
}

// ---- requests ----

/** One status or several, comma separated (`review,failed`). Parsed to a non-empty list. */
const statusListSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .transform((s) => s.split(",").map((x) => x.trim()))
  .pipe(z.array(articleStatusSchema).min(1).max(ARTICLE_STATUSES.length));

export const articleListQuerySchema = z.object({
  status: statusListSchema.optional(),
  view: z.enum(["drafts", "published"]).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type ArticleListQuery = z.infer<typeof articleListQuerySchema>;

export const createArticleBodySchema = z.object({
  title: z.string().trim().min(TITLE_MIN).max(TITLE_MAX),
  target_keyword: text(200).optional(),
  angle: text(1000).optional(),
  /** Left out or null: the default in Settings, Writing. */
  target_words: targetWordsSchema.nullable().optional(),
  writer_notes: writerNotesSchema.nullable().optional(),
  /** BCP 47 tag. Left out or null: the site's language (or the idea's, when made from one). */
  language: languageTagSchema.nullable().optional(),
  /** Write a new article although a post already ranks for the keyword. */
  allow_overlap: z.boolean().optional(),
});

/** Whether a published post can be refreshed now, and what the refresh would start with. */
export const refreshOptionsSchema = z.object({
  state: z.enum(["ready", "open", "not_pushed", "post_not_synced", "post_not_published"]),
  /** False when no model can write. */
  writer_ready: z.boolean(),
  /** Set when the state is "open": the refresh draft in progress. */
  open_article_id: z.string().nullable(),
  /** The length and notes the refresh starts with when nothing else is typed. */
  default_words: z.number().int(),
  notes: z.string(),
});
export type RefreshOptions = z.infer<typeof refreshOptionsSchema>;

export const startRefreshBodySchema = z.object({
  target_words: targetWordsSchema.nullable().optional(),
  notes: writerNotesSchema.optional(),
});
export type StartRefreshBody = z.infer<typeof startRefreshBodySchema>;

export const saveContentBodySchema = z
  .object({
    /** The article's `revision` as the editor last saw it. This is what is compared. */
    base_revision: z.number().int().min(0).max(2_000_000_000),
    /** Accepted for compatibility. Not compared. */
    base_version_id: z.uuid().nullable().optional(),
    html: z.string().max(1_000_000).optional(),
    /**
     * Always add a version for changed text, never merge into the person's recent one. Sent when
     * they keep their text in a conflict, so the text it replaces stays in the version history.
     */
    force_new_version: z.boolean().optional(),
    title: z.string().trim().min(TITLE_MIN).max(TITLE_MAX).optional(),
    excerpt: text(1000).optional(),
    meta_title: text(300).optional(),
    meta_description: text(500).optional(),
    slug: text(200).optional(),
  })
  .strict();
export type SaveContentBody = z.infer<typeof saveContentBodySchema>;

/**
 * POST /api/articles/:id/retry. When a person edited the text or details since the writer last
 * ran, the answer is 409 `has_edits` unless `replace_edits` is true.
 */
export const retryArticleBodySchema = z.object({ replace_edits: z.boolean().optional() }).strict();
export type RetryArticleBody = z.infer<typeof retryArticleBodySchema>;

const termName = z.string().trim().min(1).max(200);

/**
 * PATCH /api/articles/:id: article details other than the text. Only the fields given change.
 * Categories and tags are names; they are matched to WordPress terms at push time (missing tags
 * are created there, missing categories are reported as a push warning, never created).
 */
export const patchArticleBodySchema = z
  .object({
    /** When given, compared like `PUT /content`: 409 `stale_version` when it is not current. */
    base_revision: z.number().int().min(0).max(2_000_000_000).optional(),
    target_keyword: text(200).optional(),
    secondary_keywords: z.array(required(200)).max(20).optional(),
    slug: text(200).optional(),
    meta_title: text(300).optional(),
    meta_description: text(500).optional(),
    categories: z.array(termName).max(20).optional(),
    tags: z.array(termName).max(40).optional(),
    /** Target length in words for the writer; null clears it. */
    target_word_count: targetWordsSchema.nullable().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).some((k) => k !== "base_revision"), {
    message: "nothing to change",
  });
export type PatchArticleBody = z.infer<typeof patchArticleBodySchema>;

/** POST /api/articles/:id/push. Nothing editorial blocks a push. */
export const pushBodySchema = z
  .object({
    /** The revision the editor saw. When given and not current: 409 `stale_version`. */
    base_revision: z.number().int().min(0).max(2_000_000_000).optional(),
  })
  .strict();
export type PushBody = z.infer<typeof pushBodySchema>;

const sectionKey = z.string().trim().min(1).max(120);

export const createCommentBodySchema = z.object({
  section_key: sectionKey,
  quote: text(2000).optional(),
  body: required(4000),
});
export const patchCommentBodySchema = z
  .object({ body: required(4000).optional(), status: commentStatusSchema.optional() })
  .refine((b) => b.body !== undefined || b.status !== undefined, { message: "nothing to change" });

/**
 * PATCH /api/articles/:id/blocking. A point is named by its place in the report; `id`, `problem`,
 * `quote` and `generated_at` must still match, or the answer is 409 `point_changed`.
 */
export const patchBlockingBodySchema = z
  .object({
    index: z.number().int().min(0).max(500),
    id: z.string().max(200),
    problem: z.string().max(20_000),
    quote: z.string().max(20_000),
    generated_at: z.string().max(100),
    status: z.enum(["open", "handled"]),
  })
  .strict();
export type PatchBlockingBody = z.infer<typeof patchBlockingBodySchema>;

export const rewriteTargetSchema = z.object({
  section_key: sectionKey,
  quote: text(2000).optional(),
  instruction: required(4000),
});
export const rewriteBodySchema = z
  .object({
    targets: z.array(rewriteTargetSchema).max(30).optional(),
    comment_ids: z.array(z.uuid()).max(30).optional(),
    general_instruction: text(4000).optional(),
  })
  .refine(
    (b) =>
      (b.targets?.length ?? 0) > 0 ||
      (b.comment_ids?.length ?? 0) > 0 ||
      (b.general_instruction ?? "") !== "",
    { message: "give targets, comment_ids or general_instruction" },
  );
export type RewriteBody = z.infer<typeof rewriteBodySchema>;

export const exportQuerySchema = z.object({ format: z.enum(["html", "md"]).default("html") });

/** Most hosted web searches per article a site may allow. */
export const MAX_SEARCHES_PER_ARTICLE = 20;
export const DEFAULT_SEARCHES_PER_ARTICLE = 3;
export const DEFAULT_SEO_SEARCHES_PER_ARTICLE = 2;
/** Most posts a site may pin as voice examples. */
export const MAX_EXEMPLAR_POSTS = 3;
/** Pinned voice examples used at most, pinned posts and pinned reference texts together. */
export const MAX_PINNED_EXEMPLARS = 3;
export const MAX_SEARCH_CAP_PER_ARTICLE = 50;
export const DEFAULT_SEARCH_CAP_PER_ARTICLE = 10;

export const DEFAULT_ARTICLE_WORDS = 1000;

const writerSettingsFields = z.object({
  default_words: targetWordsSchema
    .default(DEFAULT_ARTICLE_WORDS)
    .describe(
      "Target length of an article when its idea sets none. A refresh starts from the post's own length when that is longer.",
    ),
  auto_generate_images: z
    .boolean()
    .describe(
      "Let the writer generate a featured image proposal when the image library has no fit. Costs money per article.",
    ),
  editor_edits: z
    .boolean()
    .default(true)
    .describe(
      "Let the AI editor change the draft. When off, it reads the draft and lists its suggestions as notes, and the text stays as the writer wrote it.",
    ),
  searches_per_article: z
    .number()
    .int()
    .min(0)
    .max(MAX_SEARCHES_PER_ARTICLE)
    .default(DEFAULT_SEARCHES_PER_ARTICLE)
    .describe(
      "Web searches the writer may run for one article. Each search costs money. 0 turns the writer's searching off.",
    ),
  seo_searches_per_article: z
    .number()
    .int()
    .min(0)
    .max(MAX_SEARCHES_PER_ARTICLE)
    .default(DEFAULT_SEO_SEARCHES_PER_ARTICLE)
    .describe(
      "Web searches the SEO specialist may run for one article, to see what ranks for the target phrase. Each search costs money. 0 turns them off.",
    ),
  search_cap_per_article: z
    .number()
    .int()
    .min(0)
    .max(MAX_SEARCH_CAP_PER_ARTICLE)
    .default(DEFAULT_SEARCH_CAP_PER_ARTICLE)
    .describe(
      "The most web searches one article may use in all: the writer, the SEO specialist and the AI editor. Each search adds many input tokens to the call it runs in.",
    ),
  exemplar_post_ids: z
    .array(z.uuid())
    .max(MAX_EXEMPLAR_POSTS)
    .default([])
    .describe(
      "Synced posts pinned as examples of the site's voice. Pinned reference texts count too, up to three in all. With none pinned, the app uses up to three articles pushed from this app (those a person edited first), then related recent posts.",
    ),
});

/**
 * Stored under the settings key `writer_settings`. Values from before `editor_edits` still parse:
 * `editor_rounds: 0` meant that the editor only reports, and the other old keys are dropped.
 */
export const writerSettingsSchema = z.preprocess(
  (v) =>
    v && typeof v === "object" && !("editor_edits" in v) && "editor_rounds" in v
      ? { ...v, editor_edits: v.editor_rounds !== 0 }
      : v,
  writerSettingsFields,
);
export type WriterSettings = z.output<typeof writerSettingsSchema>;

export const DEFAULT_WRITER_SETTINGS: WriterSettings = {
  default_words: DEFAULT_ARTICLE_WORDS,
  auto_generate_images: false,
  editor_edits: true,
  searches_per_article: DEFAULT_SEARCHES_PER_ARTICLE,
  seo_searches_per_article: DEFAULT_SEO_SEARCHES_PER_ARTICLE,
  search_cap_per_article: DEFAULT_SEARCH_CAP_PER_ARTICLE,
  exemplar_post_ids: [],
};

/**
 * Stored under the settings key `editorial_guidelines`: the site's own editorial standards,
 * given to the writer and the editor. The default text comes from a seed file on the server.
 */
export const editorialGuidelinesSchema = z.object({ text: z.string().trim().max(20_000) });
export type EditorialGuidelines = z.infer<typeof editorialGuidelinesSchema>;

export const experimentTagBodySchema = z.object({
  experiment_id: z.uuid(),
  /** The group this article belongs to in the experiment. null removes the tag. */
  value: z.string().trim().min(1).max(100).nullable(),
});
export type ExperimentTagBody = z.infer<typeof experimentTagBodySchema>;
