import { Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useApiErrorToast } from "../../api/errors.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { type MessageKey, t } from "../../i18n/t.js";
import { Page, PageSection } from "../../shell/Page.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Field } from "../../ui/Field.js";
import { Link } from "../../ui/Link.js";
import { Pagination } from "../../ui/Pagination.js";
import { Select } from "../../ui/Select.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { DraftRow } from "./DraftRow.js";
import {
  type DraftRow as Draft,
  isRunning,
  parseStatusFilter,
  STATUS_FILTERS,
  type StatusFilter,
  useDraftList,
  useDraftMutations,
} from "./data.js";
import s from "./index.module.css";
import { NewDraftDialog } from "./NewDraftDialog.js";

type SectionKey = "review" | "outline_review" | "progress" | "failed" | "other";
const SECTION_ORDER: SectionKey[] = ["review", "outline_review", "progress", "failed", "other"];

function sectionOf(d: Draft): SectionKey {
  if (d.status === "review") return "review";
  if (d.status === "outline_review") return "outline_review";
  if (d.status === "queued" || d.status === "working") return "progress";
  if (d.status === "failed") return "failed";
  return "other";
}

/** Most urgent first inside a section: more open editor comments, then the oldest change. */
function sortSection(rows: Draft[]): Draft[] {
  return [...rows].sort(
    (a, b) =>
      b.open_comments - a.open_comments ||
      new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime(),
  );
}

