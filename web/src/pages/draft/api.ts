import { articleStatusSchema, commentStatusSchema, versionSourceSchema } from "@scp/shared";
import { type StoredPlan, storedPlanSchema } from "@scp/shared/articles";
import { ideaViewSchema } from "@scp/shared/ideas";
import { imageOriginSchema, imageStatusSchema, ruleTierSchema } from "@scp/shared/model";
import { wordpressSeoPluginsSchema } from "@scp/shared/wordpress";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { savesSettled } from "./pendingSaves.js";

/*
 * Response schemas for the draft page. The server has request schemas in @scp/shared/articles
 * but no response schemas for these routes yet, so they mirror the route handlers in
 * server/src/modules/articles/index.ts, images/index.ts and wordpress/index.ts.
 */

export const imageViewSchema = z.object({
  id: z.string(),
  url: z.string(),
  media_type: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  bytes: z.number(),
  origin: imageOriginSchema,
  status: imageStatusSchema,
  description: z.string(),
  alt_text: z.string(),
  tags: z.array(z.string()),
  needs_description: z.boolean(),
  prompt: z.string().nullable(),
  source_url: z.string().nullable(),
  created_at: z.string(),
});
export type ImageViewT = z.infer<typeof imageViewSchema>;

const jobSummarySchema = z.object({
  id: z.string(),
  type: z.string(),
  status: z.string(),
  current_step: z.string().nullable(),
  steps: z.array(z.object({ name: z.string(), status: z.string() })),
  error: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable().optional(),
});
export type JobSummary = z.infer<typeof jobSummarySchema>;

const blockingCommentSchema = z.object({
  id: z.string(),
  kind: z.enum(["must_rule", "wrong_claim", "broken_promise"]),
  section_key: z.string(),
  quote: z.string(),
  problem: z.string(),
  suggestion: z.string(),
  rule_key: z.string().nullable(),
  claim_id: z.string().nullable(),
  /** open, handled by the person, or revised by the writer (older reports). */
  status: z.enum(["revised", "open", "handled"]),
});
export type BlockingCommentT = z.infer<typeof blockingCommentSchema>;

const personNoteSchema = z.object({
  section_key: z.string().nullable(),
  quote: z.string(),
  note: z.string(),
  rule_key: z.string().nullable(),
});
export type PersonNoteT = z.infer<typeof personNoteSchema>;

const factCheckClaimSchema = z.object({
  id: z.string(),
  claim: z.string(),
  kind: z.string(),
  status: z.enum(["supported", "contradicted", "not_found"]),
  source_url: z.string().nullable(),
  note: z.string(),
  /** Where the editor looked. "none" means the claim was not checked. */
  checked_against: z
    .enum(["writer_source", "site_post", "person_notes", "search", "none"])
    .nullable(),
  section_key: z.string().nullable(),
  /** False when an edit removed the claim's text from the article. */
  in_final: z.boolean().optional(),
});
export type FactCheckClaimT = z.infer<typeof factCheckClaimSchema>;

const factCheckSchema = z.object({
  version_id: z.string(),
  at: z.string(),
  claims: z.array(factCheckClaimSchema),
  searches_used: z.number(),
  error: z.string().nullable(),
});
export type FactCheckT = z.infer<typeof factCheckSchema>;

const ruleAssessmentSchema = z.object({
  rule_key: z.string(),
  tier: ruleTierSchema,
  result: z.enum(["met", "missed", "not_applicable"]),
  reason: z.string(),
});
export type RuleAssessmentT = z.infer<typeof ruleAssessmentSchema>;

const searchUsageSchema = z.object({
  budget: z.number(),
  cap: z.number().nullable(),
  writer: z.number(),
  seo: z.number().default(0),
  fact_check: z.number(),
  writer_search_available: z.boolean(),
  fact_check_search_available: z.boolean(),
  calls: z.array(z.object({ step: z.string(), granted: z.number(), used: z.number() })),
});
export type SearchUsageT = z.infer<typeof searchUsageSchema>;

const exemplarSchema = z.object({
  kind: z.enum(["site_post", "reference_text", "app_article"]),
  id: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  pinned: z.boolean(),
  note: z.string(),
});
export type ExemplarT = z.infer<typeof exemplarSchema>;

const appliedEditSchema = z.object({
  section_key: z.string().nullable(),
  /** The field changed, for an edit outside the text. */
  field: z.enum(["meta_title", "meta_description", "slug", "excerpt"]).nullable(),
  before: z.string(),
  after: z.string(),
  reason_kind: z.enum(["rule", "claim", "voice", "promise", "length", "link"]),
  rule_key: z.string().nullable(),
  reason: z.string(),
});
export type AppliedEditT = z.infer<typeof appliedEditSchema>;

