import { articleKindSchema, articleStatusSchema } from "@scp/shared/model";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";

const latestJobSchema = z.object({
  id: z.string(),
  type: z.string(),
  status: z.string(),
  current_step: z.string().nullable(),
  steps: z.array(z.object({ name: z.string(), status: z.string() })),
  error: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable().optional(),
});

/* Mirrors the list in server/src/modules/articles/index.ts; the server has no shared schema for it. */
export const draftRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: articleStatusSchema,
  target_keyword: z.string(),
  kind: articleKindSchema,
  word_count: z.number().nullable(),
  /** The AI editor's verdict; null before the writer finished. */
  editor_verdict: z.enum(["approve", "revised", "needs_person", "not_reviewed"]).nullable(),
  /** Problems the editor left for the person. */
  open_comments: z.number(),
  pending_suggestions: z.number(),
  updated_at: z.string(),
  pushed_at: z.string().nullable().optional(),
  /** Username of the person whose edit made the current text. Null for AI text. */
  last_edited_by: z.string().nullable().optional(),
  playbook_version: z.object({ id: z.string(), number: z.number() }).nullable().optional(),
  latest_job: latestJobSchema.nullable(),
});
export type DraftRow = z.infer<typeof draftRowSchema>;

export const draftListSchema = z.object({
  articles: z.array(draftRowSchema),
  total: z.number().int(),
  page: z.number().int(),
  page_size: z.number().int(),
});

export type DraftList = z.infer<typeof draftListSchema>;

const createdSchema = z.object({ id: z.string(), job_id: z.string() });

export type StatusFilter =
  "active" | "review" | "outline_review" | "in_progress" | "failed" | "archived";
export const STATUS_FILTERS: StatusFilter[] = [
  "active",
  "review",
  "outline_review",
  "in_progress",
  "failed",
  "archived",
];

/** The statuses each filter asks the server for, comma separated (`status=a,b`). */
const FILTER_STATUSES: Record<Exclude<StatusFilter, "active">, string> = {
  review: "review",
  outline_review: "outline_review",
  in_progress: "queued,working",
  failed: "failed",
  archived: "archived",
};

/** Older links used `status=queued` or `status=working`; both mean in progress now. */
export function parseStatusFilter(raw: string | null): StatusFilter {
  if (raw === "queued" || raw === "working") return "in_progress";
  return STATUS_FILTERS.includes(raw as StatusFilter) ? (raw as StatusFilter) : "active";
}

export type DraftFilters = { status: StatusFilter; q: string; page: number };

export function isRunning(row: DraftRow): boolean {
  return row.status === "queued" || row.status === "working";
}

const POLL_MS = 3000;

/** The list, refetched every few seconds while any row is queued or being written. */
export function useDraftList(f: DraftFilters) {
  return useQuery<DraftList>({
    queryKey: qk.articles.list({ ...f }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.articles.some(isRunning) ? POLL_MS : false),
    queryFn: ({ signal }) =>
      api.get("/api/articles", draftListSchema, {
        signal,
        query:
          f.status === "active"
            ? { view: "drafts", q: f.q, page: f.page }
            : { status: FILTER_STATUSES[f.status], q: f.q, page: f.page },
      }),
  });
}

export function useDraftMutations() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.articles.all() });
    void qc.invalidateQueries({ queryKey: qk.nav.counts() });
  };
  const archive = useMutation({
    mutationFn: (id: string) => api.send("POST", `/api/articles/${id}/archive`),
    onSuccess: refresh,
  });
  const unarchive = useMutation({
    mutationFn: (id: string) => api.send("POST", `/api/articles/${id}/unarchive`),
    onSuccess: refresh,
  });
  const retry = useMutation({
    mutationFn: (id: string) => api.send("POST", `/api/articles/${id}/retry`),
    onSuccess: refresh,
  });
  const cancel = useMutation({
    mutationFn: (jobId: string) => api.send("POST", `/api/jobs/${jobId}/cancel`),
    onSuccess: refresh,
  });
  const create = useMutation({
    mutationFn: (body: { title: string; target_keyword?: string; angle?: string }) =>
      api.post("/api/articles", body, createdSchema),
    onSuccess: refresh,
  });
  return { archive, unarchive, retry, cancel, create };
}
