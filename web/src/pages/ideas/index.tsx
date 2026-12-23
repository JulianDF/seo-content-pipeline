import type { IdeaView, RejectReason } from "@scp/shared/ideas";
import { Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { isTerminal, useJob, useTrackedJob } from "../../api/jobs.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { type MessageKey, t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Checkbox } from "../../ui/Checkbox.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Field } from "../../ui/Field.js";
import { JobProgress } from "../../ui/JobProgress.js";
import { Link } from "../../ui/Link.js";
import { Pagination } from "../../ui/Pagination.js";
import { Robot } from "../../ui/Robot.js";
import { Select } from "../../ui/Select.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tab, TabList, TabPanel, Tabs } from "../../ui/Tabs.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { CreateDialog, type CreateOutcome } from "./CreateDialog.js";
import {
  type IdeaStatusView,
  PAGE_SIZE_FALLBACK,
  useClusters,
  useIdeaList,
  useIdeaMutations,
  useIdeasSummary,
} from "./data.js";
import { EditDialog, type EditValues } from "./EditDialog.js";
import { IdeaRow } from "./IdeaRow.js";
import s from "./index.module.css";
import { RejectDialog } from "./RejectDialog.js";
import { type Typed, WriteDialog } from "./WriteDialog.js";
import { refreshPost } from "./why.js";

const VIEWS: IdeaStatusView[] = ["open", "accepted", "rejected"];

const GENERATE_STEPS = [
  { name: "candidates:0", label: t("ideas.generate.step.candidates") },
  { name: "compare", label: t("ideas.generate.step.compare") },
  { name: "store", label: t("ideas.generate.step.store") },
];
const WRITE_STEPS = ["Write", "SEO", "Images", "Edit"].map((name) => ({
  name,
  label: t(`ideas.write.step.${name}` as MessageKey),
}));

type Started = { title: string; articleId: string; jobId: string };