const seoRequestSchema = z.object({
  where: z.string(),
  problem: z.string(),
  change: z.string(),
  rule_keys: z.array(z.string()),
  impact: z.enum(["high", "medium"]),
  /** Null when the writer gave no answer. */
  answer: z.enum(["done", "adapted", "declined"]).nullable(),
  note: z.string(),
  /** The writer's edits for the request that are in the text. */
  applied: z.number(),
  /** The writer's edits for it that could not be applied. */
  not_applied: z.array(z.string()),
});
export type SeoRequestT = z.infer<typeof seoRequestSchema>;

export const EDITOR_VERDICTS = ["approve", "revised", "needs_person", "not_reviewed"] as const;
export const editorVerdictSchema = z.enum(EDITOR_VERDICTS);
export type EditorVerdictT = z.infer<typeof editorVerdictSchema>;

export const editorialReportSchema = z.object({
  verdict: editorVerdictSchema,
  summary: z.string(),
  writer_note: z.string(),
  /** What the editor changed. Empty in older reports. */
  edits: z.array(appliedEditSchema),
  /** A problem edits could not repair; in older reports, why the draft was sent back. */
  blocking: z.array(blockingCommentSchema),
  notes_for_person: z.array(personNoteSchema),
  /** The risky claims the editor checked. Null when it did not read the draft. */
  fact_check: factCheckSchema.nullable(),
  /** The SEO specialist's reading. Null when it did not read, and in older reports. */
  seo: z
    .object({
      assessment: z.string(),
      requests: z.array(seoRequestSchema),
      for_person: z.array(z.string()),
      answered: z.boolean(),
    })
    .nullable()
    .default(null),
  rule_assessment: z.array(ruleAssessmentSchema),
  final_version_id: z.string().nullable(),
  warnings: z.array(z.string()),
  searches: searchUsageSchema,
  exemplars: z.array(exemplarSchema),
  writer_sources: z.array(
    z.object({ url: z.string(), title: z.string(), snippet: z.string().nullable() }),
  ),
  /** Cited pages that did not load. Links to pages that do not exist are removed. */
  broken_links: z.array(z.object({ url: z.string(), reason: z.string(), removed: z.boolean() })),
  person_rules: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      body: z.string(),
      reason: z.enum(["publisher", "needs_input"]),
      suggestion: z.string().nullable(),
    }),
  ),
  link_checks: z.record(
    z.string(),
    z.object({ ok: z.boolean(), reason: z.string(), checked_at: z.string() }),
  ),
  generated_at: z.string(),
  error: z.string().optional(),
});
export type EditorialReportT = z.infer<typeof editorialReportSchema>;

const keywordMeasureSchema = z.object({
  keyword: z.string(),
  in_title: z.boolean(),
  in_meta_title: z.boolean(),
  in_meta_description: z.boolean(),
  in_slug: z.boolean(),
  in_introduction: z.boolean(),
  headings_with_keyword: z.number(),
  occurrences: z.number(),
  close_in_title: z.boolean().optional(),
  close_in_introduction: z.boolean().optional(),
  close_occurrences: z.number().optional(),
  close_headings_with_keyword: z.number().optional(),
  longest_subphrase: z.string().nullable().optional(),
  longest_subphrase_occurrences: z.number().optional(),
});

export const measurementsSchema = z.object({
  revision: z.number(),
  version_id: z.string().nullable(),
  computed_at: z.string(),
  language: z.string(),
  words: z.number(),
  target_words: z.number().nullable(),
  requested_words: z.number().nullable(),
  title_chars: z.number(),
  meta_title_chars: z.number(),
  meta_description_chars: z.number(),
  excerpt_chars: z.number(),
  slug: z.string(),
  slug_words: z.number(),
  headings: z.array(z.object({ level: z.number(), text: z.string() })),
  h1_in_body: z.number(),
  paragraphs: z.number(),
  longest_paragraph_words: z.number(),
  keyword: keywordMeasureSchema.nullable(),
  external_links: z.object({
    total: z.number(),
    by_host: z.array(z.object({ host: z.string(), count: z.number() })),
    links: z.array(z.object({ url: z.string(), text: z.string(), section_key: z.string() })),
  }),
  /** The sources list at the end of the article. Older measurements have none. */
  sources_list: z
    .object({
      heading: z.string().nullable(),
      total: z.number(),
      links: z.array(z.object({ url: z.string(), text: z.string(), section_key: z.string() })),
    })
    .default({ heading: null, total: 0, links: [] }),
  internal_links: z.object({
    total: z.number(),
    links: z.array(z.object({ url: z.string(), text: z.string(), section_key: z.string() })),
  }),
  requested_links: z.array(z.object({ url: z.string(), title: z.string(), present: z.boolean() })),
  planned_headings_missing: z.array(z.string()),
  images: z.object({
    total: z.number(),
    missing_alt: z.array(
      z.object({ image_id: z.string().nullable(), slot: z.string(), src: z.string().nullable() }),
    ),
  }),
  unverified_links: z.array(z.object({ url: z.string(), reason: z.string() })),
});
export type MeasurementsT = z.infer<typeof measurementsSchema>;

