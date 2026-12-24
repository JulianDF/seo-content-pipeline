import { canControlJob } from "@scp/shared";
import { Check, Circle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useApiErrorToast } from "../api/errors.js";
import { isTerminal, type JobView, jobErrorMessage, useJob, useJobActions } from "../api/jobs.js";
import { useCurrentUser } from "../auth/auth.js";
import { formatDuration, type MessageKey, t } from "../i18n/t.js";
import { Banner } from "./Banner.js";
import { Button } from "./Button.js";
import { cx } from "./cx.js";
import s from "./JobProgress.module.css";
import { Robot, type RobotState } from "./Robot.js";
import { robotFor } from "./robotSteps.js";
import { Spinner } from "./Spinner.js";
import { StatusDot } from "./StatusDot.js";
import type { Tone } from "./tone.js";

export type PlannedStep = { name: string; label: string };

export type JobProgressProps = {
  jobId: string;
  /** What the job does, as a short heading: "Writing the draft". */
  title: string;
  /**
   * The steps the job will run, in order, with readable labels. The server only knows steps
   * once they start, so this lets the user see what is still to come. Steps the server reports
   * that are not listed are shown with a humanised name.
   */
  steps?: PlannedStep[];
  orientation?: "vertical" | "horizontal";
  /** Called once when the job reaches a terminal state. */
  onSettled?: (job: JobView) => void;
  className?: string;
};

type StepState = "done" | "current" | "pending" | "failed" | "skipped";
const STATE_KEY: Record<StepState, MessageKey> = {
  done: "job.step.done",
  current: "job.step.current",
  pending: "job.step.pending",
  failed: "job.step.failed",
  skipped: "job.step.skipped",
};
const ROBOT_STATE: Record<StepState, RobotState> = {
  done: "done",
  current: "working",
  pending: "waiting",
  failed: "failed",
  skipped: "waiting",
};
const STATUS_TONE: Record<JobView["status"], Tone> = {
  queued: "neutral",
  running: "accent",
  succeeded: "success",
  failed: "danger",
  cancelled: "neutral",
};

