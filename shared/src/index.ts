import { z } from "zod";

export * from "./auth.js";
export * from "./model.js";
export * from "./roles.js";

export const PROVIDERS = ["anthropic", "openai", "google"] as const;
export const providerSchema = z.enum(PROVIDERS);
export type Provider = z.infer<typeof providerSchema>;

export const MODEL_ROLES = [
  "writing",
  "review",
  "editor",
  "fast",
  "research",
  "vision",
  "embeddings",
  "image",
] as const;
export const modelRoleSchema = z.enum(MODEL_ROLES);
export type ModelRole = z.infer<typeof modelRoleSchema>;

/**
 * How much a model thinks before it answers. Higher effort costs more output tokens and time.
 * Only text roles use it. It is stored with the role's provider and model.
 */
export const EFFORT_LEVELS = ["low", "medium", "high"] as const;
export const effortSchema = z.enum(EFFORT_LEVELS);
export type Effort = z.infer<typeof effortSchema>;

/** The effort a role uses when Settings has no value. Roles without thinking have none. */
export const DEFAULT_EFFORT: Record<ModelRole, Effort | null> = {
  writing: "medium",
  review: "medium",
  editor: "medium",
  research: "low",
  fast: "low",
  vision: "low",
  embeddings: null,
  image: null,
};

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
export const jobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const LLM_CALL_STATUSES = ["ok", "error"] as const;
export const llmCallStatusSchema = z.enum(LLM_CALL_STATUSES);
export type LlmCallStatus = z.infer<typeof llmCallStatusSchema>;

export const jobStepSchema = z.object({
  name: z.string(),
  status: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  detail: z.unknown().optional(),
});
export type JobStep = z.infer<typeof jobStepSchema>;

export const healthResponseSchema = z.object({
  ok: z.boolean(),
  db: z.boolean(),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;
