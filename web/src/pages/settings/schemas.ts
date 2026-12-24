import {
  connectionStatusSchema,
  documentKindSchema,
  documentSourceSchema,
  effortSchema,
  modelRoleSchema,
  providerSchema,
  signalKindSchema,
} from "@scp/shared";
import { z } from "zod";
import { jobViewSchema } from "../../api/jobs.js";

/*
 * Response schemas for the Settings page. Schemas that exist in @scp/shared are imported where
 * they are used; the ones below mirror routes that have no shared schema yet (the server builds
 * these shapes inline). If one moves to shared, import it and delete the copy here.
 */

const isoOrNull = z.string().nullable();

// ---- Site ----
export const setupStatusSchema = z.object({
  profile_filled: z.boolean(),
  brief_present: z.boolean(),
  audience_data_present: z.boolean(),
  wordpress_connected: z.boolean(),
  text_model_usable: z.boolean(),
  embeddings_usable: z.boolean(),
  image_generation_usable: z.boolean(),
  pending_playbook_proposals: z.number(),
  steps: z
    .array(
      z.object({
        key: z.string(),
        required: z.boolean(),
        done: z.boolean(),
        hint: z.string().nullable(),
      }),
    )
    .default([]),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;

export const documentMetaSchema = z.object({
  id: z.string(),
  kind: documentKindSchema,
  title: z.string(),
  source: documentSourceSchema,
  filename: z.string().nullable(),
  length: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type DocumentMeta = z.infer<typeof documentMetaSchema>;
export const documentListSchema = z.object({ documents: z.array(documentMetaSchema) });
export const documentFullSchema = z.object({
  document: documentMetaSchema.extend({ content: z.string() }),
});

export const voiceSchema = z.object({
  profile: z
    .object({
      id: z.string(),
      title: z.string(),
      source: documentSourceSchema,
      content: z.string(),
      created_at: z.string(),
      updated_at: z.string(),
    })
    .nullable(),
});

// ---- Models and keys ----
export const providersSchema = z.object({
  providers: z.array(
    z.object({
      provider: providerSchema,
      implemented: z.boolean(),
      capabilities: z.object({
        text: z.boolean(),
        structured: z.boolean(),
        webSearch: z.boolean(),
        vision: z.boolean(),
        embeddings: z.boolean(),
        image: z.boolean(),
      }),
      key: z.object({
        present: z.boolean(),
        source: z.enum(["settings", "env"]).nullable(),
        last4: z.string().nullable(),
        updated_at: isoOrNull,
        problem: z.string().nullable(),
      }),
    }),
  ),
});
export type ProviderView = z.infer<typeof providersSchema>["providers"][number];

export const roleViewSchema = z.object({
  role: modelRoleSchema,
  provider: providerSchema.nullable(),
  model: z.string().nullable(),
  enabled: z.boolean(),
  effort: effortSchema.nullable(),
  source: z.enum(["settings", "default", "none"]),
  available_providers: z.array(providerSchema),
  problem: z.string().nullable(),
});
export type RoleView = z.infer<typeof roleViewSchema>;
export const rolesSchema = z.object({ roles: z.array(roleViewSchema) });
export const roleResponseSchema = z.object({ role: roleViewSchema.optional() });

export const modelListSchema = z.object({
  models: z.array(z.object({ id: z.string(), name: z.string() })),
});
export const keyTestSchema = z.object({
  source: z.string().optional(),
  ok: z.boolean(),
  reason: z.string().optional(),
});
export const keySavedSchema = z.object({ provider: providerSchema }).passthrough();

export const pricingValueSchema = z.record(
  z.string(),
  z.object({
    input_per_mtok: z.number(),
    output_per_mtok: z.number(),
    cached_input_per_mtok: z.number().optional(),
    search_per_1k: z.number().optional(),
  }),
);
export type Pricing = z.infer<typeof pricingValueSchema>;
export const pricingSettingSchema = z.object({ key: z.string(), value: pricingValueSchema });
export const usageLimitSettingSchema = z.object({
  key: z.string(),
  value: z.object({
    monthly_usd: z.number().nullable(),
    monthly_tokens: z.number().nullable().optional(),
  }),
});
export const writerSettingSchema = z.object({
  key: z.string(),
  value: z.object({
    /** Target length of an article when its idea sets none. */
    default_words: z.number().int(),
    auto_generate_images: z.boolean(),
    /** Whether the AI editor changes the draft, or only reports. */
    editor_edits: z.boolean(),
    /** Web searches the writer may run for one article. 0 turns searching off. */
    searches_per_article: z.number().int().default(3),
    /** Web searches the SEO specialist may run for one article. */
    seo_searches_per_article: z.number().int().default(2),
    /** The most searches one article may use in all. */
    search_cap_per_article: z.number().int().default(10),
    /** Synced posts pinned as examples of the site's voice, up to three. */
    exemplar_post_ids: z.array(z.string()).default([]),
  }),
});
export type WriterSettingValue = z.infer<typeof writerSettingSchema>["value"];

/** One page of synced posts, as the post picker needs it. */
export const wordpressPostPageSchema = z.object({
  posts: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      url: z.string().nullable().optional(),
      word_count: z.number().nullable().optional(),
      published_at: z.string().nullable().optional(),
    }),
  ),
  total: z.number(),
  page: z.number(),
  page_size: z.number(),
});
export type WordPressPostPage = z.infer<typeof wordpressPostPageSchema>;
export const editorialGuidelinesSettingSchema = z.object({
  key: z.string(),
  value: z.object({ text: z.string() }),
});
export const limitStatusSchema = z.object({
  monthly_usd: z.number().nullable(),
  spent_usd: z.number(),
  unknown_cost_calls: z.number(),
  reached: z.boolean(),
  monthly_tokens: z.number().nullable().default(null),
  tokens_used: z.number().default(0),
  money: z.object({ reached: z.boolean() }).optional(),
  tokens: z.object({ reached: z.boolean() }).optional(),
  /** Models called this month that have no price. */
  unpriced_models: z.array(z.string()).default([]),
  /** Set when a money limit exists and unpriced models were used. */
  warning: z.string().nullable().default(null),
  /** Says why a cost may be missing (models without a price). Null when nothing is missing. */
  cost_note: z.string().nullable().default(null),
});

export const usageSchema = z.object({
  groups: z.array(
    z.object({
      role: z.string(),
      model: z.string(),
      calls: z.number(),
      errors: z.number(),
      input_tokens: z.number(),
      output_tokens: z.number(),
      cached_input_tokens: z.number(),
      cost_usd: z.number(),
      unknown_cost_calls: z.number(),
    }),
  ),
  totals: z.object({
    calls: z.number(),
    input_tokens: z.number(),
    output_tokens: z.number(),
    cached_input_tokens: z.number(),
    cost_usd: z.number(),
    unknown_cost_calls: z.number(),
  }),
  /** Models with calls that carry no cost because no price is entered for them. */
  unpriced_models: z.array(z.string()).default([]),
  cost_note: z.string().nullable().default(null),
});
export type Usage = z.infer<typeof usageSchema>;

/** GET /api/usage?group=day: one row per UTC day, empty days included. */
export const usageDaysSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.array(
    z.object({
      day: z.string(),
      calls: z.number(),
      input_tokens: z.number(),
      output_tokens: z.number(),
      cached_input_tokens: z.number(),
      cost_usd: z.number(),
    }),
  ),
});

