import { useQueryClient } from "@tanstack/react-query";
import { Check, ListTree, Trash2 } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { ApiError } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { useTrackedJob } from "../../api/jobs.js";
import { qk } from "../../api/keys.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { formatDate, formatNumber, formatRelative, type MessageKey, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog } from "../../ui/Dialog.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { JobProgress, type PlannedStep } from "../../ui/JobProgress.js";
import { Link } from "../../ui/Link.js";
import { Robot } from "../../ui/Robot.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { Table } from "../../ui/Table.js";
import { Tag } from "../../ui/Tag.js";
import {
  type IdeaNote,
  qkp,
  type RuleHealth,
  type ScheduleView,
  useLearningSummary,
  useObservations,
  usePlaybookMutations,
  useProposalList,
  useSchedules,
} from "./api.js";
import { humaniseDimensions } from "./dimensions.js";
import s from "./Learning.module.css";
import { SuggestedSources } from "./SuggestedSources.js";
import shared from "./shared.module.css";
import { WatchList } from "./WatchList.js";

const DAY_MS = 86_400_000;

function Loading() {
  return (
    <div className={shared.loading} role="status" aria-label={t("app.loading")}>
      <Skeleton variant="text" lines={4} />
      <Skeleton variant="text" lines={4} />
    </div>
  );
}

