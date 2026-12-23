import {
  type IdeaView,
  ideasSummarySchema,
  ideaViewSchema,
  type RejectReason,
} from "@scp/shared/ideas";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";

export const PAGE_SIZE_FALLBACK = 25;

export const ideaListSchema = z.object({
  ideas: z.array(ideaViewSchema),
  total: z.number().int(),
  page: z.number().int(),
  page_size: z.number().int(),
});
export type IdeaList = z.infer<typeof ideaListSchema>;

const ideaEnvelope = z.object({ idea: ideaViewSchema });
const acceptedSchema = z.object({ article_id: z.string(), job_id: z.string() });
const jobStartedSchema = z.object({ job_id: z.string() });
const clusterListSchema = z.object({
  clusters: z.array(z.object({ id: z.string(), name: z.string() }).loose()),
});

export type IdeaStatusView = "open" | "accepted" | "rejected";
export type IdeaFilters = {
  status: IdeaStatusView;
  kind: "new" | "refresh" | undefined;
  /** Topic cluster id, or empty for all. */
  cluster: string;
  q: string;
  page: number;
};

/** The active topic clusters, for the cluster filter. */
export function useClusters() {
  return useQuery({
    queryKey: qk.ideas.clusters(),
    staleTime: 60_000,
    queryFn: ({ signal }) => api.get("/api/signals/clusters", clusterListSchema, { signal }),
    select: (d) => d.clusters,
  });
}

export function useIdeasSummary() {
  return useQuery({
    queryKey: qk.ideas.summary(),
    queryFn: ({ signal }) => api.get("/api/ideas/summary", ideasSummarySchema, { signal }),
  });
}

export function useIdeaList(f: IdeaFilters) {
  return useQuery({
    queryKey: qk.ideas.list({ ...f }),
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      api.get("/api/ideas", ideaListSchema, {
        signal,
        query: { status: f.status, kind: f.kind, cluster_id: f.cluster, q: f.q, page: f.page },
      }),
  });
}

/** All mutations of the page. They invalidate the lists, the summary and the navigation counts. */
export function useIdeaMutations() {
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.ideas.all() });
    void qc.invalidateQueries({ queryKey: qk.nav.counts() });
  };

  const accept = useMutation({
    mutationFn: (idea: IdeaView) =>
      api.post(`/api/ideas/${idea.id}/accept`, {}, acceptedSchema).then((r) => ({ ...r, idea })),
    onSuccess: () => {
      refresh();
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
    },
  });

  const reject = useMutation({
    mutationFn: (v: { id: string; reason: RejectReason; note: string }) =>
      api.post(
        `/api/ideas/${v.id}/reject`,
        { reason: v.reason, ...(v.note ? { note: v.note } : {}) },
        ideaEnvelope,
      ),
    onSuccess: refresh,
  });

  const reopen = useMutation({
    mutationFn: (id: string) => api.post(`/api/ideas/${id}/reopen`, {}, ideaEnvelope),
    onSuccess: refresh,
  });

  const patch = useMutation({
    mutationFn: (v: { id: string; body: Record<string, unknown> }) =>
      api.patch(`/api/ideas/${v.id}`, v.body, ideaEnvelope),
    onSuccess: refresh,
  });

  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post("/api/ideas", body, ideaEnvelope),
    onSuccess: refresh,
  });

  const generate = useMutation({
    mutationFn: () => api.post("/api/ideas/generate", {}, jobStartedSchema),
  });

  return { accept, reject, reopen, patch, create, generate, showError, refresh };
}
