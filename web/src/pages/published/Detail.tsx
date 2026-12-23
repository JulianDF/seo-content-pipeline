import { useMutation } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { formatDate, formatNumber, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Table, type TableColumn } from "../../ui/Table.js";
import { useToast } from "../../ui/Toast.js";
import { type PageDetail, useAllPages, useDetail } from "./api.js";
import { BeforeAfter } from "./BeforeAfter.js";
import { Change } from "./Change.js";
import s from "./Detail.module.css";
import { ExperimentTags } from "./ExperimentTags.js";
import { ApiErrorLike } from "./errorLike.js";
import { confidenceLabel, formatCtr, formatPosition } from "./format.js";
import { LineChart } from "./LineChart.js";
import type { ListState } from "./state.js";

type QueryRow = PageDetail["queries"][number];

function PositionLine({ d }: { d: PageDetail["page"] }) {
  const delta = d.change.position_abs;
  if (delta === null || d.confidence === "low") return null;
  const up = delta < 0;
  const Icon = up ? ArrowUp : ArrowDown;
  if (delta === 0) return null;
  return (
    <span className={s.sub}>
      <Icon className={s.arrow} aria-hidden="true" />
      {up
        ? t("published.positionBetter", { n: Math.abs(delta).toFixed(1) })
        : t("published.positionWorse", { n: delta.toFixed(1) })}
    </span>
  );
}

const refreshIdeaSchema = z.object({ id: z.string() }).loose();

export function Detail({ id, state }: { id: string; state: ListState }) {
  const lang = useSiteLanguage();
  const navigate = useNavigate();
  const toast = useToast();
  const showError = useApiErrorToast();
  const propose = useMutation({
    mutationFn: () =>
      api.post(`/api/performance/pages/${id}/propose-refresh`, {}, refreshIdeaSchema),
    onSuccess: () =>
      toast.show({
        tone: "success",
        title: t("published.detail.refresh.done"),
        action: { label: t("published.detail.refresh.view"), onClick: () => navigate("/ideas") },
      }),
    onError: (err) => showError(err, { title: t("published.detail.refresh.failed") }),
  });
  const q = useDetail(id, state.days);
  const all = useAllPages(state.days);
  const row = all.data?.rows.find((r) => r.wp_post_id === id);

  const back = (
    <Button
      variant="quiet"
      size="sm"
      icon={<ArrowLeft aria-hidden="true" />}
      onClick={() => state.set({ post: null, baDate: null })}
    >
      {t("published.detail.back")}
    </Button>
  );

  if (q.isPending) {
    return (
      <div className={s.root}>
        {back}
        <Skeleton lines={6} />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className={s.root}>
        {back}
        {ApiErrorLike(q.error) === 404 ? (
          <EmptyState title={t("published.detail.notFound")} />
        ) : (
          <Banner tone="danger" title={t("published.detail.loadFailed")}>
            <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>
              {t("common.retry")}
            </Button>
          </Banner>
        )}
      </div>
    );
  }

  const d = q.data;
  const p = d.page;
  const columns: TableColumn<QueryRow>[] = [
    {
      key: "query",
      header: t("published.queries.query"),
      width: "wide",
      cell: (r) => (
        <ContentScope lang={lang} as="span">
          {r.query}
        </ContentScope>
      ),
    },
    {
      key: "clicks",
      header: t("published.table.clicks"),
      numeric: true,
      cell: (r) => formatNumber(r.clicks),
    },
    {
      key: "impressions",
      header: t("published.table.impressions"),
      numeric: true,
      cell: (r) => formatNumber(r.impressions),
    },
    {
      key: "position",
      header: t("published.table.position"),
      numeric: true,
      cell: (r) => formatPosition(r.position),
    },
  ];

  return (
    <div className={s.root}>
      {back}
      <header className={s.head}>
        <ContentScope lang={lang} as="h2" className={s.title}>
          {p.title}
        </ContentScope>
        <div className={s.actions}>
          <Link to={p.url} external>
            {t("published.detail.live")}
          </Link>
          {row?.article_id && (
            <Link to={`/drafts/${row.article_id}`}>{t("published.detail.draft")}</Link>
          )}
          <Button
            variant="link"
            loading={propose.isPending}
            title={t("published.detail.refreshHelp")}
            onClick={() => propose.mutate()}
          >
            {t("published.detail.refresh")}
          </Button>
        </div>
        {p.published_at && (
          <p className={s.muted}>
            {t("published.meta.pushed", { date: formatDate(p.published_at) })}
          </p>
        )}
      </header>

      <dl className={s.stats}>
        <div className={s.stat}>
          <dt>{t("published.table.clicks")}</dt>
          <dd>
            <span className={`${s.big} num`}>{formatNumber(p.clicks)}</span>
            <Change
              rel={p.change.clicks_rel}
              abs={p.change.clicks_abs}
              confidence={p.confidence}
              unit={t("published.table.clicks").toLowerCase()}
            />
          </dd>
        </div>
        <div className={s.stat}>
          <dt>{t("published.table.impressions")}</dt>
          <dd>
            <span className={`${s.big} num`}>{formatNumber(p.impressions)}</span>
            <Change
              rel={p.change.impressions_rel}
              abs={p.change.impressions_abs}
              confidence={p.confidence}
              unit={t("published.table.impressions").toLowerCase()}
            />
          </dd>
        </div>
        <div className={s.stat}>
          <dt>{t("published.table.ctr")}</dt>
          <dd>
            <span className={`${s.big} num`}>{formatCtr(p.ctr)}</span>
          </dd>
        </div>
        <div className={s.stat}>
          <dt>{t("published.detail.position")}</dt>
          <dd>
            <span className={`${s.big} num`}>{formatPosition(p.position)}</span>
            <PositionLine d={p} />
          </dd>
        </div>
      </dl>
      <p className={s.muted}>
        {t("published.detail.stats", { days: p.period.days })} (
        {t("published.ba.range", {
          from: formatDate(p.period.current.start),
          to: formatDate(p.period.current.end),
        })}
        ). {t("published.confidence.label")}: {confidenceLabel(p.confidence)}.{" "}
        {t("published.detail.daysWithData")}:{" "}
        {t("published.detail.daysWithDataValue", {
          count: p.days_with_data,
          total: p.period.days,
        })}
        . {t("published.correlation")}
      </p>

      <section aria-labelledby="pub-chart">
        <h2 id="pub-chart" className={s.sectionTitle}>
          {t("published.chart.title")}
        </h2>
        {d.series.length === 0 ? (
          <p className={s.muted}>{t("published.detail.noSeries")}</p>
        ) : (
          <LineChart points={d.series} currentStart={p.period.current.start} />
        )}
      </section>

      <section aria-labelledby="pub-queries">
        <h2 id="pub-queries" className={s.sectionTitle}>
          {t("published.queries.title")}
        </h2>
        <Table
          caption={t("published.queries.caption")}
          hideCaption
          columns={columns}
          rows={d.queries}
          getRowId={(r) => r.query}
          density="compact"
          empty={<p className={s.empty}>{t("published.queries.empty")}</p>}
        />
        <p className={s.muted}>{t("published.queries.note")}</p>
      </section>

      {row?.article_id && <ExperimentTags articleId={row.article_id} />}

      <BeforeAfter wpPostId={id} state={state} dataEnd={d.data_end} />
    </div>
  );
}
