import {
  confidenceSchema,
  EXPERIMENT_VERDICTS,
  unpublishedArticlesSchema,
} from "@scp/shared/performance";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";

export { confidenceSchema };
export type Confidence = z.infer<typeof confidenceSchema>;

const periodSchema = z.object({ start: z.string(), end: z.string() });
const statsSchema = z.object({
  clicks: z.number(),
  impressions: z.number(),
  ctr: z.number(),
  position: z.number().nullable(),
});

export const summarySchema = z.object({
  connected: z.boolean(),
  last_synced_at: z.string().nullable(),
  data_end: z.string().nullable(),
  period: z.object({ days: z.number(), current: periodSchema, previous: periodSchema }).nullable(),
  posts: z.number(),
  /** How much data the totals rest on, decided by the server. */
  confidence: confidenceSchema,
  totals: statsSchema.extend({
    previous: statsSchema,
    change: z.object({
      clicks_abs: z.number(),
      clicks_rel: z.number().nullable(),
      impressions_abs: z.number(),
      impressions_rel: z.number().nullable(),
    }),
  }),
  note: z.string(),
});
export type Summary = z.infer<typeof summarySchema>;

const changeSchema = z.object({
  clicks_abs: z.number(),
  clicks_rel: z.number().nullable(),
  impressions_abs: z.number(),
  impressions_rel: z.number().nullable(),
  position_abs: z.number().nullable(),
});

export const pageRowSchema = z.object({
  wp_post_id: z.string(),
  title: z.string(),
  url: z.string(),
  published_at: z.string().nullable(),
  article_id: z.string().nullable(),
  playbook_version: z.union([z.number(), z.string()]).nullable(),
  length_band: z.string().nullable(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: z.number(),
  position: z.number().nullable(),
  previous: statsSchema,
  change: changeSchema,
  confidence: confidenceSchema,
  /** The same rule the weekly refresh proposal uses, decided by the server. */
  declining: z.boolean(),
  days_with_data: z.number(),
});
export type PageRow = z.infer<typeof pageRowSchema>;

const pagesSchema = z.object({
  pages: z.array(pageRowSchema),
  total: z.number(),
  page: z.number(),
  page_size: z.number(),
  last_synced_at: z.string().nullable(),
});

const detailSchema = z.object({
  page: z.object({
    wp_post_id: z.string(),
    wp_id: z.number(),
    url: z.string(),
    title: z.string(),
    published_at: z.string().nullable(),
    clicks: z.number(),
    impressions: z.number(),
    ctr: z.number(),
    position: z.number().nullable(),
    previous: statsSchema,
    change: changeSchema,
    days_with_data: z.number(),
    confidence: confidenceSchema,
    period: z.object({ days: z.number(), current: periodSchema, previous: periodSchema }),
  }),
  series: z.array(
    z.object({
      date: z.string(),
      clicks: z.number(),
      impressions: z.number(),
      ctr: z.number(),
      position: z.number().nullable(),
    }),
  ),
  queries: z.array(
    z.object({
      query: z.string(),
      clicks: z.number(),
      impressions: z.number(),
      position: z.number(),
      previous_clicks: z.number(),
      previous_impressions: z.number(),
    }),
  ),
  data_end: z.string().nullable(),
});
export type PageDetail = z.infer<typeof detailSchema>;

const windowSchema = periodSchema.merge(statsSchema);
export const beforeAfterSchema = z.object({
  date: z.string(),
  window_days: z.number(),
  before: windowSchema,
  after: windowSchema,
  /** Null when a day of either window has no stored data: say so, never show a number. */
  change: z
    .object({
      clicks_abs: z.number(),
      impressions_abs: z.number(),
      ctr_abs: z.number(),
      position_abs: z.number().nullable(),
    })
    .nullable(),
  confidence: confidenceSchema,
  data_end: z.string().nullable(),
  notes: z.array(z.string()),
});
export type BeforeAfter = z.infer<typeof beforeAfterSchema>;

const connectionSchema = z.object({
  connection: z
    .object({
      property: z.string(),
      client_email: z.string(),
      has_key: z.boolean(),
      status: z.string(),
      last_checked_at: z.string().nullable(),
      last_error: z.string().nullable(),
    })
    .nullable(),
});

export const experimentSchema = z.object({
  id: z.string(),
  name: z.string(),
  dimension: z.string(),
  notes: z.string(),
  status: z.string(),
  created_at: z.string(),
});
export type Experiment = z.infer<typeof experimentSchema>;

const spreadSchema = z.object({ median: z.number(), q1: z.number(), q3: z.number() });
const diffSchema = z.object({ diff: z.number(), low: z.number(), high: z.number() });
export const resultsSchema = z.object({
  experiment: experimentSchema,
  measure: z.string(),
  level: z.number(),
  groups: z.array(
    z.object({
      value: z.string(),
      articles: z.number(),
      low_confidence_articles: z.number(),
      never_appeared: z.number(),
      too_small: z.boolean(),
      clicks: spreadSchema,
      impressions: spreadSchema,
      is_reference: z.boolean(),
      vs_reference: z.object({ clicks: diffSchema, impressions: diffSchema }).nullable(),
    }),
  ),
  excluded: z.object({
    refresh_articles: z.number(),
    waiting_for_data: z.number(),
    not_tagged: z.number(),
  }),
  verdict: z.enum(EXPERIMENT_VERDICTS),
  reading: z.string(),
});
export type ExperimentResults = z.infer<typeof resultsSchema>;

/** Fallback lists when no search data exists. */
const articleListSchema = z.object({
  articles: z.array(
    z.object({ id: z.string(), title: z.string(), updated_at: z.string(), status: z.string() }),
  ),
  total: z.number(),
  page_size: z.number(),
});
const postListSchema = z.object({
  posts: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      url: z.string(),
      published_at: z.string().nullable(),
    }),
  ),
  total: z.number(),
  last_synced_at: z.string().nullable(),
});

