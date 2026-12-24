import { z } from "zod";

/** How far a comparison can be trusted. See the server's `performance/stats.ts` for thresholds. */
export const confidenceSchema = z.enum(["low", "medium", "high"]);
export type Confidence = z.infer<typeof confidenceSchema>;

/** Body of PUT /api/performance/connection. The key may be left out to keep the stored one. */
export const performanceConnectionInputSchema = z.object({
  /** `https://example.com/` (URL prefix) or `sc-domain:example.com` (domain property). */
  property: z.string().trim().min(1).max(500),
  /** The service account key file, pasted as JSON text. */
  service_account_json: z.string().min(1).max(20_000).optional(),
});
export type PerformanceConnectionInput = z.infer<typeof performanceConnectionInputSchema>;

export const performanceSyncBodySchema = z.object({ full: z.boolean().optional() });

export const performanceDaysSchema = z.union([z.literal("28"), z.literal("90")]).transform(Number);

export const PAGE_SORTS = [
  "clicks",
  "impressions",
  "ctr",
  "position",
  "change",
  "title",
  "published",
] as const;
export const pagesQuerySchema = z.object({
  days: performanceDaysSchema.default(28),
  sort: z.enum(PAGE_SORTS).default("clicks"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const wpPostParamsSchema = z.object({ wpPostId: z.uuid() });

export const beforeAfterQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  window: z.coerce.number().int().min(7).max(90).default(28),
});

export const EXPERIMENT_DIMENSIONS = [
  "length_band",
  "intent",
  "cluster",
  "playbook_version",
  "revised",
  "custom",
] as const;
export const experimentDimensionSchema = z.enum(EXPERIMENT_DIMENSIONS);
export type ExperimentDimension = z.infer<typeof experimentDimensionSchema>;

export const createExperimentBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  dimension: experimentDimensionSchema,
  notes: z.string().trim().max(2000).optional(),
});
export type CreateExperimentBody = z.infer<typeof createExperimentBodySchema>;

export const experimentIdParamsSchema = z.object({ id: z.uuid() });

/** `mixed`: some groups are likely higher and some likely lower than the largest group. */
export const EXPERIMENT_VERDICTS = [
  "not_enough_data",
  "likely_higher",
  "likely_lower",
  "mixed",
] as const;
export type ExperimentVerdict = (typeof EXPERIMENT_VERDICTS)[number];

/** The `confidence` field of GET /api/performance/summary: how much data the summary rests on. */
export const performanceSummaryConfidenceSchema = confidenceSchema;

/**
 * Why a pushed article is listed as not live yet. `refresh_waiting` is a refresh saved as a
 * revision of a published post that has not changed since. `removed` is a post that was
 * published once and was not found by the last full sync.
 */
export const unpublishedStateSchema = z.enum([
  "not_published",
  "refresh_waiting",
  "refresh_draft",
  "removed",
]);
export type UnpublishedState = z.infer<typeof unpublishedStateSchema>;

/** GET /api/performance/unpublished. Every such article, newest push first. */
export const unpublishedArticlesSchema = z.object({
  articles: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      pushed_at: z.string().nullable(),
      /** The WordPress editor address, else the post address. */
      url: z.string().nullable(),
      state: unpublishedStateSchema,
    }),
  ),
});
export type UnpublishedArticles = z.infer<typeof unpublishedArticlesSchema>;
