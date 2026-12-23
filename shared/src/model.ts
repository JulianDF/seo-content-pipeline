import { z } from "zod";

/**
 * String unions used as database column types. Each list is a const tuple with a zod enum
 * next to it. `server/src/db/schema.ts` types its columns with the inferred types.
 */
function enumOf<const T extends readonly [string, ...string[]]>(values: T) {
  return { values, schema: z.enum(values) };
}

const documentKind = enumOf(["brand_brief", "voice_profile", "other"]);
export const DOCUMENT_KINDS = documentKind.values;
export const documentKindSchema = documentKind.schema;
export type DocumentKind = z.infer<typeof documentKindSchema>;

const documentSource = enumOf(["upload", "generated", "manual"]);
export const DOCUMENT_SOURCES = documentSource.values;
export const documentSourceSchema = documentSource.schema;
export type DocumentSource = z.infer<typeof documentSourceSchema>;

const connectionKind = enumOf(["wordpress", "search_console", "smtp", "webhook"]);
export const CONNECTION_KINDS = connectionKind.values;
export const connectionKindSchema = connectionKind.schema;
export type ConnectionKind = z.infer<typeof connectionKindSchema>;

const connectionStatus = enumOf(["unknown", "ok", "error"]);
export const CONNECTION_STATUSES = connectionStatus.values;
export const connectionStatusSchema = connectionStatus.schema;
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

const signalKind = enumOf(["keyword", "question", "topic", "website", "account", "page", "other"]);
export const SIGNAL_KINDS = signalKind.values;
export const signalKindSchema = signalKind.schema;
export type SignalKind = z.infer<typeof signalKindSchema>;

const clusterStatus = enumOf(["active", "archived"]);
export const CLUSTER_STATUSES = clusterStatus.values;
export const clusterStatusSchema = clusterStatus.schema;
export type ClusterStatus = z.infer<typeof clusterStatusSchema>;

const articleKind = enumOf(["new", "refresh"]);
export const ARTICLE_KINDS = articleKind.values;
export const articleKindSchema = articleKind.schema;
export type ArticleKind = z.infer<typeof articleKindSchema>;

const ideaStatus = enumOf(["open", "accepted", "rejected", "archived"]);
export const IDEA_STATUSES = ideaStatus.values;
export const ideaStatusSchema = ideaStatus.schema;
export type IdeaStatus = z.infer<typeof ideaStatusSchema>;

const articleStatus = enumOf([
  "queued",
  "working",
  "outline_review",
  "review",
  "failed",
  "pushed",
  "archived",
]);
export const ARTICLE_STATUSES = articleStatus.values;
export const articleStatusSchema = articleStatus.schema;
export type ArticleStatus = z.infer<typeof articleStatusSchema>;

const versionSource = enumOf([
  "ai_draft",
  "ai_seo",
  "ai_revision",
  "ai_rewrite",
  "human_edit",
  "restore",
  "import",
]);
export const VERSION_SOURCES = versionSource.values;
export const versionSourceSchema = versionSource.schema;
export type VersionSource = z.infer<typeof versionSourceSchema>;

const commentStatus = enumOf(["open", "applied", "dismissed"]);
export const COMMENT_STATUSES = commentStatus.values;
export const commentStatusSchema = commentStatus.schema;
export type CommentStatus = z.infer<typeof commentStatusSchema>;

const suggestionStatus = enumOf(["pending", "accepted", "rejected"]);
export const SUGGESTION_STATUSES = suggestionStatus.values;
export const suggestionStatusSchema = suggestionStatus.schema;
export type SuggestionStatus = z.infer<typeof suggestionStatusSchema>;

const imageOrigin = enumOf(["upload", "wordpress", "generated"]);
export const IMAGE_ORIGINS = imageOrigin.values;
export const imageOriginSchema = imageOrigin.schema;
export type ImageOrigin = z.infer<typeof imageOriginSchema>;

const imageStatus = enumOf(["pending", "ready", "proposal", "failed"]);
export const IMAGE_STATUSES = imageStatus.values;
export const imageStatusSchema = imageStatus.schema;
export type ImageStatus = z.infer<typeof imageStatusSchema>;

const imageSlot = enumOf(["featured", "inline"]);
export const IMAGE_SLOTS = imageSlot.values;
export const imageSlotSchema = imageSlot.schema;
export type ImageSlot = z.infer<typeof imageSlotSchema>;

const ruleCategory = enumOf([
  "intent",
  "meta",
  "structure",
  "geo",
  "depth",
  "trust",
  "sourcing",
  "links",
  "images",
  "structured_data",
  "freshness",
  "policy",
  "other",
]);
export const RULE_CATEGORIES = ruleCategory.values;
export const ruleCategorySchema = ruleCategory.schema;
export type RuleCategory = z.infer<typeof ruleCategorySchema>;

