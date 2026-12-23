import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../api/client.js";
import { type JobView, jobViewSchema } from "../../../api/jobs.js";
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
import { splitSchedules, summariseAdvanced } from "./scheduleGroups.js";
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
          <ScheduleLists schedules={list.data.schedules} />
        </Group>
      )}
    </SectionPage>
  );
}

function ScheduleLists({ schedules }: { schedules: Schedule[] }) {
  // One query per last job, read here for the Advanced summary and handed to each row.
  const jobs = useQueries({
    queries: schedules.flatMap(({ last_job_id: id }) =>
      id === null
        ? []
        : [
            {
              queryKey: qk.jobs.detail(id),
              queryFn: ({ signal }: { signal: AbortSignal }) =>
                api.get(`/api/jobs/${id}`, jobViewSchema, { signal }),
              retry: false,
              // A job still under way can yet fail, which the summary must show.
              refetchInterval: (query: { state: { data?: JobView | undefined } }) => {
                const status = query.state.data?.status;
                return status === "queued" || status === "running" ? 15_000 : false;
              },
            },
          ],
    ),
  });
  const jobById = new Map(jobs.flatMap((q) => (q.data ? [[q.data.id, q.data] as const] : [])));
  const jobOf = (sc: Schedule) => (sc.last_job_id ? jobById.get(sc.last_job_id) : undefined);

  const { primary, advanced } = splitSchedules(schedules);
  const summary = summariseAdvanced(advanced, (sc) => jobOf(sc)?.status);

  // Closed to start with. A failure opens it, unless the user has already opened or closed it.
  // Nothing closes it again but the user.
  const [open, setOpen] = useState(false);
  const chosen = useRef(false);
  const anyFailed = summary.failed > 0;
  useEffect(() => {
    if (anyFailed && !chosen.current) setOpen(true);
  }, [anyFailed]);

  const rows = (items: Schedule[], label: string) => (
    <ul className={c.list} aria-label={label}>
      {items.map((sc) => (
        <li key={sc.key} className={c.item}>
          <ScheduleRow schedule={sc} job={jobOf(sc)} />
        </li>
      ))}
    </ul>
  );

  return (
    <>
      {rows(primary, t("settings.sched.title"))}
      {advanced.length > 0 && (
        <details className={c.details} open={open}>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is a control, and Enter and Space also arrive as a click. */}
          <summary
            className={c.summary}
            onClick={(e) => {
              e.preventDefault();
              chosen.current = true;
              setOpen(!open);
            }}
          >
            <span className={c.summaryLine}>
              {t("settings.sched.advanced", { count: summary.total })}
              {summary.paused > 0 && (
                <StatusDot tone="neutral" hollow>
                  {t("settings.sched.advanced.paused", { count: summary.paused })}
                </StatusDot>
              )}
              {summary.failed > 0 && (
                <StatusDot tone="danger">
                  {t("settings.sched.advanced.failed", { count: summary.failed })}
                </StatusDot>
              )}
            </span>
          </summary>
          <p className={s.muted}>{t("settings.sched.advanced.what")}</p>
          {rows(advanced, t("settings.sched.advanced.list"))}
        </details>
      )}
    </>
  );
}

function ScheduleRow({ schedule, job }: { schedule: Schedule; job: JobView | undefined }) {
  const qc = useQueryClient();
  const { run, pending } = useAction();
  const known = KNOWN[schedule.key];
  const name = known ? t(known.name) : humanise(schedule.key);
  const [error, setError] = useState<string | null>(null);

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
