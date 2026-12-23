import { effortSchema, modelRoleSchema, providerSchema } from "@scp/shared";
import { siteProfileSchema } from "@scp/shared/site-profile";
import { z } from "zod";

// Request and value schemas for Settings. Candidates to move to shared/ later.

export const pricingSchema = z.record(
  z.string().min(1),
  z.object({
    input_per_mtok: z.number().nonnegative(),
    output_per_mtok: z.number().nonnegative(),
    cached_input_per_mtok: z.number().nonnegative().optional(),
    /** USD per 1,000 hosted web searches; counted in a call's cost and the spending limit. */
    search_per_1k: z.number().nonnegative().optional(),
  }),
);
export type Pricing = z.infer<typeof pricingSchema>;

export const usageLimitSchema = z.object({
  monthly_usd: z.number().nonnegative().nullable(),
  /** Input plus output tokens of every role. Needs no prices. Absent or null means no limit. */
  monthly_tokens: z.number().int().nonnegative().nullable().optional(),
});
export type UsageLimit = z.infer<typeof usageLimitSchema>;

export const outlineReviewSchema = z.object({ enabled: z.boolean() });
export type OutlineReview = z.infer<typeof outlineReviewSchema>;

/** The stored form of the site profile. `outline_review` lives in its own setting. */
export const siteProfileStoredSchema = siteProfileSchema.omit({ outline_review: true });
export type SiteProfileStored = z.infer<typeof siteProfileStoredSchema>;

export const providerParamsSchema = z.object({ provider: providerSchema });
export const roleParamsSchema = z.object({ role: modelRoleSchema });

export const putKeyBodySchema = z.object({
  key: z
    .string()
    .transform((s) => s.trim())
    .pipe(
      z
        .string()
        .min(8, "is too short")
        .max(512, "is too long")
        .regex(/^\S+$/, "must not contain spaces"),
    ),
});
export const putKeyQuerySchema = z.object({
  skip_test: z.enum(["true", "false"]).optional(),
});

export const putModelRoleBodySchema = z.object({
  provider: providerSchema,
  model: z.string().trim().min(1).max(200),
  enabled: z.boolean(),
  /** Thinking effort. Left out, the stored value (or the role's default) is kept. */
  effort: effortSchema.optional(),
});

/** Accepts dates Postgres can store as timestamptz. Rejects invalid and out-of-range values. */
const usageDate = z.coerce.date().refine(
  (d) => {
    const y = d.getUTCFullYear();
    return !Number.isNaN(d.getTime()) && y >= 1970 && y <= 9999;
  },
  { message: "must be a valid date between years 1970 and 9999" },
);

export const usageQuerySchema = z.object({
  from: usageDate.optional(),
  to: usageDate.optional(),
  /** `day` returns per-day totals (UTC) instead of groups by role and model. */
  group: z.enum(["day"]).optional(),
});

/** Longest range, in days, that `group=day` returns. */
export const USAGE_MAX_DAYS = 366;

export const settingKeyParamsSchema = z.object({ key: z.string().min(1).max(100) });
export const putSettingBodySchema = z.object({ value: z.unknown() });
