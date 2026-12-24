import { jobStatusSchema } from "@scp/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { z } from "zod";
import { ApiError, api } from "./client.js";
import { qk } from "./keys.js";

/*
 * Mirrors toJobView in server/src/http/routes/jobs.ts. The server has no shared schema for it
 * yet; if one is added to @scp/shared, import it here and delete this copy.
 */
export const jobViewSchema = z.object({
  id: z.string(),
  type: z.string(),
  status: jobStatusSchema,
  steps: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      started_at: z.string().nullable(),
      finished_at: z.string().nullable(),
    }),
  ),
  current_step: z.string().nullable(),
  attempts: z.number(),
  max_attempts: z.number(),
  error: z.unknown().nullable(),
  cancel_requested: z.boolean(),
  subject_type: z.string().nullable(),
  subject_id: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  run_after: z.string(),
});
export type JobView = z.infer<typeof jobViewSchema>;
export const jobListSchema = z.object({ jobs: z.array(jobViewSchema) });

export const TERMINAL_STATUSES = ["succeeded", "failed", "cancelled"] as const;
export function isTerminal(job: Pick<JobView, "status"> | undefined): boolean {
  return job ? (TERMINAL_STATUSES as readonly string[]).includes(job.status) : false;
}

/** A readable message from a job's stored error, whatever its shape. */
export function jobErrorMessage(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  if (typeof error === "string") return error;
  if (typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.message === "string") return e.message;
    if (typeof e.code === "string") return e.code;
  }
  return String(error);
}

const POLL_MS = 2000;
const POLL_MAX_MS = 30_000;
/** Failed loads in a row, per job id, to slow the polling down. */
const failures = new Map<string, number>();

/** A 4xx answer will not change by asking again. 408 and 429 are passing states. */
function isFinal(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
}

/**
 * Polls GET /api/jobs/:id every 2 seconds while the job is queued or running and stops on a
 * terminal state or a 4xx answer. Network and server errors slow it down. A hidden tab does not
 * poll; showing it again asks at once. The result lives in the query cache, so leaving the page
 * and coming back resumes from the last known state. Pass null for "no job".
 */
export function useJob(jobId: string | null | undefined) {
  return useQuery({
    queryKey: qk.jobs.detail(jobId ?? "none"),
    enabled: Boolean(jobId),
    queryFn: async ({ signal }) => {
      const id = jobId ?? "";
      try {
        const job = await api.get(`/api/jobs/${id}`, jobViewSchema, { signal });
        failures.delete(id);
        return job;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) forgetJob(id);
        if (!signal.aborted) failures.set(id, (failures.get(id) ?? 0) + 1);
        throw err;
      }
    },
    refetchInterval: (q) => {
      if (isTerminal(q.state.data) || isFinal(q.state.error)) return false;
      return Math.min(POLL_MS * 2 ** (failures.get(jobId ?? "") ?? 0), POLL_MAX_MS);
    },
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
}

/** Retry and cancel for one job. Both update the cached job immediately. */
export function useJobActions(jobId: string | null | undefined) {
  const qc = useQueryClient();
  const onSuccess = (job: JobView) => {
    qc.setQueryData(qk.jobs.detail(job.id), job);
    void qc.invalidateQueries({ queryKey: qk.jobs.all() });
  };
  const retry = useMutation({
    mutationFn: () => api.post(`/api/jobs/${jobId}/retry`, {}, jobViewSchema),
    onSuccess,
  });
  const cancel = useMutation({
    mutationFn: () => api.post(`/api/jobs/${jobId}/cancel`, {}, jobViewSchema),
    onSuccess,
  });
  return { retry, cancel };
}

const STORE_PREFIX = "scp.job.";

/** Removes a job that no longer exists from what pages remember, so it does not come back. */
function forgetJob(jobId: string): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(STORE_PREFIX) && sessionStorage.getItem(key) === jobId)
        sessionStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable: nothing was remembered there.
  }
}

/**
 * Remembers the job a page started under a stable key (for example `draft:<id>:write`) in
 * sessionStorage, so the progress view comes back after navigation or a reload.
 *
 *   const [jobId, setJobId] = useTrackedJob(`ideas:generate`);
 *   const job = useJob(jobId);
 */
export function useTrackedJob(key: string): [string | null, (id: string | null) => void] {
  const storageKey = STORE_PREFIX + key;
  const [id, setId] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(storageKey);
    } catch {
      return null;
    }
  });
  const set = useCallback(
    (next: string | null) => {
      setId(next);
      try {
        if (next) sessionStorage.setItem(storageKey, next);
        else sessionStorage.removeItem(storageKey);
      } catch {
        // Storage unavailable: the id is kept in memory only.
      }
    },
    [storageKey],
  );
  return [id, set];
}
