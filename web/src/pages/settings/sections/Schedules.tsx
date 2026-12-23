import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../api/client.js";
import { jobViewSchema } from "../../../api/jobs.js";
import { qk } from "../../../api/keys.js";
import { formatDateTime, formatRelative, type MessageKey, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Field } from "../../../ui/Field.js";
import { robotFor } from "../../../ui/robotSteps.js";
import { Select } from "../../../ui/Select.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Switch } from "../../../ui/Switch.js";
import { describeError, Group, SectionLoading, SectionPage, useAction } from "../common.js";
import s from "../common.module.css";
import { JobRunner } from "../JobRunner.js";
import {
  jobStartedSchema,
  type Schedule,
  scheduleResponseSchema,
  schedulesSchema,
} from "../schemas.js";
import c from "./schedules.module.css";

const KNOWN: Record<string, { name: MessageKey; what: MessageKey }> = {
  "ideas.topup": { name: "settings.sched.ideas.topup", what: "settings.sched.ideas.topup.what" },
  "learning.collect": {
    name: "settings.sched.learning.collect",
    what: "settings.sched.learning.collect.what",
  },
  "learning.health": {
    name: "settings.sched.learning.health",
    what: "settings.sched.learning.health.what",
  },
  "learning.performance": {
    name: "settings.sched.learning.performance",
    what: "settings.sched.learning.performance.what",
  },
  "learning.propose": {
    name: "settings.sched.learning.propose",
    what: "settings.sched.learning.propose.what",
  },
  "notifications.sweep": {
    name: "settings.sched.notifications.sweep",
    what: "settings.sched.notifications.sweep.what",
  },
  "notifications.watch": {
    name: "settings.sched.notifications.watch",
    what: "settings.sched.notifications.watch.what",
  },
  "performance.propose_refreshes": {
    name: "settings.sched.performance.propose_refreshes",
    what: "settings.sched.performance.propose_refreshes.what",
  },
  "performance.sync": {
    name: "settings.sched.performance.sync",
    what: "settings.sched.performance.sync.what",
  },
  "playbook.research": {
    name: "settings.sched.playbook.research",
    what: "settings.sched.playbook.research.what",
  },
  "playbook.sources": {
    name: "settings.sched.playbook.sources",
    what: "settings.sched.playbook.sources.what",
  },
  "signals.rebuild": {
    name: "settings.sched.signals.rebuild",
    what: "settings.sched.signals.rebuild.what",
  },
  "wordpress.sync": {
    name: "settings.sched.wordpress.sync",
    what: "settings.sched.wordpress.sync.what",
  },
};

const PRESETS: Array<[number, MessageKey]> = [
  [3600, "settings.sched.every.hour"],
  [21_600, "settings.sched.every.6h"],
  [43_200, "settings.sched.every.12h"],
  [86_400, "settings.sched.every.day"],
  [259_200, "settings.sched.every.3d"],
  [604_800, "settings.sched.every.week"],
  [1_209_600, "settings.sched.every.2w"],
  [2_592_000, "settings.sched.every.30d"],
];