// ---- WordPress ----
export const wordpressConnectionSchema = z.object({
  connection: z
    .object({
      base_url: z.string(),
      username: z.string(),
      has_password: z.boolean(),
      status: connectionStatusSchema,
      last_checked_at: isoOrNull,
      last_error: z.string().nullable(),
      site_name: z.string().nullable(),
      wp_version: z.string().nullable(),
      seo_plugins: z.record(z.string(), z.boolean()).nullable(),
    })
    .nullable(),
});
export type WordPressConnection = NonNullable<
  z.infer<typeof wordpressConnectionSchema>["connection"]
>;

export const wordpressTestSchema = z.object({
  ok: z.boolean(),
  site_name: z.string().nullable(),
  wp_version: z.string().nullable(),
  user: z.string().nullable(),
  capabilities: z.object({
    edit_posts: z.boolean(),
    upload_files: z.boolean(),
    edit_published_posts: z.boolean(),
  }),
  missing_capabilities: z.array(z.string()),
  seo_plugins: z.object({ yoast: z.boolean(), rank_math: z.boolean(), aioseo: z.boolean() }),
  error: z.string().nullable(),
  error_code: z.string().nullable(),
});
export const wordpressPostsSchema = z.object({
  total: z.number(),
  last_synced_at: isoOrNull,
});
export const jobStartedSchema = z.object({ job_id: z.string() });