/**
 * How well a playbook rule is backed. documented: the search engine or AI search provider says
 * so in its own documentation. study: a paper or industry study. practitioner_consensus: widely
 * held, no primary documentation. contested: sources disagree or the claim could not be verified.
 * site_data: measured on this site's own articles (a correlation, not a controlled test).
 */
const evidenceLevel = enumOf([
  "documented",
  "study",
  "practitioner_consensus",
  "contested",
  "site_data",
]);
export const EVIDENCE_LEVELS = evidenceLevel.values;
export const evidenceLevelSchema = evidenceLevel.schema;
export type EvidenceLevel = z.infer<typeof evidenceLevelSchema>;

/**
 * Who acts on a playbook rule. writer: it changes how the article text is written, so the
 * writer gets it. planner: it is about choosing and shaping the brief and outline, so the
 * planner gets it. publisher: it is done around the text (images, markup, dates, bylines), so
 * the person who publishes handles it. The Site health page lists these rules.
 */
const ruleActor = enumOf(["writer", "planner", "publisher"]);
export const RULE_ACTORS = ruleActor.values;
export const ruleActorSchema = ruleActor.schema;
export type RuleActor = z.infer<typeof ruleActorSchema>;

/**
 * How much a playbook rule matters for one article. must: documented by the search engine itself
 * or basic to the article doing its job. should: sound practice. nice: contested or untested; only
 * the AI editor gets these, not the writer. Rules stored before tiers existed read as "should".
 */
const ruleTier = enumOf(["must", "should", "nice"]);
export const RULE_TIERS = ruleTier.values;
export const ruleTierSchema = ruleTier.schema;
export type RuleTier = z.infer<typeof ruleTierSchema>;

const ruleStatus = enumOf(["active", "retired"]);
export const RULE_STATUSES = ruleStatus.values;
export const ruleStatusSchema = ruleStatus.schema;
export type RuleStatus = z.infer<typeof ruleStatusSchema>;

const ruleOrigin = enumOf(["seed", "research", "editorial", "performance", "manual"]);
export const RULE_ORIGINS = ruleOrigin.values;
export const ruleOriginSchema = ruleOrigin.schema;
export type RuleOrigin = z.infer<typeof ruleOriginSchema>;

const proposalSource = enumOf(["research", "editorial", "performance", "manual"]);
export const PROPOSAL_SOURCES = proposalSource.values;
export const proposalSourceSchema = proposalSource.schema;
export type ProposalSource = z.infer<typeof proposalSourceSchema>;

const proposalStatus = enumOf(["pending", "applied", "declined"]);
export const PROPOSAL_STATUSES = proposalStatus.values;
export const proposalStatusSchema = proposalStatus.schema;
export type ProposalStatus = z.infer<typeof proposalStatusSchema>;

const changeAction = enumOf(["add", "modify", "retire"]);
export const CHANGE_ACTIONS = changeAction.values;
export const changeActionSchema = changeAction.schema;
export type ChangeAction = z.infer<typeof changeActionSchema>;

const changeStatus = enumOf(["pending", "approved", "declined"]);
export const CHANGE_STATUSES = changeStatus.values;
export const changeStatusSchema = changeStatus.schema;
export type ChangeStatus = z.infer<typeof changeStatusSchema>;

const experimentStatus = enumOf(["active", "ended"]);
export const EXPERIMENT_STATUSES = experimentStatus.values;
export const experimentStatusSchema = experimentStatus.schema;
export type ExperimentStatus = z.infer<typeof experimentStatusSchema>;

const notificationStatus = enumOf(["pending", "sent", "failed"]);
export const NOTIFICATION_STATUSES = notificationStatus.values;
export const notificationStatusSchema = notificationStatus.schema;
export type NotificationStatus = z.infer<typeof notificationStatusSchema>;

const styleNoteStatus = enumOf(["active", "retired"]);
export const STYLE_NOTE_STATUSES = styleNoteStatus.values;
export const styleNoteStatusSchema = styleNoteStatus.schema;
export type StyleNoteStatus = z.infer<typeof styleNoteStatusSchema>;

const styleNoteOrigin = enumOf(["learned", "manual"]);
export const STYLE_NOTE_ORIGINS = styleNoteOrigin.values;
export const styleNoteOriginSchema = styleNoteOrigin.schema;
export type StyleNoteOrigin = z.infer<typeof styleNoteOriginSchema>;

const styleProposalAction = enumOf(["add", "modify", "retire"]);
export const STYLE_PROPOSAL_ACTIONS = styleProposalAction.values;
export const styleProposalActionSchema = styleProposalAction.schema;
export type StyleProposalAction = z.infer<typeof styleProposalActionSchema>;

const styleProposalStatus = enumOf(["pending", "approved", "declined"]);
export const STYLE_PROPOSAL_STATUSES = styleProposalStatus.values;
export const styleProposalStatusSchema = styleProposalStatus.schema;
export type StyleProposalStatus = z.infer<typeof styleProposalStatusSchema>;
