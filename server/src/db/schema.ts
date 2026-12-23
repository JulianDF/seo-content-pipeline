import type {
  ArticleKind,
  ArticleStatus,
  ChangeAction,
  ChangeStatus,
  ClusterStatus,
  CommentStatus,
  ConnectionKind,
  ConnectionStatus,
  DocumentKind,
  DocumentSource,
  Effort,
  EvidenceLevel,
  ExperimentStatus,
  IdeaStatus,
  ImageOrigin,
  ImageSlot,
  ImageStatus,
  JobStatus,
  JobStep,
  LlmCallStatus,
  ModelRole,
  NotificationStatus,
  ProposalSource,
  ProposalStatus,
  Provider,
  RuleActor,
  RuleCategory,
  RuleOrigin,
  RuleStatus,
  RuleTier,
  SignalKind,
  StyleNoteOrigin,
  StyleNoteStatus,
  StyleProposalAction,
  StyleProposalStatus,
  SuggestionStatus,
  UserRole,
  VersionSource,
} from "@scp/shared";
import type { SourceAction, SourceSuggestionStatus, WatchEntry } from "@scp/shared/playbook";
import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const siteId = () =>
  uuid("site_id")
    .notNull()
    .references(() => sites.id);

export const sites = pgTable("sites", {
  id: id(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const users = pgTable("users", {
  id: id(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").$type<UserRole>().notNull(),
  /** Set when an admin disables the account. A disabled user cannot sign in. */
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** `id` stores the SHA-256 hash of the session token, never the token itself. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_expires_at_idx").on(t.expiresAt)],
);

export const settings = pgTable(
  "settings",
  {
    siteId: siteId(),
    key: text("key").notNull(),
    value: jsonb("value").$type<unknown>().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.key] })],
);

export const providerCredentials = pgTable(
  "provider_credentials",
  {
    id: id(),
    siteId: siteId(),
    provider: text("provider").$type<Provider>().notNull(),
    ciphertext: text("ciphertext").notNull(),
    last4: text("last4").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("provider_credentials_site_provider_uq").on(t.siteId, t.provider)],
);

export const modelRoles = pgTable(
  "model_roles",
  {
    siteId: siteId(),
    role: text("role").$type<ModelRole>().notNull(),
    provider: text("provider").$type<Provider>().notNull(),
    model: text("model").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Thinking effort for text roles ("low", "medium", "high"). Null: the role's default. */
    effort: text("effort").$type<Effort>(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.role] })],
);

export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    siteId: siteId(),
    type: text("type").notNull(),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb("result").$type<unknown>(),
    error: jsonb("error").$type<unknown>(),
    steps: jsonb("steps").$type<JobStep[]>().notNull().default([]),
    currentStep: text("current_step"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    timeoutSeconds: integer("timeout_seconds").notNull().default(900),
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("jobs_status_run_after_idx").on(t.status, t.runAfter),
    index("jobs_subject_idx").on(t.subjectType, t.subjectId),
  ],
);

export const events = pgTable(
  "events",
  {
    id: id(),
    siteId: siteId(),
    type: text("type").notNull(),
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("events_site_created_idx").on(t.siteId, t.createdAt),
    index("events_subject_idx").on(t.subjectType, t.subjectId),
  ],
);