export default function DraftsPage() {
  const toast = useToast();
  const showError = useApiErrorToast();
  const navigate = useNavigate();
  const lang = useSiteLanguage();
  const [params, setParams] = useSearchParams();

  const status: StatusFilter = parseStatusFilter(params.get("status"));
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

  const list = useDraftList({ status, q, page });
  const m = useDraftMutations();
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<Draft | null>(null);

  const rows = list.data?.articles ?? [];
  const anyRunning = rows.some(isRunning);

  // One clock for every running row, so elapsed times tick together.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!anyRunning) {
      setNow(Date.now());
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  const pageSize = list.data?.page_size ?? 25;
  const pageCount = Math.max(1, Math.ceil((list.data?.total ?? 0) / pageSize));
  const filtered = q !== "" || status !== "active";

  function retry(d: Draft) {
    m.retry.mutate(d.id, {
      onSuccess: () => toast.show({ tone: "success", title: t("drafts.retry.done") }),
      onError: (err) => showError(err, { title: t("drafts.retry.failed"), retry: () => retry(d) }),
    });
  }

  function cancel(d: Draft) {
    if (!d.latest_job) return;
    m.cancel.mutate(d.latest_job.id, {
      onSuccess: () => toast.show({ title: t("drafts.cancel.done") }),
      onError: (err) => showError(err, { title: t("drafts.cancel.failed") }),
    });
  }

  function unarchive(d: Draft) {
    m.unarchive.mutate(d.id, {
      onSuccess: () => toast.show({ tone: "success", title: t("drafts.unarchive.done") }),
      onError: (err) =>
        showError(err, { title: t("drafts.unarchive.failed"), retry: () => unarchive(d) }),
    });
  }

  function renderRow(d: Draft) {
    return (
      <DraftRow
        key={d.id}
        draft={d}
        lang={lang}
        now={now}
        onArchive={() => setArchiving(d)}
        onUnarchive={() => unarchive(d)}
        onRetry={() => retry(d)}
        onCancel={() => cancel(d)}
        retrying={m.retry.isPending && m.retry.variables === d.id}
      />
    );
  }

  const grouped = status === "active";
  const sections = SECTION_ORDER.map((key) => ({
    key,
    rows: sortSection(rows.filter((d) => sectionOf(d) === key)),
  })).filter((sec) => sec.rows.length > 0);

  const empty = filtered ? (
    q !== "" ? (
      <EmptyState
        title={t("drafts.empty.filtered.title")}
        action={
          <Button onClick={() => setParam({ q: null, status: null })}>
            {t("drafts.filter.clear")}
          </Button>
        }
      >
        {t("drafts.empty.filtered.body")}
      </EmptyState>
    ) : status === "archived" ? (
      <EmptyState title={t("drafts.empty.archived.title")}>
        {t("drafts.empty.archived.body")}
      </EmptyState>
    ) : (
      <EmptyState
        title={t("drafts.empty.status.title")}
        action={
          <Button onClick={() => setParam({ status: null })}>{t("drafts.filter.clear")}</Button>
        }
      >
        {t("drafts.empty.status.body")}
      </EmptyState>
    )
  ) : (
    <EmptyState
      title={t("drafts.empty.active.title")}
      action={<Link to="/ideas">{t("drafts.empty.active.action")}</Link>}
    >
      {t("drafts.empty.active.body")}
    </EmptyState>
  );

  return (
    <Page
      title={t("page.drafts.title")}
      description={t("drafts.description")}
      actions={
        <Button
          variant="primary"
          icon={<Plus aria-hidden="true" />}
          onClick={() => setCreating(true)}
        >
          {t("drafts.new")}
        </Button>
      }
    >
      <search className={s.filters} aria-label={t("drafts.filter.label")}>
        <Field label={t("drafts.filter.search")} hideLabel className={s.searchField}>
          <TextInput
            size="sm"
            type="search"
            value={search}
            prefix={<Search aria-hidden="true" size={14} />}
            placeholder={t("drafts.filter.searchPlaceholder")}
            onChange={(e) => setSearch(e.target.value)}
          />
        </Field>
        <Field label={t("drafts.filter.status")} hideLabel>
          <Select
            size="sm"
            value={status}
            onChange={(e) =>
              setParam({ status: e.target.value === "active" ? null : e.target.value })
            }
          >
            {STATUS_FILTERS.map((f) => (
              <option key={f} value={f}>
                {t(`drafts.filter.${f}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        {filtered && (
          <Button size="sm" variant="quiet" onClick={() => setParam({ q: null, status: null })}>
            {t("drafts.filter.clear")}
          </Button>
        )}
      </search>

      {anyRunning && <p className={s.live}>{t("drafts.list.live")}</p>}
      {list.isError && !list.isPending && list.data && (
        <Banner tone="warning" title={t("drafts.list.refreshFailed")} />
      )}

      {list.isPending ? (
        <div className={s.loading} role="status" aria-label={t("drafts.list.loading")}>
          <Skeleton lines={2} />
          <Skeleton lines={2} />
          <Skeleton lines={2} />
        </div>
      ) : list.isError && !list.data ? (
        <Banner
          tone="danger"
          title={t("drafts.list.loadFailed")}
          action={
            <Button size="sm" onClick={() => void list.refetch()}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        empty
      ) : (
        <>
          {grouped ? (
            <div className={s.sections}>
              {sections.map((sec) => (
                <PageSection
                  key={sec.key}
                  id={`drafts-${sec.key}`}
                  title={t(`drafts.section.${sec.key}` as MessageKey)}
                  description={t(
                    sec.rows.length === 1 ? "drafts.section.countOne" : "drafts.section.count",
                    { count: sec.rows.length },
                  )}
                >
                  <ul className={s.list} aria-label={t(`drafts.section.${sec.key}` as MessageKey)}>
                    {sec.rows.map(renderRow)}
                  </ul>
                </PageSection>
              ))}
            </div>
          ) : (
            <ul className={s.list} aria-label={t("drafts.list.label")}>
              {rows.map(renderRow)}
            </ul>
          )}
          {pageCount > 1 && (
            <Pagination
              className={s.pagination}
              page={page}
              pageCount={pageCount}
              total={list.data?.total ?? 0}
              pageSize={pageSize}
              onPageChange={(p) => setParam({ page: String(p) }, true)}
            />
          )}
        </>
      )}

      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(o) => {
          if (!o) setArchiving(null);
        }}
        title={t("drafts.archive.title")}
        description={
          <>
            <ContentScope as="strong" lang={lang}>
              {archiving?.title ?? ""}
            </ContentScope>{" "}
            {t("drafts.archive.body")}
          </>
        }
        confirmLabel={t("drafts.archive.confirm")}
        onConfirm={async () => {
          if (!archiving) return;
          try {
            await m.archive.mutateAsync(archiving.id);
            toast.show({ tone: "success", title: t("drafts.archive.done") });
          } catch (err) {
            showError(err, { title: t("drafts.archive.failed") });
            throw err;
          }
        }}
      />

      <NewDraftDialog
        open={creating}
        lang={lang}
        busy={m.create.isPending}
        onClose={() => setCreating(false)}
        onCreate={(v) =>
          m.create.mutate(
            {
              title: v.title,
              ...(v.keyword ? { target_keyword: v.keyword } : {}),
              ...(v.angle ? { angle: v.angle } : {}),
              ...(v.language ? { language: v.language } : {}),
            },
            {
              onSuccess: (r) => {
                setCreating(false);
                toast.show({
                  tone: "success",
                  title: t("drafts.create.started"),
                  action: {
                    label: t("drafts.create.open"),
                    onClick: () => navigate(`/drafts/${r.id}`),
                  },
                });
              },
              onError: (err) => showError(err, { title: t("drafts.create.failed") }),
            },
          )
        }
      />
    </Page>
  );
}
