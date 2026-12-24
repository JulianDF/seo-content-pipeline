import { z } from "zod";

/** Body of PUT /api/wordpress/connection. The password may be left out to keep the stored one. */
export const wordpressConnectionInputSchema = z.object({
  base_url: z.string().trim().min(1).max(500),
  username: z.string().trim().min(1).max(200),
  application_password: z.string().min(1).max(500).optional(),
});
export type WordPressConnectionInput = z.infer<typeof wordpressConnectionInputSchema>;

export const wordpressSeoPluginsSchema = z.object({
  yoast: z.boolean(),
  rank_math: z.boolean(),
  aioseo: z.boolean(),
});
export type WordPressSeoPlugins = z.infer<typeof wordpressSeoPluginsSchema>;

/** Result of a connection test. Never contains the password. */
export const wordpressTestResultSchema = z.object({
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
  seo_plugins: wordpressSeoPluginsSchema,
  /** True when the site only answers on `?rest_route=` (plain permalinks). */
  rest_route: z.boolean(),
  error: z.string().nullable(),
  error_code: z.string().nullable(),
});
export type WordPressTestResult = z.infer<typeof wordpressTestResultSchema>;

export const wordpressPostsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

export const wordpressMediaImportBodySchema = z.object({
  limit: z.number().int().min(1).max(2000).optional(),
});

export const wordpressSyncBodySchema = z.object({ full: z.boolean().optional() });

/** Stored in `articles.push_state`. */
export const pushStateSchema = z.object({
  token: z.string(),
  phase: z.enum(["intent", "created", "finalized"]),
  mode: z.enum(["create", "refresh", "refresh_draft"]),
  version_id: z.string().nullable(),
  started_at: z.string(),
  wp_post_id: z.number().int().optional(),
  /** Hash of the draft as WordPress returned it after the last write. Shows edits made there. */
  fingerprint: z.string().optional(),
  /** Hash of the title and text of an update whose answer has not arrived. */
  sent: z.string().optional(),
  seo: z.object({ written: z.boolean(), reason: z.string().optional() }).optional(),
  warnings: z.array(z.string()).optional(),
});
export type PushState = z.infer<typeof pushStateSchema>;

export const SITE_CHECK_KEYS = ["byline", "markup", "og_image", "indexable", "robots"] as const;
export const siteCheckItemSchema = z.object({
  key: z.enum(SITE_CHECK_KEYS),
  status: z.enum(["ok", "missing", "unknown"]),
  /** What is missing: markup properties, or the crawlers robots.txt keeps out. */
  details: z.array(z.string()),
});
export type SiteCheckItem = z.infer<typeof siteCheckItemSchema>;

/** The last look at one published page of the site. Stored in the setting `site_check`. */
export const siteCheckSchema = z.object({
  /** The WordPress address it belongs to. A result for another address is not shown. */
  base_url: z.string(),
  page_url: z.string(),
  checked_at: z.string(),
  /** Why the page could not be loaded, or null. */
  error: z.string().nullable(),
  items: z.array(siteCheckItemSchema),
});
export type SiteCheck = z.infer<typeof siteCheckSchema>;
export const siteCheckResponseSchema = z.object({ check: siteCheckSchema.nullable() });

/** GET /api/articles/:id/before-push: what is open for one article. Facts, never a refusal. */
export const beforePushSchema = z.object({
  /** Images without alt text, by the place where a person adds it. */
  images_without_alt: z.object({
    featured: z.boolean(),
    sections: z.number(),
    text: z.number(),
  }),
  refresh: z.boolean(),
  /**
   * For a refresh: what the live post has and the new version lacks, and whether the live post
   * was modified after the refresh was created. Null when it is no refresh or the live post could
   * not be read.
   */
  live_post: z
    .object({
      lost_images: z.number(),
      lost_embeds: z.number(),
      lost_links: z.number(),
      modified: z.boolean(),
    })
    .nullable(),
});
export type BeforePush = z.infer<typeof beforePushSchema>;