function RunJob({
  trackKey,
  label,
  title,
  steps,
  start,
  isAdmin,
}: {
  trackKey: string;
  label: string;
  title: string;
  steps: PlannedStep[];
  start: () => Promise<string>;
  isAdmin: boolean;
}) {
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const [jobId, setJobId] = useTrackedJob(trackKey);
  const [starting, setStarting] = useState(false);
  const [settled, setSettled] = useState(false);
  const [idle, setIdle] = useState(false);
  const [notConfigured, setNotConfigured] = useState<string | null>(null);

  async function go() {
    setStarting(true);
    setNotConfigured(null);
    try {
      setSettled(false);
      setIdle(false);
      setJobId(await start());
    } catch (err) {
      // 409 research_not_configured, review_not_configured and the like: a model must be set up.
      if (err instanceof ApiError && err.status === 409 && err.code.endsWith("_not_configured")) {
        setNotConfigured(err.serverMessage ?? t("playbook.learning.noModel"));
      } else {
        showError(err, { title: t("playbook.learning.runStartFailed") });
      }
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className={s.run}>
      <Button
        icon={<Robot as="researcher" size="text" />}
        loading={starting}
        disabled={!isAdmin}
        onClick={() => void go()}
      >
        {label}
      </Button>
      {!isAdmin && <p className={shared.muted}>{t("playbook.learning.runAdminOnly")}</p>}
      {notConfigured && (
        <Banner
          tone="warning"
          title={t("playbook.learning.notConfiguredTitle")}
          onDismiss={() => setNotConfigured(null)}
        >
          <p>{notConfigured}</p>
          <p>
            <Link to="/settings/models">{t("playbook.learning.goToModels")}</Link>
          </p>
        </Banner>
      )}
      {jobId && (
        <div>
          <JobProgress
            jobId={jobId}
            title={title}
            steps={steps}
            onSettled={(job) => {
              setSettled(true);
              // A run that succeeds without starting a single step did no work, which is what
              // happens when no model is set up.
              setIdle(job.status === "succeeded" && job.steps.length === 0);
              void qc.invalidateQueries({ queryKey: qkp.learning() });
              void qc.invalidateQueries({ queryKey: qk.playbook.all() });
            }}
          />
          {settled && idle && (
            <Banner tone="warning" title={t("playbook.learning.idleTitle")}>
              {t("playbook.learning.noModel")}
            </Banner>
          )}
          {settled && (
            <Button variant="quiet" size="sm" onClick={() => setJobId(null)}>
              {t("playbook.result.dismiss")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** "Next scheduled run in 3 days", or a note that the schedule is off. Null when unknown. */
function nextRunLine(schedule: ScheduleView | undefined): string | null {
  if (!schedule) return null;
  return schedule.enabled
    ? t("playbook.learning.nextRun", { when: formatRelative(schedule.next_run_at) })
    : t("playbook.learning.scheduleOff");
}

function lastRunLine(run: { finished_at: string | null; status: string | null } | undefined) {
  if (!run || (!run.finished_at && !run.status)) return t("playbook.learning.neverRun");
  const when = run.finished_at ? formatRelative(run.finished_at) : "";
  if (run.status === "failed") return t("playbook.learning.lastRunFailed", { when });
  return when ? t("playbook.learning.lastRun", { when }) : t("playbook.learning.neverRun");
}

function Loop({
  name,
  enough,
  children,
}: {
  name: string;
  enough: boolean | null;
  children: ReactNode;
}) {
  return (
    <li className={s.loop}>
      <div className={s.loopName}>
        <h4 className={s.loopTitle}>{name}</h4>
        {enough !== null && (
          <StatusDot tone={enough ? "success" : "neutral"} hollow={!enough}>
            {enough ? t("playbook.learning.enough") : t("playbook.learning.notEnough")}
          </StatusDot>
        )}
      </div>
      <div className={s.loopBody}>{children}</div>
    </li>
  );
}

function ObservationsDialog({
  category,
  windowDays,
  onClose,
}: {
  category: string | null;
  windowDays: number;
  onClose: () => void;
}) {
  const obs = useObservations(true);
  const lang = useSiteLanguage();
  const rows = useMemo(() => {
    const since = Date.now() - windowDays * DAY_MS;
    return (obs.data?.observations ?? [])
      .filter((o) => new Date(o.created_at).getTime() >= since)
      .flatMap((o) =>
        o.observations
          .filter((x) => category === null || x.category === category)
          .map((x, i) => ({ row: o, ob: x, key: `${o.id}-${i}` })),
      );
  }, [obs.data, category, windowDays]);

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      size="lg"
      title={
        category
          ? t("playbook.learning.observationsFor", {
              category: t(`playbook.learning.obsCategory.${category}` as MessageKey),
            })
          : t("playbook.learning.observationsTitle")
      }
      description={t("playbook.learning.observations", { days: windowDays })}
      footer={<Button onClick={onClose}>{t("common.close")}</Button>}
    >
      {obs.isPending ? (
        <Loading />
      ) : obs.isError ? (
        <Banner tone="danger">{t("playbook.learning.loadFailed")}</Banner>
      ) : rows.length === 0 ? (
        <p className={shared.muted}>{t("playbook.learning.observationsEmpty")}</p>
      ) : (
        <ul className={s.obsList}>
          {rows.map(({ row, ob, key }) => {
            const ev = ob.evidence[0];
            return (
              <li key={key} className={s.obs}>
                <div className={shared.row}>
                  <Tag>{t(`playbook.learning.obsCategory.${ob.category}` as MessageKey)}</Tag>
                  <Tag tone={ob.strength === "clear" ? "info" : "neutral"}>
                    {t(`playbook.learning.strength.${ob.strength}` as MessageKey)}
                  </Tag>
                  <span className={shared.muted}>
                    {t("playbook.learning.observedOn", { date: formatDate(row.created_at) })}
                  </span>
                  <Link to={`/drafts/${encodeURIComponent(row.article_id)}`}>
                    {t("playbook.learning.openArticle")}
                  </Link>
                </div>
                <p className={s.loopText}>{ob.what_changed}</p>
                {ob.direction && (
                  <p className={shared.muted}>
                    {t("playbook.learning.direction")}: {ob.direction}
                  </p>
                )}
                {ev && (
                  <div className={s.pair}>
                    <div className={s.snippet}>
                      <span className={shared.label}>{t("playbook.evidence.before")}</span>
                      <ContentScope lang={lang} as="p" className={s.snippetText}>
                        {ev.before_snippet}
                      </ContentScope>
                    </div>
                    <div className={s.snippet}>
                      <span className={shared.label}>{t("playbook.evidence.after")}</span>
                      <ContentScope lang={lang} as="p" className={s.snippetText}>
                        {ev.after_snippet}
                      </ContentScope>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

export function Learning({
  isAdmin,
  onOpenProposals,
}: {
  isAdmin: boolean;
  onOpenProposals: () => void;
}) {
  const summary = useLearningSummary();
  const schedules = useSchedules();
  const research = useProposalList("applied");
  const researchPending = useProposalList("pending");
  const researchDeclined = useProposalList("declined");
  const showError = useApiErrorToast();
  const { deleteNote, approveNote, runResearch, runSourceSearch, runLearning } =
    usePlaybookMutations();
  const [openCat, setOpenCat] = useState<{ category: string | null } | null>(null);
  const [removing, setRemoving] = useState<IdeaNote | null>(null);

  if (summary.isPending) return <Loading />;
  if (summary.isError) {
    return (
      <Banner
        tone="danger"
        action={
          <Button size="sm" onClick={() => void summary.refetch()}>
            {t("playbook.retry")}
          </Button>
        }
      >
        {t("playbook.learning.loadFailed")}
      </Banner>
    );
  }

  const d = summary.data.summary;
  const loop = (name: string) => d.loops.find((l) => l.loop === name);
  const lastRun = (type: string) => d.last_runs.find((r) => r.job_type === type);
  const schedule = (key: string) => schedules.data?.schedules.find((x) => x.key === key);
  const researchSchedule = schedule("playbook.research");
  const proposalsAll = [
    ...(researchPending.data?.proposals ?? []),
    ...(research.data?.proposals ?? []),
    ...(researchDeclined.data?.proposals ?? []),
  ].filter((p) => p.source === "research");
  const lastResearch = proposalsAll.map((p) => p.created_at).sort((a, b) => b.localeCompare(a))[0];
  const maxCat = Math.max(1, ...d.observations.by_category.map((c) => c.count));

  // The steps that read sources (page:1, feed:1, item:1) depend on the watch list, so they are
  // shown as the server reports them.
  const researchSteps: PlannedStep[] = [{ name: "save", label: t("playbook.learning.step.save") }];
  const sourceSteps: PlannedStep[] = [
    { name: "search", label: t("playbook.sources.step.search") },
    { name: "check", label: t("playbook.sources.step.check") },
    { name: "save", label: t("playbook.sources.step.save") },
  ];
  const learnSteps: PlannedStep[] = [
    { name: "group", label: t("playbook.learning.step.group") },
    { name: "create_proposal", label: t("playbook.learning.step.proposal") },
  ];

  const sourceLoop = (key: "editorial" | "performance") =>
    d.proposals.find((p) => p.source === key);
  const editorialRun = lastRun("learning.propose");
  const perfRun = lastRun("learning.performance");

  return (
    <div className={shared.stack}>
      <Banner tone="info">{t("playbook.learning.assurance")}</Banner>

      <section className={shared.stack} aria-labelledby="learning-loops">
        <h2 id="learning-loops" className={shared.heading}>
          {t("playbook.learning.loops")}
        </h2>
        <ul className={s.loops} aria-label={t("playbook.learning.loops")}>
          <Loop name={t("playbook.learning.loop.research")} enough={null}>
            <p className={s.loopText}>{t("playbook.learning.researchLine")}</p>
            <p className={shared.muted}>
              {researchSchedule?.last_run_at
                ? t("playbook.learning.lastRun", {
                    when: formatRelative(researchSchedule.last_run_at),
                  })
                : lastResearch
                  ? t("playbook.learning.lastRun", { when: formatRelative(lastResearch) })
                  : t("playbook.learning.neverRun")}
              {nextRunLine(researchSchedule) && `. ${nextRunLine(researchSchedule)}`}
            </p>
          </Loop>
          <Loop
            name={t("playbook.learning.loop.style")}
            enough={loop("style")?.enough_data ?? false}
          >
            <p className={s.loopText}>{humaniseDimensions(loop("style")?.message)}</p>
            <p className={shared.muted}>
              {lastRunLine(editorialRun)}
              {nextRunLine(schedule("learning.propose")) &&
                `. ${nextRunLine(schedule("learning.propose"))}`}
            </p>
          </Loop>
          <Loop
            name={t("playbook.learning.loop.performance")}
            enough={loop("performance")?.enough_data ?? false}
          >
            <p className={s.loopText}>{humaniseDimensions(loop("performance")?.message)}</p>
            <p className={shared.muted}>
              {lastRunLine(perfRun)}
              {nextRunLine(schedule("learning.performance")) &&
                `. ${nextRunLine(schedule("learning.performance"))}`}
            </p>
          </Loop>
          <Loop
            name={t("playbook.learning.loop.ideas")}
            enough={loop("ideas")?.enough_data ?? false}
          >
            <p className={s.loopText}>{humaniseDimensions(loop("ideas")?.message)}</p>
          </Loop>
          <Loop
            name={t("playbook.learning.loop.rule_health")}
            enough={loop("rule_health")?.enough_data ?? false}
          >
            <p className={s.loopText}>{humaniseDimensions(loop("rule_health")?.message)}</p>
            <p className={shared.muted}>
              {d.rule_health_computed_at
                ? t("playbook.rules.healthComputed", {
                    when: formatRelative(d.rule_health_computed_at),
                  })
                : t("playbook.learning.healthNever")}
              {nextRunLine(schedule("learning.health")) &&
                ` ${nextRunLine(schedule("learning.health"))}`}
            </p>
          </Loop>
        </ul>

        <div className={shared.stack}>
          <h3 className={shared.label}>{t("playbook.learning.healthTable")}</h3>
          <p className={shared.muted}>{t("playbook.learning.healthTableHelp")}</p>
          <Table<RuleHealth>
            caption={t("playbook.learning.healthTable")}
            hideCaption
            getRowId={(r) => r.key}
            rows={d.rule_health.filter((r) => r.assessed > 0)}
            empty={t("playbook.learning.healthEmpty")}
            density="compact"
            columns={[
              { key: "rule", header: t("playbook.learning.health.rule"), cell: (r) => r.title },
              {
                key: "tier",
                header: t("playbook.learning.health.tier"),
                cell: (r) => t(`playbook.tier.${r.tier}` as MessageKey),
              },
              {
                key: "assessed",
                header: t("playbook.learning.health.assessed"),
                cell: (r) => formatNumber(r.assessed),
                numeric: true,
                align: "end",
              },
              {
                key: "met",
                header: t("playbook.learning.health.met"),
                cell: (r) => formatNumber(r.met),
                numeric: true,
                align: "end",
              },
              {
                key: "missed",
                header: t("playbook.learning.health.missed"),
                cell: (r) =>
                  r.missed_rate === null
                    ? formatNumber(r.missed)
                    : `${formatNumber(r.missed)} (${formatNumber(Math.round(r.missed_rate * 100))}%)`,
                numeric: true,
                align: "end",
              },
              {
                key: "status",
                header: t("playbook.learning.health.status"),
                cell: (r) => t(`playbook.rules.healthStatus.${r.status}` as MessageKey),
              },
            ]}
          />
        </div>

        <div className={s.runs}>
          <div className={s.runGrid}>
            <RunJob
              trackKey="playbook:research"
              label={t("playbook.learning.runResearch")}
              title={t("playbook.learning.researchJob")}
              steps={researchSteps}
              start={runResearch}
              isAdmin={isAdmin}
            />
            <RunJob
              trackKey="playbook:learning"
              label={t("playbook.learning.runLearning")}
              title={t("playbook.learning.learningJob")}
              steps={learnSteps}
              start={runLearning}
              isAdmin={isAdmin}
            />
          </div>
          <p className={shared.muted}>{t("playbook.learning.runHelp")}</p>
        </div>
      </section>

      <section className={shared.stack} aria-labelledby="learning-research">
        <h2 id="learning-research" className={shared.heading}>
          {t("playbook.research.heading")}
        </h2>
        <p className={shared.muted}>{t("playbook.research.help")}</p>
        <SuggestedSources
          isAdmin={isAdmin}
          run={
            <RunJob
              trackKey="playbook:sources"
              label={t("playbook.sources.run")}
              title={t("playbook.sources.job")}
              steps={sourceSteps}
              start={runSourceSearch}
              isAdmin={isAdmin}
            />
          }
        />
        <WatchList isAdmin={isAdmin} />
      </section>

      <section className={shared.stack} aria-labelledby="learning-obs">
        <h2 id="learning-obs" className={shared.heading}>
          {t("playbook.learning.observations", { days: d.window_days })}
        </h2>
        <p className={s.loopText}>
          {t("playbook.learning.observationsSummary", {
            articles: d.observations.articles,
            observed: d.observations.observed,
            asWritten: d.observations.accepted_as_written,
            untouched: d.observations.archived_untouched,
          })}
        </p>
        {d.observations.by_category.length === 0 ? (
          <p className={shared.muted}>{t("playbook.learning.noObservations")}</p>
        ) : (
          <div className={shared.tight}>
            <h3 className={shared.label}>{t("playbook.learning.byCategory")}</h3>
            <ul className={s.cats} aria-label={t("playbook.learning.byCategory")}>
              {d.observations.by_category.map((c) => {
                const name = t(`playbook.learning.obsCategory.${c.category}` as MessageKey);
                return (
                  <li key={c.category} className={s.cat}>
                    <span className={s.catName}>
                      <strong>{name}</strong>
                      <span className={shared.muted}>
                        {t("playbook.learning.categoryCount", {
                          count: formatNumber(c.count),
                          articles: formatNumber(c.articles),
                        })}
                      </span>
                    </span>
                    <meter
                      className={s.meter}
                      min={0}
                      max={maxCat}
                      value={c.count}
                      aria-label={`${name}: ${c.count}`}
                    />
                    <Button
                      size="sm"
                      variant="quiet"
                      icon={<ListTree aria-hidden="true" />}
                      aria-label={`${t("playbook.learning.openObservations")}: ${name}`}
                      onClick={() => setOpenCat({ category: c.category })}
                    >
                      {t("playbook.learning.openObservations")}
                    </Button>
                  </li>
                );
              })}
            </ul>
            <div>
              <Button variant="quiet" onClick={() => setOpenCat({ category: null })}>
                {t("playbook.learning.observationsBack")}
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className={shared.stack} aria-labelledby="learning-notes">
        <div className={shared.tight}>
          <h2 id="learning-notes" className={shared.heading}>
            {t("playbook.learning.guidance")}
          </h2>
          <p className={shared.muted}>{t("playbook.learning.guidanceHelp")}</p>
          <p className={shared.muted}>
            {isAdmin
              ? t("playbook.learning.guidanceApproval")
              : t("playbook.learning.guidanceApprovalReader")}
          </p>
        </div>
        {d.idea_guidance.length === 0 ? (
          <EmptyState title={t("playbook.learning.guidanceEmpty")} as="p" />
        ) : (
          <ul className={s.cats} aria-label={t("playbook.learning.guidance")}>
            {d.idea_guidance.map((n) => (
              <li key={n.id} className={s.note}>
                <div className={s.noteText}>
                  <p className={s.noteText}>{n.text}</p>
                  <p className={shared.muted}>
                    {n.status === "approved" ? (
                      <StatusDot tone="success">{t("playbook.learning.noteApproved")}</StatusDot>
                    ) : (
                      <StatusDot tone="warning" hollow>
                        {t("playbook.learning.notePending")}
                      </StatusDot>
                    )}{" "}
                    {t("playbook.learning.guidanceCounts", {
                      rejections: n.counts.rejections,
                      decisions: n.counts.decisions,
                    })}
                    {". "}
                    {t("playbook.learning.guidanceAdded", { date: formatDate(n.created_at) })}
                  </p>
                </div>
                {isAdmin && (
                  <div className={s.noteActions}>
                    {n.status === "pending" && (
                      <Button
                        size="sm"
                        icon={<Check aria-hidden="true" />}
                        loading={approveNote.isPending && approveNote.variables === n.id}
                        aria-label={t("playbook.learning.noteApproveLabel", { text: n.text })}
                        onClick={() =>
                          approveNote.mutate(n.id, {
                            onError: (err) =>
                              showError(err, { title: t("playbook.learning.noteApproveFailed") }),
                          })
                        }
                      >
                        {t("playbook.learning.noteApprove")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="quiet"
                      icon={<Trash2 aria-hidden="true" />}
                      aria-label={t("playbook.learning.guidanceRemoveLabel", { text: n.text })}
                      onClick={() => setRemoving(n)}
                    >
                      {t("playbook.learning.guidanceRemove")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={shared.stack} aria-labelledby="learning-props">
        <div className={shared.tight}>
          <h2 id="learning-props" className={shared.heading}>
            {t("playbook.learning.proposals")}
          </h2>
          <p className={shared.muted}>
            {t("playbook.learning.proposalsHelp", { days: d.window_days })}
          </p>
        </div>
        <ul className={s.cats} aria-label={t("playbook.learning.proposals")}>
          {(["editorial", "performance"] as const).map((src) => {
            const p = sourceLoop(src);
            return (
              <li key={src} className={s.cat}>
                <strong>
                  {src === "editorial"
                    ? t("playbook.learning.loop.editorial")
                    : t("playbook.learning.loop.performance")}
                </strong>
                <span>
                  {p && p.created > 0
                    ? t("playbook.learning.proposalsRow", {
                        created: p.created,
                        applied: p.applied,
                        declined: p.declined,
                        pending: p.pending,
                      })
                    : t("playbook.learning.proposalsNone")}
                </span>
              </li>
            );
          })}
          <li className={s.cat}>
            <strong>{t("playbook.learning.loop.style")}</strong>
            <span>
              {d.style_proposals.created > 0
                ? t("playbook.learning.styleRow", {
                    created: d.style_proposals.created,
                    approved: d.style_proposals.approved,
                    declined: d.style_proposals.declined,
                    pending: d.style_proposals.pending,
                  })
                : t("playbook.learning.proposalsNone")}{" "}
              <Link to="/style-guide">{t("playbook.learning.styleLink")}</Link>
            </span>
          </li>
        </ul>
        <p className={shared.muted}>{t("playbook.learning.sourceNotice")}</p>
        <div>
          <Button variant="quiet" onClick={onOpenProposals}>
            {t("playbook.learning.seeProposals")}
          </Button>
        </div>
      </section>

      {openCat && (
        <ObservationsDialog
          category={openCat.category}
          windowDays={d.window_days}
          onClose={() => setOpenCat(null)}
        />
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => {
          if (!o) setRemoving(null);
        }}
        title={t("playbook.learning.guidanceRemoveTitle")}
        description={t("playbook.learning.guidanceRemoveBody")}
        confirmLabel={t("playbook.learning.guidanceRemove")}
        danger
        onConfirm={async () => {
          if (!removing) return;
          try {
            await deleteNote.mutateAsync(removing.id);
          } catch (err) {
            showError(err, { title: t("playbook.learning.guidanceRemoveFailed") });
            throw err;
          }
        }}
      >
        {removing && <p className={shared.muted}>{removing.text}</p>}
      </ConfirmDialog>
    </div>
  );
}