export default function IdeasPage() {
  const toast = useToast();
  const lang = useSiteLanguage();
  const [params, setParams] = useSearchParams();

  const rawView = params.get("view");
  const view: IdeaStatusView = VIEWS.includes(rawView as IdeaStatusView)
    ? (rawView as IdeaStatusView)
    : "open";
  const kindParam = params.get("kind");
  const kind = kindParam === "new" || kindParam === "refresh" ? kindParam : undefined;
  const cluster = params.get("cluster") ?? "";
  const q = params.get("q") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);

  function setParam(changes: Record<string, string | null>, keepPage = false) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === "") next.delete(k);
          else next.set(k, v);
        }
        if (!keepPage) next.delete("page");
        return next;
      },
      { replace: true },
    );
  }

  // Search box: type freely, write to the URL after a short pause.
  const [search, setSearch] = useState(q);
  useEffect(() => setSearch(q), [q]);
  useEffect(() => {
    if (search === q) return;
    const timer = setTimeout(
      () =>
        setParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            if (search.trim() === "") next.delete("q");
            else next.set("q", search.trim());
            next.delete("page");
            return next;
          },
          { replace: true },
        ),
      300,
    );
    return () => clearTimeout(timer);
  }, [search, q, setParams]);

  const summary = useIdeasSummary();
  const list = useIdeaList({ status: view, kind, cluster, q, page });
  const clusterList = useClusters();
  const m = useIdeaMutations();

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejecting, setRejecting] = useState<IdeaView[] | null>(null);
  const [rejectBusy, setRejectBusy] = useState(false);
  const [editing, setEditing] = useState<IdeaView | null>(null);
  const [typed, setTyped] = useState<Typed | null>(null);
  const [starting, setStarting] = useState<IdeaView | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [outcome, setOutcome] = useState<CreateOutcome | null>(null);
  const [started, setStarted] = useState<Started | null>(null);
  const [genJobId, setGenJobId] = useTrackedJob("ideas:generate");
  const genJob = useJob(genJobId);

  // A selection only makes sense for the list it was made on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the list changes
  useEffect(() => setSelected(new Set()), [view, kind, q, page, cluster]);

  const ideas = list.data?.ideas ?? [];
  // The filter is applied by the server (cluster_id); the options are the active clusters.
  const clusters = useMemo(
    () => [...(clusterList.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [clusterList.data],
  );
  const shown = ideas;
  const filtered = Boolean(kind || q || cluster);

  const counts = summary.data?.counts;
  const totalIdeas = counts
    ? counts.open + counts.accepted + counts.rejected + counts.archived
    : null;
  const gen = summary.data?.generation;
  const genRunning = Boolean(genJobId) && genJob.data !== undefined && !isTerminal(genJob.data);
  const pageSize = list.data?.page_size ?? PAGE_SIZE_FALLBACK;
  const pageCount = Math.max(1, Math.ceil((list.data?.total ?? 0) / pageSize));

  function toggle(set: Set<string>, id: string, on: boolean) {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  }

  function write(idea: IdeaView) {
    m.accept.mutate(idea, {
      onSuccess: (r) => setStarted({ title: idea.title, articleId: r.article_id, jobId: r.job_id }),
      onError: (err) =>
        m.showError(err, { title: t("ideas.write.failed"), retry: () => write(idea) }),
    });
  }

  function suggest() {
    m.generate.mutate(undefined, {
      onSuccess: (r) => setGenJobId(r.job_id),
      onError: (err) => m.showError(err, { title: t("ideas.generate.start"), retry: suggest }),
    });
  }

  function undoReject(targets: IdeaView[]) {
    void Promise.allSettled(targets.map((i) => m.reopen.mutateAsync(i.id))).then((res) => {
      if (res.some((r) => r.status === "rejected")) {
        toast.show({ tone: "danger", title: t("ideas.reopen.undoFailed") });
      } else {
        toast.show({ title: t("ideas.reopen.done") });
      }
    });
  }

  async function confirmReject(reason: RejectReason, note: string) {
    const targets = rejecting ?? [];
    setRejectBusy(true);
    const res = await Promise.allSettled(
      targets.map((i) => m.reject.mutateAsync({ id: i.id, reason, note })),
    );
    setRejectBusy(false);
    const done = targets.filter((_, n) => res[n]?.status === "fulfilled");
    const failed = targets.length - done.length;
    if (failed > 0) {
      const firstError = res.find((r) => r.status === "rejected");
      m.showError(firstError?.status === "rejected" ? firstError.reason : null, {
        title:
          targets.length === 1
            ? t("ideas.reject.failed")
            : t("ideas.reject.failedSome", { failed, total: targets.length }),
      });
    }
    if (done.length > 0) {
      toast.show({
        title:
          done.length === 1
            ? t("ideas.reject.done")
            : t("ideas.reject.doneMany", { count: done.length }),
        action: { label: t("common.undo"), onClick: () => undoReject(done) },
        duration: 10_000,
        id: "ideas-rejected",
      });
      setSelected(new Set());
    }
    if (failed === 0) setRejecting(null);
    else setRejecting(targets.filter((_, n) => res[n]?.status === "rejected"));
  }

  async function saveEdit(idea: IdeaView, changes: Partial<EditValues>, thenWrite: boolean) {
    setEditBusy(true);
    try {
      if (Object.keys(changes).length > 0) {
        await m.patch.mutateAsync({ id: idea.id, body: changes });
        if (!thenWrite) toast.show({ tone: "success", title: t("ideas.edit.saved") });
      }
      setEditing(null);
      setStarting(null);
      if (thenWrite) write(idea);
    } catch (err) {
      m.showError(err, { title: t("ideas.edit.failed") });
    } finally {
      setEditBusy(false);
    }
  }

  function create(v: {
    title: string;
    keyword: string;
    notes: string;
    targetWords: number | null;
    language: string;
  }) {
    m.create.mutate(
      {
        title: v.title,
        ...(v.keyword ? { target_keyword: v.keyword } : {}),
        ...(v.notes ? { writer_notes: v.notes } : {}),
        ...(v.targetWords !== null ? { target_words: v.targetWords } : {}),
        ...(v.language ? { language: v.language } : {}),
      },
      {
        onSuccess: ({ idea }) =>
          setOutcome({
            kind: idea.kind,
            title: idea.title,
            post: refreshPost(idea)?.title ?? null,
            overlap: idea.evidence.ranking_overlap !== undefined,
          }),
        onError: (err) => m.showError(err, { title: t("ideas.create.failed") }),
      },
    );
  }

  const allSelected = shown.length > 0 && shown.every((i) => selected.has(i.id));
  const someSelected = shown.some((i) => selected.has(i.id));
  const canSuggest = gen?.possible === true;

  const empty = (() => {
    if (filtered)
      return (
        <EmptyState
          title={t("ideas.empty.filtered.title")}
          action={
            <Button onClick={() => setParam({ kind: null, cluster: null, q: null })}>
              {t("ideas.filter.clear")}
            </Button>
          }
        >
          {t("ideas.empty.filtered.body")}
        </EmptyState>
      );
    if (view === "open" && totalIdeas === 0)
      return (
        <EmptyState
          title={t("ideas.empty.new.title")}
          action={<Link to="/settings">{t("ideas.empty.new.action")}</Link>}
        >
          {t("ideas.empty.new.body")}
        </EmptyState>
      );
    return (
      <EmptyState title={t(`ideas.empty.${view}.title` as MessageKey)}>
        {t(`ideas.empty.${view}.body` as MessageKey)}
      </EmptyState>
    );
  })();

  return (
    <Page
      title={t("page.ideas.title")}
      description={t("ideas.description")}
      actions={
        <>
          <Button icon={<Plus aria-hidden="true" />} onClick={() => setCreating(true)}>
            {t("ideas.add")}
          </Button>
          {canSuggest && (
            <Button
              variant="primary"
              icon={<Robot as="researcher" size="text" />}
              loading={m.generate.isPending}
              disabled={genRunning}
              onClick={suggest}
            >
              {t("ideas.suggest")}
            </Button>
          )}
        </>
      }
    >
      <div className={s.stack}>
        {gen && !gen.possible && gen.reason && (
          <Banner
            tone="warning"
            title={t("ideas.setup.title")}
            action={<Link to="/settings">{t("ideas.setup.action")}</Link>}
          >
            {t(`ideas.setup.${gen.reason}` as MessageKey)}
          </Banner>
        )}

        {genJobId && (
          <div className={s.job}>
            <JobProgress
              jobId={genJobId}
              title={t("ideas.generate.title")}
              steps={GENERATE_STEPS}
              onSettled={(job) => {
                if (job.status === "succeeded") {
                  m.refresh();
                }
              }}
            />
            {genJob.data && isTerminal(genJob.data) && (
              <Button size="sm" variant="quiet" onClick={() => setGenJobId(null)}>
                {t("ideas.generate.dismiss")}
              </Button>
            )}
          </div>
        )}

        {started && (
          <div className={s.job}>
            <Banner
              tone="success"
              title={t("ideas.write.title")}
              onDismiss={() => setStarted(null)}
              action={<Link to={`/drafts/${started.articleId}`}>{t("ideas.write.openDraft")}</Link>}
            >
              {t("ideas.write.body", { title: started.title })}
            </Banner>
            <JobProgress
              jobId={started.jobId}
              title={t("ideas.write.jobTitle")}
              steps={WRITE_STEPS}
            />
          </div>
        )}

        <Tabs value={view} onValueChange={(v) => setParam({ view: v === "open" ? null : v })}>
          <TabList aria-label={t("ideas.tabs.label")}>
            {VIEWS.map((v) => (
              <Tab key={v} value={v} count={counts ? counts[v] : undefined}>
                {t(`ideas.tab.${v}` as MessageKey)}
              </Tab>
            ))}
          </TabList>

          <TabPanel value={view} className={s.panel}>
            <search className={s.filters} aria-label={t("ideas.filter.label")}>
              <Field label={t("ideas.filter.search")} hideLabel className={s.searchField}>
                <TextInput
                  size="sm"
                  type="search"
                  value={search}
                  prefix={<Search aria-hidden="true" size={14} />}
                  placeholder={t("ideas.filter.searchPlaceholder")}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </Field>
              <Field label={t("ideas.filter.kind")} hideLabel>
                <Select
                  size="sm"
                  value={kind ?? ""}
                  onChange={(e) => setParam({ kind: e.target.value })}
                >
                  <option value="">{t("ideas.filter.kindAll")}</option>
                  <option value="new">{t("ideas.kind.new")}</option>
                  <option value="refresh">{t("ideas.kind.refresh")}</option>
                </Select>
              </Field>
              <Field label={t("ideas.filter.cluster")} hideLabel>
                <Select
                  size="sm"
                  value={cluster}
                  onChange={(e) => setParam({ cluster: e.target.value })}
                >
                  <option value="">{t("ideas.filter.clusterAll")}</option>
                  {clusters.map((c) => (
                    <option key={c.id} value={c.id} lang={lang}>
                      {c.name}
                    </option>
                  ))}
                  {cluster && !clusters.some((c) => c.id === cluster) && (
                    <option value={cluster}>{t("ideas.filter.clusterUnknown")}</option>
                  )}
                </Select>
              </Field>
              {filtered && (
                <Button
                  size="sm"
                  variant="quiet"
                  onClick={() => setParam({ kind: null, cluster: null, q: null })}
                >
                  {t("ideas.filter.clear")}
                </Button>
              )}
            </search>

            {view === "open" && gen?.possible && gen.duplicate_check === "text" && (
              <p className={s.note}>{t("ideas.dup.text")}</p>
            )}

            {list.isPending ? (
              <div className={s.loading} role="status" aria-label={t("ideas.list.loading")}>
                <Skeleton lines={3} />
                <Skeleton lines={3} />
                <Skeleton lines={3} />
              </div>
            ) : list.isError ? (
              <Banner
                tone="danger"
                title={t("ideas.list.loadFailed")}
                action={
                  <Button size="sm" onClick={() => void list.refetch()}>
                    {t("common.retry")}
                  </Button>
                }
              />
            ) : shown.length === 0 ? (
              empty
            ) : (
              <>
                {view === "open" && (
                  <div className={s.listHeader}>
                    <Checkbox
                      checked={allSelected}
                      indeterminate={someSelected && !allSelected}
                      onChange={(e) =>
                        setSelected(e.target.checked ? new Set(shown.map((i) => i.id)) : new Set())
                      }
                    >
                      {t("ideas.list.selectAll")}
                    </Checkbox>
                    {selected.size > 0 ? (
                      <div className={s.bulk}>
                        <span aria-live="polite">
                          {t("ideas.bulk.selected", { count: selected.size })}
                        </span>
                        <Button
                          size="sm"
                          onClick={() => setRejecting(shown.filter((i) => selected.has(i.id)))}
                        >
                          {t("ideas.bulk.reject")}
                        </Button>
                        <Button size="sm" variant="quiet" onClick={() => setSelected(new Set())}>
                          {t("ideas.bulk.clear")}
                        </Button>
                      </div>
                    ) : (
                      <span className={s.count}>
                        {list.data.total === 1
                          ? t("ideas.list.countOne")
                          : t("ideas.list.count", { count: list.data.total })}
                      </span>
                    )}
                  </div>
                )}
                <ul
                  className={s.list}
                  aria-label={t("ideas.list.label")}
                  data-stale={list.isPlaceholderData || undefined}
                >
                  {shown.map((idea) => (
                    <IdeaRow
                      key={idea.id}
                      idea={idea}
                      lang={lang}
                      expanded={expanded.has(idea.id)}
                      onToggle={() => setExpanded((e) => toggle(e, idea.id, !e.has(idea.id)))}
                      selectable={view === "open"}
                      selected={selected.has(idea.id)}
                      onSelect={(on) => setSelected((sel) => toggle(sel, idea.id, on))}
                      writing={m.accept.isPending && m.accept.variables?.id === idea.id}
                      onWrite={() => setStarting(idea)}
                      onEdit={() => {
                        setTyped(null);
                        setEditing(idea);
                      }}
                      onReject={() => setRejecting([idea])}
                      onReopen={() =>
                        m.reopen.mutate(idea.id, {
                          onSuccess: () => toast.show({ title: t("ideas.reopen.done") }),
                          onError: (err) =>
                            m.showError(err, {
                              title: t("ideas.reopen.failed"),
                              retry: () => m.reopen.mutate(idea.id),
                            }),
                        })
                      }
                      reopening={m.reopen.isPending && m.reopen.variables === idea.id}
                    />
                  ))}
                </ul>
                {pageCount > 1 && (
                  <Pagination
                    className={s.pagination}
                    page={page}
                    pageCount={pageCount}
                    total={list.data.total}
                    pageSize={pageSize}
                    onPageChange={(p) => setParam({ page: String(p) }, true)}
                  />
                )}
              </>
            )}
          </TabPanel>
        </Tabs>
      </div>

      <RejectDialog
        open={rejecting !== null}
        onOpenChange={(o) => {
          if (!o) setRejecting(null);
        }}
        count={rejecting?.length ?? 0}
        busy={rejectBusy}
        onConfirm={(reason, note) => void confirmReject(reason, note)}
      />
      <WriteDialog
        idea={starting}
        lang={lang}
        busy={editBusy}
        onClose={() => setStarting(null)}
        onStart={(idea, changes) => void saveEdit(idea, changes, true)}
        onEdit={(idea, values) => {
          setStarting(null);
          setTyped(values);
          setEditing(idea);
        }}
      />
      <EditDialog
        idea={editing}
        typed={typed}
        lang={lang}
        busy={editBusy}
        onClose={() => setEditing(null)}
        onSave={(idea, changes, thenWrite) => void saveEdit(idea, changes, thenWrite)}
      />
      <CreateDialog
        open={creating}
        lang={lang}
        busy={m.create.isPending}
        outcome={outcome}
        onClose={() => {
          setCreating(false);
          setOutcome(null);
        }}
        onCreate={create}
        onAnother={() => setOutcome(null)}
      />
    </Page>
  );
}