const articleTagsSchema = z.object({
  article: z.object({ attributes: z.record(z.string(), z.unknown()).nullable() }).loose(),
});

/** The group each experiment puts an article in: `{ [experimentId]: value }`. */
export function useArticleExperimentTags(articleId: string | null) {
  return useQuery({
    queryKey: qk.articles.experimentTags(articleId ?? ""),
    enabled: articleId !== null,
    queryFn: async ({ signal }) => {
      const r = await api.get(`/api/articles/${articleId}`, articleTagsSchema, { signal });
      const raw = r.article.attributes?.experiment;
      const tags: Record<string, string> = {};
      if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw)) if (typeof v === "string") tags[k] = v;
      }
      return tags;
    },
  });
}

export function useSummary() {
  return useQuery({
    queryKey: qk.performance.summary(),
    queryFn: ({ signal }) => api.get("/api/performance/summary", summarySchema, { signal }),
  });
}

export function useConnection() {
  return useQuery({
    queryKey: qk.performance.connection(),
    queryFn: ({ signal }) => api.get("/api/performance/connection", connectionSchema, { signal }),
  });
}

/** Every page of the list, so search, the Slipping filter and sorting work across all posts. */
export function useAllPages(days: 28 | 90) {
  return useQuery({
    queryKey: qk.performance.pages(days),
    queryFn: async ({ signal }) => {
      const first = await api.get("/api/performance/pages", pagesSchema, {
        query: { days },
        signal,
      });
      const count = Math.ceil(first.total / first.page_size);
      const rest = await Promise.all(
        Array.from({ length: Math.max(0, count - 1) }, (_, i) =>
          api.get("/api/performance/pages", pagesSchema, {
            query: { days, page: i + 2 },
            signal,
          }),
        ),
      );
      return { rows: [first, ...rest].flatMap((p) => p.pages), lastSyncedAt: first.last_synced_at };
    },
  });
}

export function useDetail(id: string | null, days: 28 | 90) {
  return useQuery({
    queryKey: qk.performance.detail(id ?? "", days),
    enabled: id !== null,
    queryFn: ({ signal }) =>
      api.get(`/api/performance/pages/${id}`, detailSchema, { query: { days }, signal }),
  });
}

export function useBeforeAfter(id: string, date: string | null, window: number) {
  return useQuery({
    queryKey: qk.performance.beforeAfter(id, date ?? "", window),
    enabled: date !== null,
    queryFn: ({ signal }) =>
      api.get(`/api/performance/pages/${id}/before-after`, beforeAfterSchema, {
        query: { date, window },
        signal,
      }),
  });
}

export function useExperiments() {
  return useQuery({
    queryKey: qk.experiments.list(),
    queryFn: ({ signal }) =>
      api.get("/api/experiments", z.object({ experiments: z.array(experimentSchema) }), {
        signal,
      }),
  });
}

export function useExperimentResults(id: string | null) {
  return useQuery({
    queryKey: qk.experiments.results(id ?? ""),
    enabled: id !== null,
    queryFn: ({ signal }) => api.get(`/api/experiments/${id}/results`, resultsSchema, { signal }),
  });
}

/** Pushed articles that are not live yet (all of them, the endpoint is not paged). */
export function useUnpublished() {
  return useQuery({
    queryKey: [...qk.performance.all(), "unpublished"],
    queryFn: ({ signal }) =>
      api.get("/api/performance/unpublished", unpublishedArticlesSchema, { signal }),
  });
}

/** Every page of the pushed articles, because the live ones can all be on a later page. */
export function usePushedArticles(enabled: boolean) {
  return useQuery({
    queryKey: qk.articles.list({ view: "published", all: true }),
    enabled,
    queryFn: async ({ signal }) => {
      const get = (page: number) =>
        api.get("/api/articles", articleListSchema, {
          query: { view: "published", page },
          signal,
        });
      const first = await get(1);
      const count = Math.ceil(first.total / first.page_size);
      const rest = await Promise.all(
        Array.from({ length: Math.max(0, count - 1) }, (_, i) => get(i + 2)),
      );
      return { articles: [first, ...rest].flatMap((p) => p.articles), total: first.total };
    },
  });
}

export function useSyncedPosts(enabled: boolean) {
  return useQuery({
    queryKey: ["wordpress", "posts", "published-page"] as const,
    enabled,
    queryFn: ({ signal }) => api.get("/api/wordpress/posts", postListSchema, { signal }),
  });
}
export { articleListSchema, postListSchema };
