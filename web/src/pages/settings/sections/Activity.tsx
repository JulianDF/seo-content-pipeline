import { canControlJob, JOB_STATUSES, type JobStatus } from "@scp/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../api/client.js";
import { type JobView, jobErrorMessage, useJobActions } from "../../../api/jobs.js";
import { qk } from "../../../api/keys.js";
import { useCurrentUser } from "../../../auth/auth.js";
import {
  formatDateTime,
  formatDuration,
  formatRelative,
  type MessageKey,
  t,
} from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Field } from "../../../ui/Field.js";
import { Link } from "../../../ui/Link.js";
import { robotFor } from "../../../ui/robotSteps.js";
import { Select } from "../../../ui/Select.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Table } from "../../../ui/Table.js";
import type { Tone } from "../../../ui/tone.js";
import { describeError, Group, SectionPage, useAction } from "../common.js";
import s from "../common.module.css";
import { jobListSchema } from "../schemas.js";

const TYPE_LABEL: Record<string, MessageKey> = {
  "article.write": "settings.job.type.article.write",
  "article.rewrite": "settings.job.type.article.rewrite",
  "wordpress.push": "settings.job.type.wordpress.push",
  "wordpress.sync": "settings.job.type.wordpress.sync",
  "wordpress.import_media": "settings.job.type.wordpress.import_media",
  "images.catalogue": "settings.job.type.images.catalogue",
  "images.generate": "settings.job.type.images.generate",
  "ideas.generate": "settings.job.type.ideas.generate",
  "ideas.topup": "settings.job.type.ideas.topup",
  "playbook.research": "settings.job.type.playbook.research",
  "playbook.sources": "settings.job.type.playbook.sources",
  "signals.rebuild": "settings.job.type.signals.rebuild",
  "voice.distill": "settings.job.type.voice.distill",
  "notifications.send": "settings.job.type.notifications.send",
  "notifications.watch": "settings.job.type.notifications.watch",
  "learning.collect": "settings.job.type.learning.collect",
  "learning.propose": "settings.job.type.learning.propose",
  "learning.observe": "settings.job.type.learning.observe",
  "learning.performance": "settings.job.type.learning.performance",
  "performance.sync": "settings.job.type.performance.sync",
  "performance.propose_refreshes": "settings.job.type.performance.propose_refreshes",
};

const TONE: Record<JobStatus, Tone> = {
  queued: "neutral",
  running: "accent",
  succeeded: "success",
  failed: "danger",
  cancelled: "neutral",
};

function humanise(name: string): string {
  const w = name.replace(/[._-]+/g, " ").trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

function typeLabel(type: string): string {
  const key = TYPE_LABEL[type];
  return key ? t(key) : humanise(type);
}

function RowActions({ job }: { job: JobView }) {
  const { retry, cancel } = useJobActions(job.id);
  const { run } = useAction();
  const { role } = useCurrentUser();
  const canRetry = job.status === "failed" || job.status === "cancelled";
  const canCancel = job.status === "queued" || job.status === "running";
  const name = typeLabel(job.type);
  if (!canControlJob(role, job.type)) return null;
  return (
    <span className={s.actions}>
      {canRetry && (
        <Button
          size="sm"
          loading={retry.isPending}
          aria-label={t("settings.activity.retry.label", { name })}
          onClick={() =>
            void run(() => retry.mutateAsync(), { title: t("settings.activity.retry.failed") })
          }
        >
          {t("settings.activity.retry")}
        </Button>
      )}
      {canCancel && (
        <Button
          size="sm"
          variant="quiet"
          loading={cancel.isPending}
          aria-label={t("settings.activity.cancel.label", { name })}
          onClick={() =>
            void run(() => cancel.mutateAsync(), { title: t("settings.activity.cancel.failed") })
          }
        >
          {t("settings.activity.cancel")}
        </Button>
      )}
    </span>
  );
}

export default function Activity() {
  const [status, setStatus] = useState<JobStatus | "">("");
  const jobs = useQuery({
    queryKey: qk.jobs.list({ status: status || undefined, page: "settings" }),
    queryFn: ({ signal }) =>
      api.get("/api/jobs", jobListSchema, {
        query: { limit: 100, status: status || undefined },
        signal,
      }),
    refetchInterval: 10_000,
  });
  const failed =
    status === "" ? (jobs.data?.jobs.filter((j) => j.status === "failed").length ?? 0) : 0;

  return (
    <SectionPage title={t("settings.nav.activity")} lede={t("settings.activity.lede")}>
      <Group id="jobs" title={t("settings.activity.recent")}>
        {failed > 0 && (
          <Banner
            tone="warning"
            title={t("settings.activity.failed", { count: failed })}
            action={
              <Button size="sm" onClick={() => setStatus("failed")}>
                {t("settings.activity.showFailed")}
              </Button>
            }
          />
        )}
        <div className={s.form}>
          <Field label={t("settings.activity.filter")}>
            <Select value={status} onChange={(e) => setStatus(e.target.value as JobStatus | "")}>
              <option value="">{t("settings.activity.all")}</option>
              {JOB_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {t(`job.status.${st}`)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {jobs.isError ? (
          <Banner
            tone="danger"
            title={t("settings.activity.loadFailed")}
            action={
              <Button size="sm" onClick={() => void jobs.refetch()}>
                {t("common.retry")}
              </Button>
            }
          >
            {describeError(jobs.error)}
          </Banner>
        ) : (
          <Table
            caption={t("settings.activity.recent")}
            hideCaption
            density="compact"
            loading={jobs.isPending}
            rows={jobs.data?.jobs ?? []}
            getRowId={(j) => j.id}
            getRowLabel={(j) => typeLabel(j.type)}
            empty={status ? t("settings.activity.empty.filtered") : t("settings.activity.empty")}
            columns={[
              {
                key: "type",
                header: t("settings.activity.col.task"),
                cell: (j) =>
                  j.subject_type === "article" && j.subject_id ? (
                    <Link to={`/drafts/${j.subject_id}`}>{typeLabel(j.type)}</Link>
                  ) : (
                    typeLabel(j.type)
                  ),
              },
              {
                key: "status",
                header: t("settings.activity.col.status"),
                cell: (j) => (
                  <StatusDot
                    tone={TONE[j.status]}
                    pulse={j.status === "running"}
                    hollow={j.status === "queued"}
                    robot={j.status === "running" ? robotFor(j.type, j.current_step) : null}
                  >
                    {t(`job.status.${j.status}`)}
                  </StatusDot>
                ),
              },
              {
                key: "when",
                priority: "low",
                header: t("settings.activity.col.when"),
                cell: (j) => (
                  <span title={formatDateTime(j.created_at)}>{formatRelative(j.created_at)}</span>
                ),
              },
              {
                key: "duration",
                priority: "low",
                header: t("settings.activity.col.duration"),
                numeric: true,
                cell: (j) =>
                  j.started_at && j.finished_at
                    ? formatDuration((Date.parse(j.finished_at) - Date.parse(j.started_at)) / 1000)
                    : "",
              },
              {
                key: "error",
                priority: "low",
                header: t("settings.activity.col.error"),
                width: "wide",
                cell: (j) => {
                  const msg = jobErrorMessage(j.error);
                  return msg ? (
                    <span title={msg}>{msg.length > 140 ? `${msg.slice(0, 140)}…` : msg}</span>
                  ) : (
                    ""
                  );
                },
              },
            ]}
            rowActions={(j) => <RowActions job={j} />}
          />
        )}
      </Group>
    </SectionPage>
  );
}