export const commentSchema = z.object({
  id: z.string(),
  section_key: z.string(),
  quote: z.string().nullable(),
  body: z.string(),
  status: commentStatusSchema,
  version_id: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type CommentT = z.infer<typeof commentSchema>;

export const suggestionSchema = z.object({
  id: z.string(),
  section_key: z.string(),
  original_html: z.string(),
  proposed_html: z.string(),
  summary: z.string(),
  /** What the editor (or a comment) asked the writer to do. */
  instruction: z.string().nullable().optional(),
  comment_id: z.string().nullable(),
  base_version_id: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
});
export type SuggestionT = z.infer<typeof suggestionSchema>;

export const articleSchema = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string(),
  status: articleStatusSchema,
  kind: z.string(),
  idea_id: z.string().nullable(),
  refresh_post_id: z.unknown().nullable(),
  target_keyword: z.string(),
  excerpt: z.string(),
  meta_title: z.string(),
  meta_description: z.string(),
  attributes: z.record(z.string(), z.unknown()),
  wp_post_id: z.number().nullable(),
  wp_url: z.string().nullable(),
  wp_edit_url: z.string().nullable(),
  pushed_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  revision: z.number(),
  language: z.string(),
  direction: z.enum(["ltr", "rtl"]),
  secondary_keywords: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  target_word_count: z.number().nullable().default(null),
  playbook_version: z.object({ id: z.string(), number: z.number() }).nullable().default(null),
});
export type ArticleT = z.infer<typeof articleSchema>;

export const articleDetailSchema = z
  .object({
    article: articleSchema,
    current_version: z
      .object({
        id: z.string(),
        number: z.number(),
        html: z.string(),
        source: z.string(),
        created_at: z.string(),
      })
      .nullable(),
    sections: z.array(z.object({ key: z.string(), heading: z.string(), level: z.number() })),
    plan: z.unknown().nullable(),
    editorial_report: z.unknown().nullable(),
    measurements: z.unknown().nullable(),
    comments: z.array(commentSchema),
    suggestions: z.array(suggestionSchema),
    images: z.object({
      featured: imageViewSchema.nullable(),
      inline: z.array(
        z.object({
          image: imageViewSchema,
          section_key: z.string().nullable(),
          position: z.number(),
        }),
      ),
    }),
    latest_job: jobSummarySchema.nullable(),
  })
  .transform((d) => {
    const plan = storedPlanSchema.safeParse(d.plan);
    const report = editorialReportSchema.safeParse(d.editorial_report);
    const measured = measurementsSchema.safeParse(d.measurements);
    return {
      ...d,
      plan: plan.success ? plan.data : null,
      editorial_report: report.success ? report.data : null,
      measurements: measured.success ? measured.data : null,
    };
  });
export type ArticleDetail = z.infer<typeof articleDetailSchema>;
export type { StoredPlan };

export const saveResponseSchema = z.object({
  current_version_id: z.string().nullable(),
  version_number: z.number().nullable(),
  created_version: z.boolean(),
  revision: z.number(),
});

export const versionListSchema = z.object({
  current_version_id: z.string().nullable(),
  versions: z.array(
    z.object({
      id: z.string(),
      number: z.number(),
      source: versionSourceSchema,
      source_label: z.string().optional(),
      note: z.string().nullable(),
      author: z.string().nullable(),
      author_username: z.string().nullable().optional(),
      created_at: z.string(),
      word_count: z.number(),
    }),
  ),
});
export type VersionItem = z.infer<typeof versionListSchema>["versions"][number];

export const versionDetailSchema = z.object({
  id: z.string(),
  number: z.number(),
  source: versionSourceSchema,
  html: z.string(),
  word_count: z.number(),
  created_at: z.string(),
});

export const jobStartSchema = z.object({ job_id: z.string() }).loose();

