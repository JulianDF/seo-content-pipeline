import { z } from "zod";
import { languageTagSchema, targetWordsSchema } from "./articles.js";
import { articleKindSchema, ideaStatusSchema, signalKindSchema } from "./model.js";

export const REJECT_REASONS = [
  "off_topic",
  "already_covered",
  "wrong_audience",
  "too_thin",
  "bad_timing",
  "other",
] as const;
export const rejectReasonSchema = z.enum(REJECT_REASONS);
export type RejectReason = z.infer<typeof rejectReasonSchema>;

export const SEARCH_INTENTS = [
  "informational",
  "commercial",
  "navigational",
  "transactional",
] as const;
export const searchIntentSchema = z.enum(SEARCH_INTENTS);
export type SearchIntent = z.infer<typeof searchIntentSchema>;

/** Stored under the settings key `ideas_settings`. */
export const ideasSettingsSchema = z.object({
  backlog_target: z
    .number()
    .int()
    .min(1)
    .max(100)
    .describe("How many open ideas the daily top-up keeps in the backlog."),
  per_run_max: z
    .number()
    .int()
    .min(1)
    .max(30)
    .describe("The most ideas one generation run may store."),
});
export type IdeasSettings = z.infer<typeof ideasSettingsSchema>;

export const DEFAULT_IDEAS_SETTINGS: IdeasSettings = { backlog_target: 12, per_run_max: 10 };

export const WRITER_NOTES_MAX = 2000;
export const writerNotesSchema = z.string().trim().max(WRITER_NOTES_MAX);

/** The audience data behind an idea, shown to the editor so they can judge it. */
export const ideaEvidenceSchema = z.object({
  cluster: z.object({ id: z.string().nullable(), name: z.string(), score: z.number() }).nullable(),
  terms: z.array(
    z.object({
      term: z.string(),
      weight: z.number(),
      volume: z.number().nullable(),
      kind: signalKindSchema,
      source: z.string(),
    }),
  ),
  questions: z.array(z.string()),
  similar_posts: z.array(z.object({ title: z.string(), url: z.string(), similarity: z.number() })),
  rationale: z.string(),
  /** True when the cluster had no imported data behind it (model or autocomplete estimates, or seed topics). */
  estimated: z.boolean(),
  /** Set when an existing post already ranks for this idea's keyword (Search Console data). */
  ranking_overlap: z
    .object({
      query: z.string(),
      position: z.number(),
      clicks: z.number(),
      impressions: z.number(),
      post_title: z.string(),
      post_url: z.string(),
    })
    .optional(),
  /** Set on refresh ideas proposed from falling clicks. Numbers are from Google Search only. */
  performance: z
    .object({
      period_days: z.number(),
      clicks_before: z.number(),
      clicks_after: z.number(),
      impressions_before: z.number(),
      impressions_after: z.number(),
      position_before: z.number().nullable(),
      position_after: z.number().nullable(),
      confidence: z.enum(["low", "medium", "high"]),
      losing_queries: z.array(
        z.object({ query: z.string(), clicks_before: z.number(), clicks_after: z.number() }),
      ),
    })
    .optional(),
  /** Set by an editor when adding or adjusting the idea. Stored here because ideas have no other free-form column. */
  editor_inputs: z
    .object({
      target_words: targetWordsSchema.nullable(),
      writer_notes: writerNotesSchema.nullable(),
    })
    .optional(),
});
export type IdeaEvidence = z.infer<typeof ideaEvidenceSchema>;

export const ideaViewSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  angle: z.string(),
  target_keyword: z.string(),
  secondary_keywords: z.array(z.string()),
  intent: z.string(),
  cluster_id: z.string().nullable(),
  kind: articleKindSchema,
  refresh_post_id: z.string().nullable(),
  evidence: ideaEvidenceSchema,
  score: z.number(),
  status: ideaStatusSchema,
  reject_reason: z.string().nullable(),
  reject_note: z.string().nullable(),
  decided_at: z.string().nullable(),
  /** Username of the person who accepted or rejected the idea. */
  decided_by: z.string().nullable(),
  /** Length the editor asked for, in words. */
  target_words: z.number().int().nullable(),
  /** In the list: the length the article starts with when nobody sets one. */
  default_words: z.number().int().optional(),
  /** Notes from the editor for the writer. */
  writer_notes: z.string().nullable(),
  /** BCP 47 tag the article will be written in; null means the site's language. */
  language: z.string().nullable(),
  article_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type IdeaView = z.infer<typeof ideaViewSchema>;

const keyword = z.string().trim().min(1).max(200);

export const ideaIdParamsSchema = z.object({ id: z.uuid() });

export const listIdeasQuerySchema = z.object({
  status: z.union([ideaStatusSchema, z.literal("all")]).default("open"),
  kind: articleKindSchema.optional(),
  q: z.string().trim().max(200).optional(),
  cluster_id: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const createIdeaBodySchema = z.object({
  title: z.string().trim().min(3).max(300),
  angle: z.string().trim().max(2000).optional(),
  target_keyword: keyword.optional(),
  secondary_keywords: z.array(keyword).max(20).optional(),
  target_words: targetWordsSchema.nullable().optional(),
  writer_notes: writerNotesSchema.nullable().optional(),
  /** BCP 47 tag. Left out or null: the site's language. */
  language: languageTagSchema.nullable().optional(),
});
export type CreateIdeaBody = z.infer<typeof createIdeaBodySchema>;

export const patchIdeaBodySchema = z
  .object({
    title: z.string().trim().min(3).max(300).optional(),
    angle: z.string().trim().max(2000).optional(),
    target_keyword: keyword.optional(),
    secondary_keywords: z.array(keyword).max(20).optional(),
    target_words: targetWordsSchema.nullable().optional(),
    writer_notes: writerNotesSchema.nullable().optional(),
    /** BCP 47 tag; null resets to the site's language. */
    language: languageTagSchema.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: "nothing to change" });
export type PatchIdeaBody = z.infer<typeof patchIdeaBodySchema>;

export const rejectIdeaBodySchema = z.object({
  reason: rejectReasonSchema,
  note: z.string().trim().max(500).optional(),
});
export type RejectIdeaBody = z.infer<typeof rejectIdeaBodySchema>;

export const generateIdeasBodySchema = z.object({
  count: z.number().int().min(1).max(30).optional(),
});
export type GenerateIdeasBody = z.infer<typeof generateIdeasBodySchema>;

export const ideasSummarySchema = z.object({
  counts: z.object({
    open: z.number().int(),
    accepted: z.number().int(),
    rejected: z.number().int(),
    archived: z.number().int(),
  }),
  generation: z.object({
    possible: z.boolean(),
    reason: z.enum(["no_signals", "no_model"]).nullable(),
    /** How duplicates are detected: by meaning (embeddings) or by shared words. */
    duplicate_check: z.enum(["embeddings", "text"]),
  }),
  backlog_target: z.number().int(),
});
export type IdeasSummary = z.infer<typeof ideasSummarySchema>;