export const llmCalls = pgTable(
  "llm_calls",
  {
    id: id(),
    siteId: siteId(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    /** The job step the call was made in (for example "Editor round 2"), or null. */
    step: text("step"),
    role: text("role").$type<ModelRole>().notNull(),
    provider: text("provider").$type<Provider>().notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens"),
    /** Includes thinking tokens, which are billed as output. */
    outputTokens: integer("output_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    /** Input tokens written to the provider's prompt cache, when reported. */
    cacheWriteTokens: integer("cache_write_tokens"),
    /** The share of output tokens spent thinking, when the provider reports it. */
    thinkingTokens: integer("thinking_tokens"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    durationMs: integer("duration_ms"),
    status: text("status").$type<LlmCallStatus>().notNull(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("llm_calls_site_created_idx").on(t.siteId, t.createdAt)],
);

// ---------------------------------------------------------------------------------------------
// Content pipeline tables. Every table has site_id. Modules own the logic, this file owns shape.
// ---------------------------------------------------------------------------------------------

const ts = (name: string) => timestamp(name, { withTimezone: true });
const json = <T>(name: string) => jsonb(name).$type<T>();

export const documents = pgTable(
  "documents",
  {
    id: id(),
    siteId: siteId(),
    kind: text("kind").$type<DocumentKind>().notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    source: text("source").$type<DocumentSource>().notNull(),
    filename: text("filename"),
    /**
     * Structured settings derived from the document, for kinds that have them. For a voice
     * profile: the checkable voice attributes (`VoiceAttributes` in modules/voice). Null when none.
     */
    attributes: json<Record<string, unknown>>("attributes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("documents_site_kind_idx").on(t.siteId, t.kind)],
);

/**
 * Texts a person adds as examples of voice (pasted, or fetched once from a URL). The writer takes
 * voice and rhythm from them, never content. See `ReferenceText` in @scp/shared/style-guide.
 */
export const referenceTexts = pgTable(
  "reference_texts",
  {
    id: id(),
    siteId: siteId(),
    label: text("label").notNull(),
    note: text("note").notNull().default(""),
    sourceUrl: text("source_url"),
    text: text("text").notNull(),
    wordCount: integer("word_count").notNull().default(0),
    pinned: boolean("pinned").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("reference_texts_site_idx").on(t.siteId)],
);

export const connections = pgTable(
  "connections",
  {
    id: id(),
    siteId: siteId(),
    kind: text("kind").$type<ConnectionKind>().notNull(),
    /** Non-secret settings only. Secrets go in secretCiphertext. */
    config: json<Record<string, unknown>>("config").notNull().default({}),
    secretCiphertext: text("secret_ciphertext"),
    status: text("status").$type<ConnectionStatus>().notNull().default("unknown"),
    lastCheckedAt: ts("last_checked_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("connections_site_kind_uq").on(t.siteId, t.kind)],
);

export const schedules = pgTable(
  "schedules",
  {
    id: id(),
    siteId: siteId(),
    key: text("key").notNull(),
    jobType: text("job_type").notNull(),
    payload: json<Record<string, unknown>>("payload").notNull().default({}),
    intervalSeconds: integer("interval_seconds").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    nextRunAt: ts("next_run_at").notNull().defaultNow(),
    lastRunAt: ts("last_run_at"),
    lastJobId: uuid("last_job_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("schedules_site_key_uq").on(t.siteId, t.key),
    index("schedules_due_idx").on(t.enabled, t.nextRunAt),
  ],
);

export const embeddings = pgTable(
  "embeddings",
  {
    id: id(),
    siteId: siteId(),
    subjectType: text("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    model: text("model").notNull(),
    dims: integer("dims").notNull(),
    vector: real("vector").array().notNull(),
    textHash: text("text_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("embeddings_subject_model_uq").on(t.subjectType, t.subjectId, t.model),
    index("embeddings_site_type_idx").on(t.siteId, t.subjectType),
  ],
);

export const signalSources = pgTable("signal_sources", {
  id: id(),
  siteId: siteId(),
  name: text("name").notNull(),
  format: text("format").notNull(),
  mapping: json<Record<string, unknown>>("mapping").notNull().default({}),
  weight: real("weight").notNull().default(1),
  rowCount: integer("row_count").notNull().default(0),
  filename: text("filename"),
  status: text("status").notNull().default("ready"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const signalRows = pgTable(
  "signal_rows",
  {
    id: id(),
    siteId: siteId(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => signalSources.id, { onDelete: "cascade" }),
    term: text("term").notNull(),
    kind: text("kind").$type<SignalKind>().notNull(),
    weight: real("weight").notNull().default(1),
    volume: integer("volume"),
    url: text("url"),
    extra: json<Record<string, unknown>>("extra").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("signal_rows_site_source_idx").on(t.siteId, t.sourceId),
    index("signal_rows_site_kind_idx").on(t.siteId, t.kind),
  ],
);

export const topicClusters = pgTable("topic_clusters", {
  id: id(),
  siteId: siteId(),
  name: text("name").notNull(),
  summary: text("summary").notNull().default(""),
  score: real("score").notNull().default(0),
  terms: json<unknown[]>("terms").notNull().default([]),
  evidence: json<unknown>("evidence").notNull().default({}),
  status: text("status").$type<ClusterStatus>().notNull().default("active"),
  runId: uuid("run_id"),
  generatedAt: ts("generated_at").notNull().defaultNow(),
  createdAt: createdAt(),
});

export const wpPosts = pgTable(
  "wp_posts",
  {
    id: id(),
    siteId: siteId(),
    wpId: integer("wp_id").notNull(),
    url: text("url").notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    excerpt: text("excerpt").notNull().default(""),
    contentText: text("content_text").notNull().default(""),
    /** Sanitised rendered HTML, capped at 300 KB. Null when absent or too large. */
    contentHtml: text("content_html"),
    wordCount: integer("word_count").notNull().default(0),
    status: text("status").notNull(),
    publishedAt: ts("published_at"),
    modifiedAt: ts("modified_at"),
    categories: json<unknown[]>("categories").notNull().default([]),
    tags: json<unknown[]>("tags").notNull().default([]),
    syncedAt: ts("synced_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [unique("wp_posts_site_wp_uq").on(t.siteId, t.wpId)],
);

export const ideas = pgTable(
  "ideas",
  {
    id: id(),
    siteId: siteId(),
    title: text("title").notNull(),
    angle: text("angle").notNull().default(""),
    targetKeyword: text("target_keyword").notNull(),
    secondaryKeywords: json<string[]>("secondary_keywords").notNull().default([]),
    intent: text("intent").notNull().default(""),
    clusterId: uuid("cluster_id").references(() => topicClusters.id, { onDelete: "set null" }),
    kind: text("kind").$type<ArticleKind>().notNull().default("new"),
    refreshPostId: uuid("refresh_post_id").references(() => wpPosts.id),
    evidence: json<unknown>("evidence").notNull().default({}),
    score: real("score").notNull().default(0),
    status: text("status").$type<IdeaStatus>().notNull().default("open"),
    /** BCP 47 tag the article is written in. Null means the site's language. */
    language: text("language"),
    rejectReason: text("reject_reason"),
    rejectNote: text("reject_note"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("ideas_site_status_idx").on(t.siteId, t.status)],
);

export const articles = pgTable(
  "articles",
  {
    id: id(),
    siteId: siteId(),
    ideaId: uuid("idea_id").references(() => ideas.id, { onDelete: "set null" }),
    kind: text("kind").$type<ArticleKind>().notNull().default("new"),
    refreshPostId: uuid("refresh_post_id").references(() => wpPosts.id),
    title: text("title").notNull(),
    slug: text("slug").notNull().default(""),
    status: text("status").$type<ArticleStatus>().notNull().default("queued"),
    targetKeyword: text("target_keyword").notNull().default(""),
    language: text("language").notNull().default("en"),
    plan: json<unknown>("plan"),
    currentVersionId: uuid("current_version_id"),
    excerpt: text("excerpt").notNull().default(""),
    metaTitle: text("meta_title").notNull().default(""),
    metaDescription: text("meta_description").notNull().default(""),
    /** The AI editor's rounds, the writer's notes and warnings (`EditorialReport`). */
    editorialReport: json<unknown>("editorial_report"),
    playbookVersionId: uuid("playbook_version_id"),
    attributes: json<Record<string, unknown>>("attributes").notNull().default({}),
    wpPostId: integer("wp_post_id"),
    wpUrl: text("wp_url"),
    wpEditUrl: text("wp_edit_url"),
    pushedAt: ts("pushed_at"),
    pushState: json<unknown>("push_state"),
    lastJobId: uuid("last_job_id"),
    /** Bumped on every successful content save. Editors send it back as `base_revision`. */
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("articles_site_status_idx").on(t.siteId, t.status)],
);

export const articleVersions = pgTable(
  "article_versions",
  {
    id: id(),
    siteId: siteId(),
    articleId: uuid("article_id")
      .notNull()
      .references(() => articles.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    html: text("html").notNull(),
    source: text("source").$type<VersionSource>().notNull(),
    note: text("note").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [unique("article_versions_article_number_uq").on(t.articleId, t.number)],
);

export const articleComments = pgTable(
  "article_comments",
  {
    id: id(),
    siteId: siteId(),
    articleId: uuid("article_id")
      .notNull()
      .references(() => articles.id, { onDelete: "cascade" }),
    versionId: uuid("version_id"),
    anchor: json<unknown>("anchor").notNull().default({}),
    body: text("body").notNull(),
    status: text("status").$type<CommentStatus>().notNull().default("open"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    /** Soft delete: the row stays for the learning loops, the API hides it. */
    deletedAt: ts("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("article_comments_article_idx").on(t.articleId)],
);

export const suggestions = pgTable(
  "suggestions",
  {
    id: id(),
    siteId: siteId(),
    articleId: uuid("article_id")
      .notNull()
      .references(() => articles.id, { onDelete: "cascade" }),
    baseVersionId: uuid("base_version_id"),
    commentId: uuid("comment_id"),
    sectionKey: text("section_key").notNull(),
    originalHtml: text("original_html").notNull(),
    proposedHtml: text("proposed_html").notNull(),
    summary: text("summary").notNull().default(""),
    status: text("status").$type<SuggestionStatus>().notNull().default("pending"),
    /** The rewrite job that made it. With `section_key` it makes the insert idempotent. */
    jobId: uuid("job_id"),
    /** What the editor asked for. */
    instruction: text("instruction"),
    decidedAt: ts("decided_at"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("suggestions_article_idx").on(t.articleId),
    uniqueIndex("suggestions_job_section_uq").on(t.jobId, t.sectionKey),
  ],
);

export const images = pgTable(
  "images",
  {
    id: id(),
    siteId: siteId(),
    storagePath: text("storage_path").notNull(),
    mediaType: text("media_type").notNull(),
    width: integer("width"),
    height: integer("height"),
    bytes: integer("bytes").notNull(),
    sha256: text("sha256").notNull(),
    origin: text("origin").$type<ImageOrigin>().notNull(),
    status: text("status").$type<ImageStatus>().notNull().default("pending"),
    description: text("description").notNull().default(""),
    altText: text("alt_text").notNull().default(""),
    tags: json<string[]>("tags").notNull().default([]),
    /** Which of description, alt_text and tags a person edited. Catalogue runs keep those. */
    editedFields: json<string[]>("edited_fields").notNull().default([]),
    /** For a proposal: the article (and section) it was generated for. */
    proposalArticleId: uuid("proposal_article_id"),
    proposalSectionKey: text("proposal_section_key"),
    prompt: text("prompt"),
    model: text("model"),
    wpMediaId: integer("wp_media_id"),
    sourceUrl: text("source_url"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("images_site_sha_uq").on(t.siteId, t.sha256)],
);

export const articleImages = pgTable(
  "article_images",
  {
    id: id(),
    siteId: siteId(),
    articleId: uuid("article_id")
      .notNull()
      .references(() => articles.id, { onDelete: "cascade" }),
    imageId: uuid("image_id")
      .notNull()
      .references(() => images.id, { onDelete: "cascade" }),
    slot: text("slot").$type<ImageSlot>().notNull(),
    sectionKey: text("section_key"),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("article_images_article_idx").on(t.articleId)],
);

export const playbookRules = pgTable(
  "playbook_rules",
  {
    id: id(),
    siteId: siteId(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    category: text("category").$type<RuleCategory>().notNull(),
    /** Who acts on the rule: writer, planner or publisher. */
    actedBy: text("acted_by").$type<RuleActor>().notNull().default("writer"),
    /** How much the rule matters: must, should or nice. Rows from before 0013 read as should. */
    tier: text("tier").$type<RuleTier>().notNull().default("should"),
    /** What only a person can supply for the rule to apply; "" when nothing. */
    personInput: text("person_input").notNull().default(""),
    why: text("why").notNull().default(""),
    appliesTo: text("applies_to").notNull().default(""),
    setAsideWhen: text("set_aside_when").notNull().default(""),
    evidenceLevel: text("evidence_level")
      .$type<EvidenceLevel>()
      .notNull()
      .default("practitioner_consensus"),
    sources: json<unknown[]>("sources").notNull().default([]),
    evidence: json<unknown>("evidence").notNull().default({}),
    status: text("status").$type<RuleStatus>().notNull().default("active"),
    origin: text("origin").$type<RuleOrigin>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("playbook_rules_site_key_uq").on(t.siteId, t.key)],
);

export const playbookVersions = pgTable(
  "playbook_versions",
  {
    id: id(),
    siteId: siteId(),
    number: integer("number").notNull(),
    snapshot: json<unknown>("snapshot").notNull(),
    proposalId: uuid("proposal_id"),
    note: text("note").notNull().default(""),
    /** What changed against the previous version (`VersionChangeSummary`). Null before 0014. */
    changeSummary: json<unknown>("change_summary"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [unique("playbook_versions_site_number_uq").on(t.siteId, t.number)],
);

export const playbookProposals = pgTable("playbook_proposals", {
  id: id(),
  siteId: siteId(),
  source: text("source").$type<ProposalSource>().notNull(),
  summary: text("summary").notNull().default(""),
  status: text("status").$type<ProposalStatus>().notNull().default("pending"),
  decidedAt: ts("decided_at"),
  decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
  jobId: uuid("job_id"),
  /** The research run behind a research proposal (`ResearchRunReport`), or null. */
  runReport: json<unknown>("run_report"),
  createdAt: createdAt(),
});

export const playbookChanges = pgTable(
  "playbook_changes",
  {
    id: id(),
    siteId: siteId(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => playbookProposals.id, { onDelete: "cascade" }),
    action: text("action").$type<ChangeAction>().notNull(),
    ruleId: uuid("rule_id").references(() => playbookRules.id),
    before: json<unknown>("before"),
    after: json<unknown>("after"),
    rationale: text("rationale").notNull().default(""),
    evidence: json<unknown>("evidence").notNull().default({}),
    status: text("status").$type<ChangeStatus>().notNull().default("pending"),
    createdAt: createdAt(),
  },
  (t) => [index("playbook_changes_proposal_idx").on(t.proposalId)],
);

/** The sources of the playbook research watch list, with what the last run read. */
export const watchedPages = pgTable(
  "watched_pages",
  {
    id: id(),
    siteId: siteId(),
    /** The address in the watch list. */
    url: text("url").notNull(),
    /** The address the page answered from, when it redirects. */
    finalUrl: text("final_url"),
    /** The page's text as last read by the model; null for feeds and before the first read. */
    text: text("text"),
    textHash: text("text_hash"),
    /** For feeds: ids of the items already looked at. */
    seenItems: json<string[]>("seen_items").notNull().default([]),
    lastCheckedAt: ts("last_checked_at"),
    lastChangedAt: ts("last_changed_at"),
    lastError: text("last_error"),
    failedRuns: integer("failed_runs").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("watched_pages_site_url_uq").on(t.siteId, t.url)],
);

/** Suggested changes to the watch list. Decided rows stay, so a rejection is remembered. */
export const sourceSuggestions = pgTable(
  "source_suggestions",
  {
    id: id(),
    siteId: siteId(),
    action: text("action").$type<SourceAction>().notNull(),
    url: text("url").notNull(),
    /** The address in comparable form (`normalizeUrl`). */
    urlKey: text("url_key").notNull(),
    title: text("title").notNull(),
    type: text("type").$type<WatchEntry["type"]>().notNull(),
    authority: text("authority").$type<WatchEntry["authority"]>().notNull(),
    categories: json<RuleCategory[]>("categories").notNull(),
    reason: text("reason").notNull(),
    status: text("status").$type<SourceSuggestionStatus>().notNull().default("pending"),
    decidedAt: ts("decided_at"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("source_suggestions_pending_uq")
      .on(t.siteId, t.urlKey)
      .where(sql`${t.status} = 'pending'`),
  ],
);

/** Short house-style points of the style guide (the voice profile is the other part). */
export const styleNotes = pgTable(
  "style_notes",
  {
    id: id(),
    siteId: siteId(),
    text: text("text").notNull(),
    origin: text("origin").$type<StyleNoteOrigin>().notNull(),
    status: text("status").$type<StyleNoteStatus>().notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("style_notes_site_status_idx").on(t.siteId, t.status)],
);

/** A proposed change to the style notes, learned from editors' edits. An admin decides it. */
export const styleProposals = pgTable(
  "style_proposals",
  {
    id: id(),
    siteId: siteId(),
    action: text("action").$type<StyleProposalAction>().notNull(),
    noteId: uuid("note_id").references(() => styleNotes.id),
    before: text("before"),
    after: text("after"),
    rationale: text("rationale").notNull().default(""),
    evidence: json<unknown>("evidence").notNull().default({}),
    status: text("status").$type<StyleProposalStatus>().notNull().default("pending"),
    decisionReason: text("decision_reason"),
    jobId: uuid("job_id"),
    decidedAt: ts("decided_at"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("style_proposals_site_status_idx").on(t.siteId, t.status)],
);

export const searchMetrics = pgTable(
  "search_metrics",
  {
    id: id(),
    siteId: siteId(),
    pageUrl: text("page_url").notNull(),
    wpPostId: uuid("wp_post_id").references(() => wpPosts.id),
    date: date("date", { mode: "string" }).notNull(),
    clicks: integer("clicks").notNull().default(0),
    impressions: integer("impressions").notNull().default(0),
    ctr: real("ctr").notNull().default(0),
    position: real("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [unique("search_metrics_site_page_date_uq").on(t.siteId, t.pageUrl, t.date)],
);

export const searchQueries = pgTable(
  "search_queries",
  {
    id: id(),
    siteId: siteId(),
    pageUrl: text("page_url").notNull(),
    query: text("query").notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    clicks: integer("clicks").notNull().default(0),
    impressions: integer("impressions").notNull().default(0),
    position: real("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    unique("search_queries_site_page_query_period_uq").on(
      t.siteId,
      t.pageUrl,
      t.query,
      t.periodStart,
      t.periodEnd,
    ),
  ],
);

export const experiments = pgTable("experiments", {
  id: id(),
  siteId: siteId(),
  name: text("name").notNull(),
  dimension: text("dimension").notNull(),
  variants: json<unknown>("variants").notNull().default([]),
  status: text("status").$type<ExperimentStatus>().notNull().default("active"),
  notes: text("notes").notNull().default(""),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    siteId: siteId(),
    kind: text("kind").notNull(),
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    payload: json<Record<string, unknown>>("payload").notNull().default({}),
    channel: text("channel").notNull(),
    status: text("status").$type<NotificationStatus>().notNull().default("pending"),
    error: text("error"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_site_status_idx").on(t.siteId, t.status)],
);
