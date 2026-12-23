import { z } from "zod";
import type { RuleTier } from "./model.js";

/**
 * Learning loops. What editors changed and commented on becomes proposed changes to the style
 * guide; rejected ideas become idea guidance notes; how often the AI editor found a playbook
 * rule missed becomes proposed playbook changes. A person approves
 * every change. Observations are stored as events of type `learning.observation` with the
 * article as subject.
 */

export const OBSERVATION_CATEGORIES = [
  "tone",
  "structure",
  "length",
  "accuracy",
  "sourcing",
  "seo",
  "formatting",
  "links",
  "images",
  "other",
] as const;
export const observationCategorySchema = z.enum(OBSERVATION_CATEGORIES);
export type ObservationCategory = z.infer<typeof observationCategorySchema>;

export const OBSERVATION_STRENGTHS = ["weak", "clear"] as const;
export const observationStrengthSchema = z.enum(OBSERVATION_STRENGTHS);
export type ObservationStrength = z.infer<typeof observationStrengthSchema>;

/** Longest before or after snippet kept as evidence. */
export const SNIPPET_MAX = 200;

export const observationEvidenceSchema = z.object({
  section_key: z.string().max(200),
  before_snippet: z.string().max(SNIPPET_MAX),
  after_snippet: z.string().max(SNIPPET_MAX),
});
export type ObservationEvidence = z.infer<typeof observationEvidenceSchema>;

export const observationSchema = z.object({
  category: observationCategorySchema,
  /** One generalised sentence, without facts specific to the article. */
  what_changed: z.string().max(400),
  /** For example "shorter intros". */
  direction: z.string().max(200),
  evidence: z.array(observationEvidenceSchema).max(5),
  strength: observationStrengthSchema,
});
export type Observation = z.infer<typeof observationSchema>;

/**
 * - observed: the model compared the AI draft with the final text.
 * - accepted_as_written: pushed with under 2% of the words changed and no comments or instructions.
 * - archived_untouched: archived with no edits, comments or instructions.
 * - skipped: nothing to compare (for example no AI draft).
 */
export const OBSERVATION_OUTCOMES = [
  "observed",
  "accepted_as_written",
  "archived_untouched",
  "skipped",
] as const;
export type ObservationOutcome = (typeof OBSERVATION_OUTCOMES)[number];

export type ObservationStats = {
  changed_share: number;
  sections_total: number;
  sections_changed: number;
  words_before: number;
  words_after: number;
  comments: number;
  instructions: number;
  suggestions_accepted: number;
  suggestions_rejected: number;
  revised: boolean;
};

/** The `data` of a `learning.observation` event. */
export type ObservationEventData = {
  outcome: ObservationOutcome;
  reason?: string;
  article_status: string;
  baseline_version_id: string | null;
  final_version_id: string | null;
  stats: ObservationStats | null;
  observations: Observation[];
  model_called: boolean;
  job_id: string | null;
  /** For a skipped observation with reason `model_failed`: how many attempts were made. */
  attempts?: number;
};

export type ObservationView = ObservationEventData & {
  id: string;
  article_id: string;
  created_at: string;
};

// ---- Idea guidance notes (setting `learning_notes`) ----

export const LEARNING_NOTES_MAX = 12;

export const learningNoteSchema = z.object({
  id: z.uuid(),
  text: z.string().trim().min(1).max(400),
  /** How many rejections back the note, and out of how many idea decisions. */
  counts: z.object({
    rejections: z.number().int().min(0),
    decisions: z.number().int().min(0),
  }),
  created_at: z.iso.datetime(),
  /**
   * A note reaches idea prompts only after an admin approved it. Notes stored before this field
   * existed were never approved, so they read as pending.
   */
  status: z.enum(["pending", "approved"]).default("pending"),
});
export type LearningNote = z.infer<typeof learningNoteSchema>;

export const learningNotesSchema = z.array(learningNoteSchema).max(LEARNING_NOTES_MAX);
export type LearningNotes = z.infer<typeof learningNotesSchema>;

// ---- Rule health ----

/**
 * From the AI editor's per-rule assessment of each article:
 * - often_missed: the editor found the rule missed in many different articles. The writer may
 *   not follow it for good reasons (the rule may need a narrower scope, another tier or
 *   retiring), or the rule may need clearer wording.
 * - normal: assessed often enough to judge, and not often missed.
 * - too_few: assessed (met or missed) in too few articles to say.
 */
export type RuleHealthStatus = "often_missed" | "normal" | "too_few";

export type RuleHealthRow = {
  key: string;
  title: string;
  /** The rule's current tier. */
  tier: RuleTier;
  /** Articles where the editor found the rule applicable (met or missed). */
  assessed: number;
  met: number;
  missed: number;
  /** missed / assessed, or null when never assessed. */
  missed_rate: number | null;
  status: RuleHealthStatus;
};

// ---- Routes ----

export const observationsQuerySchema = z.object({
  article_id: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const noteParamsSchema = z.object({ id: z.uuid() });

export type LoopStatus = {
  loop: "style" | "ideas" | "rule_health" | "performance";
  enough_data: boolean;
  /** A plain sentence for the UI. */
  message: string;
};

export type LearningSummary = {
  window_days: number;
  observations: {
    articles: number;
    observed: number;
    accepted_as_written: number;
    archived_untouched: number;
    by_category: { category: ObservationCategory; count: number; articles: number }[];
  };
  /** Playbook proposals from the loops (research has its own page). */
  proposals: {
    source: "editorial" | "performance";
    created: number;
    applied: number;
    declined: number;
    pending: number;
  }[];
  /** Style guide proposals learned from editors' edits. */
  style_proposals: { created: number; approved: number; declined: number; pending: number };
  rule_health: RuleHealthRow[];
  /** When `rule_health` was computed (it is stored, not recomputed on every request). */
  rule_health_computed_at: string | null;
  last_runs: { job_type: string; finished_at: string | null; status: string | null }[];
  idea_guidance: LearningNote[];
  loops: LoopStatus[];
};