/** PATCH /api/articles/:id answer. */
export const patchResponseSchema = z.object({
  article: z
    .object({
      target_keyword: z.string(),
      secondary_keywords: z.array(z.string()),
      slug: z.string(),
      meta_title: z.string(),
      meta_description: z.string(),
      categories: z.array(z.string()),
      tags: z.array(z.string()),
      target_word_count: z.number().nullable(),
      revision: z.number(),
    })
    .loose(),
  changed: z.array(z.string()),
  revision: z.number(),
});

export const versionResultSchema = z
  .object({ current_version_id: z.string().nullable(), version_number: z.number().nullable() })
  .loose();
export const acceptAllSchema = z.object({
  applied: z.array(z.string()),
  conflicts: z.array(z.string()),
  current_version_id: z.string().nullable(),
  version_number: z.number().nullable(),
});
export const measurementsResponseSchema = z.object({ measurements: measurementsSchema });
export const commentResponseSchema = z.object({ comment: commentSchema.nullable() });
export const okSchema = z.unknown();

export const connectionSchema = z.object({
  connection: z
    .object({
      base_url: z.string(),
      status: z.string(),
      site_name: z.string().nullable(),
      seo_plugins: wordpressSeoPluginsSchema.partial().nullable(),
      last_error: z.string().nullable().optional(),
    })
    .loose()
    .nullable(),
});

export const capabilitiesSchema = z.object({
  vision: z.boolean(),
  embeddings: z.boolean(),
  generation: z.object({
    usable: z.boolean(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    problem: z.string().optional(),
  }),
});

export const suggestListSchema = z.object({
  items: z.array(
    z.object({ image: imageViewSchema, score: z.number(), reason: z.string().optional() }),
  ),
});
export const imageListSchema = z.object({
  items: z.array(imageViewSchema),
  total: z.number(),
});
export const imageGenerateSchema = z.object({ job: z.object({ id: z.string() }).loose() });
/** GET /api/images/generate/:jobId: the job and the image a finished job made. */
export const generateResultSchema = z.object({
  job: z.object({ id: z.string(), status: z.string(), error: z.unknown().optional() }).loose(),
  image_id: z.string().nullable(),
  proposal_id: z.string().nullable(),
  image: imageViewSchema.nullable(),
});
export const acceptProposalSchema = z.object({ image: imageViewSchema }).loose();
export const imagePatchResponseSchema = z.object({ image: imageViewSchema }).loose();

export const ideaResponseSchema = z.object({ idea: ideaViewSchema });

// ---- queries ----

export function useArticle(id: string) {
  return useQuery({
    queryKey: qk.articles.detail(id),
    queryFn: async ({ signal }) => {
      await savesSettled(id);
      return api.get(`/api/articles/${id}`, articleDetailSchema, { signal });
    },
    // A cached copy may be older than the last save: the page waits for this fetch.
    refetchOnMount: "always",
    // The editor owns the text after load: never refetch on focus behind the editor's back.
    refetchOnWindowFocus: false,
  });
}

export function useWordPressConnection() {
  return useQuery({
    queryKey: qk.draft.wordpress(),
    queryFn: ({ signal }) => api.get("/api/wordpress/connection", connectionSchema, { signal }),
    staleTime: 60_000,
  });
}

export function useImageCapabilities() {
  return useQuery({
    queryKey: qk.draft.imageCapabilities(),
    queryFn: ({ signal }) => api.get("/api/images/capabilities", capabilitiesSchema, { signal }),
    staleTime: 60_000,
  });
}

export function useVersions(id: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.draft.versions(id),
    enabled,
    queryFn: ({ signal }) => api.get(`/api/articles/${id}/versions`, versionListSchema, { signal }),
  });
}

export function useVersion(id: string, n: number | null) {
  return useQuery({
    queryKey: qk.draft.version(id, n ?? 0),
    enabled: n !== null,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) =>
      api.get(`/api/articles/${id}/versions/${n}`, versionDetailSchema, { signal }),
  });
}

export function useImageGeneration(jobId: string | null) {
  return useQuery({
    queryKey: qk.draft.imageJob(jobId ?? "none"),
    enabled: Boolean(jobId),
    queryFn: ({ signal }) =>
      api.get(`/api/images/generate/${jobId}`, generateResultSchema, { signal }),
    refetchInterval: (q) => {
      const status = q.state.data?.job.status;
      return status === "succeeded" || status === "failed" || status === "cancelled" ? false : 2000;
    },
  });
}

export function useIdea(id: string | null) {
  return useQuery({
    queryKey: qk.ideas.detail(id ?? "none"),
    enabled: Boolean(id),
    queryFn: ({ signal }) => api.get(`/api/ideas/${id}`, ideaResponseSchema, { signal }),
  });
}

export function exportUrl(id: string, format: "md" | "html"): string {
  return `/api/articles/${id}/export?format=${format}`;
}
