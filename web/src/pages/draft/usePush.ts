import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client.js";
import {
  isTerminal,
  jobErrorMessage,
  jobListSchema,
  useJob,
  useTrackedJob,
} from "../../api/jobs.js";
import { qk } from "../../api/keys.js";
import type { ArticleDetail } from "./api.js";

const PUSH_JOB = "wordpress.push";
/** Between attempts to load the article after its push ended. */
const RELOAD_RETRY_MS = 5000;

const isActive = (status: string) => status === "queued" || status === "running";

export type PushWatch = {
  /** The article is being sent to WordPress: nothing about it may change. */
  locked: boolean;
  /** Changes must wait. Like `locked`, but not yet while the last ones are saved for the push. */
  hold: boolean;
  /** A push job is queued or running. */
  running: boolean;
  jobId: string | null;
  /** Why the last push did not finish, or null. */
  failure: { reason: string | null } | null;
  dismissFailure: () => void;
  /** Lock the editor from the click until the server has answered. */
  setStarting: (starting: boolean) => void;
  /** The server accepted a push. */
  started: (jobId: string) => void;
  /** The server refused a change because a push runs, maybe one started somewhere else. */
  noticed: () => void;
  dialogOpen: boolean;
  setDialogOpen: (open: boolean) => void;
};

/**
 * Watches the push of the open article, wherever it was started. It belongs to the page, not to
 * the progress dialog, so closing the dialog or opening the draft again does not lose the end.
 */
export function usePush(detail: ArticleDetail): PushWatch {
  const qc = useQueryClient();
  const articleId = detail.article.id;
  const [jobId, setJobId] = useTrackedJob(`draft:${articleId}:push`);
  const [startedId, setStartedId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [looking, setLooking] = useState(false);
  // Remembered, so the message does not come back when the draft is opened again.
  const [dismissed, setDismissed] = useTrackedJob(`draft:${articleId}:push-dismissed`);
  const [dialogOpen, setDialogOpen] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The article names its newest job. That finds a push started in another tab or by someone else.
  const latest = detail.latest_job?.type === PUSH_JOB ? detail.latest_job : null;
  const latestId = latest?.id ?? null;
  useLayoutEffect(() => {
    if (latestId) setJobId(latestId);
  }, [latestId, setJobId]);

  const query = useJob(jobId);
  const job = query.data;
  const lost =
    query.error instanceof ApiError && query.error.status >= 400 && query.error.status < 500;
  let running = false;
  if (jobId !== null) {
    if (job) running = !isTerminal(job) && !lost;
    else if (!lost)
      running = startedId === jobId || (latestId === jobId && isActive(latest?.status ?? ""));
  }

  // From the end of the job until the article is loaded again the editor stays locked, because a
  // finished push closes the article for editing.
  const [phase, setPhase] = useState<"idle" | "running" | "ended">(running ? "running" : "idle");
  if (running && phase !== "running") setPhase("running");
  if (!running && phase === "running") setPhase("ended");

  const reloadArticle = useCallback(async (): Promise<boolean> => {
    const key = qk.articles.detail(articleId);
    try {
      await qc.refetchQueries({ queryKey: key, exact: true }, { throwOnError: true });
      return true;
    } catch (err) {
      // An article that is gone will not come back; anything else is worth another try.
      return err instanceof ApiError && err.status >= 400 && err.status < 500;
    }
  }, [qc, articleId]);

  const unfinished = job?.status === "failed" || job?.status === "cancelled";
  useEffect(() => {
    if (phase !== "ended") return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void qc.invalidateQueries({ queryKey: qk.articles.list({}) });
    void qc.invalidateQueries({ queryKey: qk.nav.counts() });
    const load = async () => {
      const ok = await reloadArticle();
      if (!current) return;
      // Nothing was finished, so the text can be edited even if it could not be loaded again.
      if (ok || unfinished) setPhase("idle");
      else timer = setTimeout(() => void load(), RELOAD_RETRY_MS);
    };
    void load();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [phase, unfinished, reloadArticle, qc]);

  const started = useCallback(
    (id: string) => {
      setJobId(id);
      setStartedId(id);
      setDismissed(null);
      setDialogOpen(true);
    },
    [setJobId, setDismissed],
  );

  const lookingRef = useRef(false);
  const noticed = useCallback(() => {
    if (lookingRef.current) return;
    lookingRef.current = true;
    setLooking(true);
    void (async () => {
      try {
        const { jobs } = await api.get("/api/jobs", jobListSchema, {
          query: { subject_type: "article", subject_id: articleId, limit: 20 },
        });
        const push = jobs.find((j) => j.type === PUSH_JOB && isActive(j.status));
        if (!mounted.current) return;
        if (push) {
          qc.setQueryData(qk.jobs.detail(push.id), push);
          setJobId(push.id);
          setStartedId(push.id);
        } else {
          // It ended in the meantime.
          await reloadArticle();
        }
      } catch {
        // The next save finds out again.
      } finally {
        lookingRef.current = false;
        if (mounted.current) setLooking(false);
      }
    })();
  }, [articleId, qc, reloadArticle, setJobId]);

  // The article already names the reason while the job itself loads.
  const ended = job ?? (latestId === jobId ? latest : null);
  const failure =
    detail.article.status === "review" &&
    phase === "idle" &&
    ended?.status === "failed" &&
    dismissed !== ended.id
      ? { reason: jobErrorMessage(ended.error) }
      : null;

  return {
    locked: phase !== "idle" || starting || looking,
    hold: phase !== "idle" || looking,
    running,
    jobId,
    failure,
    dismissFailure: () => setDismissed(jobId),
    setStarting,
    started,
    noticed,
    dialogOpen,
    setDialogOpen,
  };
}