// ---- Audience data ----
export const signalSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  format: z.string(),
  weight: z.number(),
  row_count: z.number(),
  filename: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export const signalSourcesSchema = z.object({ sources: z.array(signalSourceSchema) });
export const signalStatusSchema = z.object({
  sources: z.number(),
  rows: z.number(),
  clusters: z.number(),
  last_rebuild_at: isoOrNull,
  can_rebuild: z.boolean(),
  embeddings_available: z.boolean(),
});
export const clusterSchema = z.object({
  id: z.string(),
  name: z.string(),
  summary: z.string().nullable().optional(),
  score: z.number(),
  terms: z.array(z.object({ term: z.string(), weight: z.number(), kind: signalKindSchema })),
  evidence: z.object({ estimated: z.boolean() }).partial().nullable().optional(),
  generated_at: z.string(),
});
export type Cluster = z.infer<typeof clusterSchema>;
export const clustersSchema = z.object({
  clusters: z.array(clusterSchema),
  /** How the topics were grouped: embedding vectors, or the fast model reading the terms as text. */
  mode: z.enum(["embeddings", "text"]).optional(),
});
export const importResultSchema = z.object({
  source: signalSourceSchema,
  imported: z.number(),
  skipped: z.object({ empty: z.number(), duplicates: z.number(), weight_missing: z.number() }),
  /** Columns of the file the mapping did not read, each with a one-line reason. */
  ignored_columns: z.array(z.object({ column: z.string(), reason: z.string() })).default([]),
  rebuild: z.string(),
  /** The topic-cluster rebuild started by the import, or null when none was started. */
  rebuild_job_id: z.string().nullable().optional(),
});

// ---- Search performance ----
export const performanceConnectionSchema = z.object({
  connection: z
    .object({
      property: z.string(),
      client_email: z.string(),
      has_key: z.boolean(),
      status: connectionStatusSchema,
      last_checked_at: isoOrNull,
      last_error: z.string().nullable(),
    })
    .nullable(),
  /** The property the stored data came from: null without data, "" when it is not known. */
  data_property: z.string().nullable(),
});
export type PerformanceConnection = NonNullable<
  z.infer<typeof performanceConnectionSchema>["connection"]
>;
export const performanceTestSchema = z.object({
  ok: z.boolean(),
  permission_level: z.string().nullable().optional(),
  error_code: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  available_properties: z.array(z.string()).optional(),
});
export const performanceSummarySchema = z.object({
  connected: z.boolean(),
  last_synced_at: isoOrNull,
  data_end: isoOrNull,
  posts: z.number(),
});

// ---- Schedules ----
export const scheduleSchema = z.object({
  key: z.string(),
  job_type: z.string(),
  interval_seconds: z.number(),
  enabled: z.boolean(),
  next_run_at: z.string(),
  last_run_at: isoOrNull,
  last_job_id: z.string().nullable(),
});
export type Schedule = z.infer<typeof scheduleSchema>;
export const schedulesSchema = z.object({ schedules: z.array(scheduleSchema) });
export const scheduleResponseSchema = z.object({ schedule: scheduleSchema });

// ---- Notifications ----
export const smtpViewSchema = z.object({
  connection: z
    .object({
      host: z.string(),
      port: z.number(),
      secure: z.enum(["starttls", "tls", "none"]),
      from: z.string(),
      to: z.array(z.string()),
      allow_private: z.boolean(),
      has_login: z.boolean(),
      status: connectionStatusSchema,
      last_checked_at: isoOrNull,
      last_error: z.string().nullable(),
    })
    .nullable(),
});
export type SmtpConnection = NonNullable<z.infer<typeof smtpViewSchema>["connection"]>;
export const webhookViewSchema = z.object({
  connection: z
    .object({
      url: z.string(),
      events: z.array(z.string()),
      allow_private: z.boolean(),
      has_secret: z.boolean(),
      status: connectionStatusSchema,
      last_checked_at: isoOrNull,
      last_error: z.string().nullable(),
    })
    .nullable(),
  signing_secret: z.string().optional(),
});
export type WebhookConnection = NonNullable<z.infer<typeof webhookViewSchema>["connection"]>;
export const okSchema = z.object({ ok: z.boolean() }).passthrough();

// ---- Jobs ----
export const jobListSchema = z.object({ jobs: z.array(jobViewSchema) });