function humanise(key: string): string {
  const w = key.replace(/[._-]+/g, " ").trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

function customLabel(seconds: number): string {
  return seconds % 86_400 === 0
    ? t("settings.sched.every.customDays", { count: seconds / 86_400 })
    : t("settings.sched.every.customHours", { count: Math.round(seconds / 3600) });
}

export default function Schedules() {
  const list = useQuery({
    queryKey: qk.settings.item("schedules"),
    queryFn: ({ signal }) => api.get("/api/schedules", schedulesSchema, { signal }),
    refetchInterval: 15_000,
  });
  return (
    <SectionPage title={t("settings.nav.schedules")} lede={t("settings.sched.lede")}>
      {list.isPending ? (
        <SectionLoading>
          <Skeleton lines={6} />
        </SectionLoading>
      ) : list.isError ? (
        <Banner
          tone="danger"
          title={t("settings.sched.loadFailed")}
          action={
            <Button size="sm" onClick={() => void list.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(list.error)}
        </Banner>
      ) : (
        <Group id="jobs" title={t("settings.sched.title")}>
          <ul className={c.list} aria-label={t("settings.sched.title")}>
            {list.data.schedules.map((sc) => (
              <li key={sc.key} className={c.item}>
                <ScheduleRow schedule={sc} />
              </li>
            ))}
          </ul>
        </Group>
      )}
    </SectionPage>
  );
}

function ScheduleRow({ schedule }: { schedule: Schedule }) {
  const qc = useQueryClient();
  const { run, pending } = useAction();
  const known = KNOWN[schedule.key];
  const name = known ? t(known.name) : humanise(schedule.key);
  const [error, setError] = useState<string | null>(null);
  const lastJob = useQuery({
    queryKey: qk.jobs.detail(schedule.last_job_id ?? "none"),
    enabled: schedule.last_job_id !== null,
    queryFn: ({ signal }) =>
      api.get(`/api/jobs/${schedule.last_job_id}`, jobViewSchema, { signal }),
    retry: false,
  });

  async function patch(body: { enabled?: boolean; interval_seconds?: number }) {
    setError(null);
    const res = await run(
      () => api.patch(`/api/schedules/${schedule.key}`, body, scheduleResponseSchema),
      {
        toast: false,
      },
    );
    if (res.ok) void qc.invalidateQueries({ queryKey: qk.settings.item("schedules") });
    else setError(describeError(res.error));
  }

  const isPreset = PRESETS.some(([sec]) => sec === schedule.interval_seconds);
  const job = lastJob.data;
  const result = !schedule.last_run_at ? (
    <StatusDot tone="neutral" hollow>
      {t("settings.sched.neverRan")}
    </StatusDot>
  ) : job ? (
    <StatusDot
      tone={
        job.status === "succeeded"
          ? "success"
          : job.status === "failed"
            ? "danger"
            : job.status === "running"
              ? "accent"
              : "neutral"
      }
      pulse={job.status === "running"}
      robot={job.status === "running" ? robotFor(job.type, job.current_step) : null}
    >
      {t(`job.status.${job.status}`)}
    </StatusDot>
  ) : null;

  return (
    <>
      <div className={c.head}>
        <h4 className={c.name}>{name}</h4>
        <p className={s.muted}>{known ? t(known.what) : t("settings.sched.unknown")}</p>
      </div>
      <div className={c.body}>
        <Switch
          checked={schedule.enabled}
          disabled={pending}
          onChange={(e) => void patch({ enabled: e.target.checked })}
        >
          {t("settings.sched.enabled", { name })}
        </Switch>
        <Field label={t("settings.sched.interval")}>
          <Select
            value={String(schedule.interval_seconds)}
            disabled={pending}
            onChange={(e) => void patch({ interval_seconds: Number(e.target.value) })}
          >
            {PRESETS.map(([sec, label]) => (
              <option key={sec} value={sec}>
                {t(label)}
              </option>
            ))}
            {!isPreset && (
              <option value={schedule.interval_seconds}>
                {customLabel(schedule.interval_seconds)}
              </option>
            )}
          </Select>
        </Field>
        <dl className={c.times}>
          <div>
            <dt>{t("settings.sched.last")}</dt>
            <dd>
              {schedule.last_run_at ? (
                <span title={formatDateTime(schedule.last_run_at)}>
                  {formatRelative(schedule.last_run_at)}{" "}
                </span>
              ) : null}
              {result}
            </dd>
          </div>
          <div>
            <dt>{t("settings.sched.next")}</dt>
            <dd>
              {schedule.enabled ? (
                <span title={formatDateTime(schedule.next_run_at)}>
                  {formatRelative(schedule.next_run_at)}
                </span>
              ) : (
                t("settings.sched.paused")
              )}
            </dd>
          </div>
        </dl>
        {error && (
          <Banner tone="danger" urgent>
            {error}
          </Banner>
        )}
        <JobRunner
          trackKey={`settings:schedule:${schedule.key}`}
          title={name}
          invalidate={[qk.settings.item("schedules"), qk.jobs.all()]}
          actions={[
            {
              id: "run",
              label: t("settings.sched.run"),
              variant: "quiet",
              start: async () =>
                (await api.post(`/api/schedules/${schedule.key}/run`, {}, jobStartedSchema)).job_id,
            },
          ]}
        />
      </div>
    </>
  );
}