function humanise(name: string): string {
  const words = name.replace(/[._-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function stepState(raw: string | undefined, jobStatus: JobView["status"]): StepState {
  if (raw === "succeeded" || raw === "done") return "done";
  if (raw === "failed") return "failed";
  if (raw === "skipped") return "skipped";
  if (raw === "running") return jobStatus === "running" ? "current" : "failed";
  return "pending";
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/**
 * Shows a background job as named steps with the current one marked, the elapsed time, the
 * error and Retry / Cancel (only to a user the server lets do that). Polls the job itself (useJob). Replaces bare spinners for anything
 * that takes more than a moment.
 */
export function JobProgress({
  jobId,
  title,
  steps,
  orientation = "vertical",
  onSettled,
  className,
}: JobProgressProps) {
  const query = useJob(jobId);
  const { retry, cancel } = useJobActions(jobId);
  const showError = useApiErrorToast();
  const { role } = useCurrentUser();
  const job = query.data;
  const terminal = isTerminal(job);

  const [settledKey, setSettledKey] = useState<string | null>(null);
  useEffect(() => {
    const key = job ? `${job.id}:${job.status}:${job.finished_at}` : null;
    if (job && terminal && settledKey !== key) {
      setSettledKey(key);
      onSettled?.(job);
    }
  }, [job, terminal, settledKey, onSettled]);

  if (query.isPending) {
    return (
      <div className={cx(s.progress, className)}>
        <Spinner size="sm" />
      </div>
    );
  }
  if (query.isError || !job) {
    return (
      <Banner
        tone="danger"
        title={t("job.loadFailed")}
        action={
          <Button size="sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        }
      />
    );
  }
  return (
    <JobProgressView
      job={job}
      title={title}
      {...(steps ? { steps } : {})}
      orientation={orientation}
      {...(className ? { className } : {})}
      retrying={retry.isPending}
      cancelling={cancel.isPending}
      {...(canControlJob(role, job.type)
        ? {
            onRetry: () =>
              retry.mutate(undefined, {
                onError: (err) => showError(err, { title: t("job.retry") }),
              }),
            onCancel: () =>
              cancel.mutate(undefined, {
                onError: (err) => showError(err, { title: t("job.cancel") }),
              }),
          }
        : {})}
    />
  );
}

export type JobProgressViewProps = {
  job: JobView;
  title: string;
  steps?: PlannedStep[];
  orientation?: "vertical" | "horizontal";
  onRetry?: () => void;
  onCancel?: () => void;
  retrying?: boolean;
  cancelling?: boolean;
  className?: string;
};

/** The presentational part of JobProgress, for a job you already have. */
export function JobProgressView({
  job,
  title,
  steps: planned = [],
  orientation = "vertical",
  onRetry,
  onCancel,
  retrying = false,
  cancelling = false,
  className,
}: JobProgressViewProps) {
  const terminal = isTerminal(job);
  const now = useNow(!terminal);

  // A step without a label of its own still says when it is AI.
  const stepName = (name: string) =>
    robotFor(job.type, name) ? t("job.step.ai", { step: humanise(name) }) : humanise(name);

  // Planned steps in order. A step the server reported that is not planned (some jobs
  // have steps that depend on settings, and older jobs had other ones) goes right after the step
  // the server ran before it, so the list keeps the order things happened in.
  const reported = new Map(job.steps.map((st) => [st.name, st]));
  const rows = planned.map((p) => ({ name: p.name, label: p.label, raw: reported.get(p.name) }));
  job.steps.forEach((st, i) => {
    if (planned.some((p) => p.name === st.name)) return;
    const row = { name: st.name, label: stepName(st.name), raw: st };
    const before = i > 0 ? rows.findIndex((r) => r.name === job.steps[i - 1]?.name) : -1;
    if (before >= 0) rows.splice(before + 1, 0, row);
    else if (i === 0 && rows.length > 0) rows.unshift(row);
    else rows.push(row);
  });

  const startedAt = job.started_at ?? job.created_at;
  const endAt = job.finished_at ? new Date(job.finished_at).getTime() : now;
  const elapsed = (endAt - new Date(startedAt).getTime()) / 1000;
  const queuedFor = (now - new Date(job.created_at).getTime()) / 1000;
  const errorText = jobErrorMessage(job.error);
  // The robot of the current step moves, so the status word next to it needs no pulse.
  const robotAtWork = robotFor(job.type, job.current_step) !== null;
  const statusKey = `job.status.${job.status}` as MessageKey;

  return (
    <section className={cx(s.progress, s[orientation], className)} aria-label={title}>
      <header className={s.header}>
        <h3 className={s.title}>{title}</h3>
        <div className={s.meta}>
          <StatusDot
            tone={STATUS_TONE[job.status]}
            pulse={job.status === "running" && !robotAtWork}
            hollow={job.status === "queued"}
          >
            {job.cancel_requested && !terminal ? t("job.cancelling") : t(statusKey)}
          </StatusDot>
          {job.status !== "queued" && (
            <span className={s.time}>
              {terminal
                ? t("job.took", { time: formatDuration(elapsed) })
                : t("job.elapsed", { time: formatDuration(elapsed) })}
            </span>
          )}
          {job.attempts > 1 && (
            <span className={s.time}>
              {t("job.attempt", { attempt: job.attempts, max: job.max_attempts })}
            </span>
          )}
        </div>
      </header>

      {rows.length > 0 && (
        <ol className={s.steps} aria-label={t("job.stepsLabel")}>
          {rows.map((row) => {
            const state = stepState(row.raw?.status, job.status);
            const robot = robotFor(job.type, row.name);
            return (
              <li
                key={row.name}
                className={s.step}
                data-state={state}
                aria-current={state === "current" ? "step" : undefined}
              >
                {robot ? (
                  <Robot as={robot} state={ROBOT_STATE[state]} />
                ) : (
                  <span className={s.marker} aria-hidden="true">
                    {state === "done" && <Check />}
                    {state === "failed" && <X />}
                    {state === "current" && <Spinner size="sm" label={null} />}
                    {(state === "pending" || state === "skipped") && <Circle />}
                  </span>
                )}
                <span className={s.stepLabel}>
                  {row.label}
                  <span className="visually-hidden">, {t(STATE_KEY[state])}</span>
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {job.status === "queued" && queuedFor > 30 && <p className={s.note}>{t("job.queuedLong")}</p>}

      {job.status === "failed" && errorText && (
        <Banner tone="danger" title={t("job.status.failed")}>
          {errorText}
        </Banner>
      )}

      {(((job.status === "failed" || job.status === "cancelled") && onRetry) ||
        (!terminal && onCancel)) && (
        <div className={s.actions}>
          {(job.status === "failed" || job.status === "cancelled") && onRetry && (
            <Button size="sm" variant="primary" loading={retrying} onClick={onRetry}>
              {t("job.retry")}
            </Button>
          )}
          {!terminal && onCancel && (
            <Button
              size="sm"
              variant="quiet"
              disabled={job.cancel_requested}
              loading={cancelling}
              onClick={onCancel}
            >
              {job.cancel_requested ? t("job.cancelling") : t("job.cancel")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
