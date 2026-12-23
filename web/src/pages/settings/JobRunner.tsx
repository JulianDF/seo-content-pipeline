import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTrackedJob } from "../../api/jobs.js";
import { qk } from "../../api/keys.js";
import { t } from "../../i18n/t.js";
import { Button, type ButtonVariant } from "../../ui/Button.js";
import { JobProgress, type PlannedStep } from "../../ui/JobProgress.js";
import { useAction } from "./common.js";
import s from "./common.module.css";

export type JobAction = {
  id: string;
  label: string;
  variant?: ButtonVariant;
  icon?: ReactNode;
  /** Starts the job and returns its id. */
  start: () => Promise<string>;
};

/**
 * Buttons that start a background job, and the job's progress below them. The job id is kept
 * under `trackKey` so progress survives navigation. Failures are shown by JobProgress with
 * Retry; a failure to start shows a toast.
 */
export function JobRunner({
  trackKey,
  actions,
  title,
  steps,
  disabled = false,
  disabledReason,
  onSettled,
  invalidate = [qk.settings.all()],
}: {
  trackKey: string;
  actions: JobAction[];
  title: string;
  steps?: PlannedStep[];
  disabled?: boolean;
  disabledReason?: ReactNode;
  onSettled?: () => void;
  invalidate?: ReadonlyArray<readonly unknown[]>;
}) {
  const qc = useQueryClient();
  const [jobId, setJobId] = useTrackedJob(trackKey);
  const [settled, setSettled] = useState(false);
  const { run, pending } = useAction();

  async function start(action: JobAction) {
    const res = await run(action.start, { title: t("settings.job.startFailed", { name: title }) });
    if (res.ok) {
      setSettled(false);
      setJobId(res.value);
    }
  }

  return (
    <div className={s.jobRunner}>
      <div className={s.actions}>
        {actions.map((a) => (
          <Button
            key={a.id}
            variant={a.variant ?? "secondary"}
            icon={a.icon}
            loading={pending}
            disabled={disabled}
            onClick={() => void start(a)}
          >
            {a.label}
          </Button>
        ))}
        {settled && jobId && (
          <Button variant="quiet" onClick={() => setJobId(null)}>
            {t("settings.job.dismiss")}
          </Button>
        )}
      </div>
      {disabled && disabledReason && <p className={s.muted}>{disabledReason}</p>}
      {jobId && (
        <div className={s.jobBody}>
          <JobProgress
            jobId={jobId}
            title={title}
            {...(steps ? { steps } : {})}
            onSettled={() => {
              setSettled(true);
              for (const key of invalidate) void qc.invalidateQueries({ queryKey: key });
              onSettled?.();
            }}
          />
        </div>
      )}
    </div>
  );
}
