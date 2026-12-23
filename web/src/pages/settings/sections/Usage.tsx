import { useQuery } from "@tanstack/react-query";
import { api } from "../../../api/client.js";
import { qk } from "../../../api/keys.js";
import { formatDate, formatNumber, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { Table, type TableColumn } from "../../../ui/Table.js";
import { describeError, formatUsd, Group, SectionLoading, SectionPage } from "../common.js";
import s from "../common.module.css";
import { type Usage as UsageData, usageDaysSchema, usageSchema } from "../schemas.js";
import u from "./usage.module.css";

const DAYS = 30;
const DAY_MS = 86_400_000;

function dayStart(offsetFromToday: number): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - offsetFromToday * DAY_MS,
  );
}

const ROLE_LABEL: Record<string, Parameters<typeof t>[0]> = {
  writing: "settings.role.writing",
  review: "settings.role.review",
  editor: "settings.role.editor",
  fast: "settings.role.fast",
  research: "settings.role.research",
  vision: "settings.role.vision",
  embeddings: "settings.role.embeddings",
  image: "settings.role.image",
};

type RoleRow = {
  role: string;
  calls: number;
  errors: number;
  input: number;
  output: number;
  cost: number;
  unknown: number;
};

function byRole(data: UsageData): RoleRow[] {
  const map = new Map<string, RoleRow>();
  for (const g of data.groups) {
    const row = map.get(g.role) ?? {
      role: g.role,
      calls: 0,
      errors: 0,
      input: 0,
      output: 0,
      cost: 0,
      unknown: 0,
    };
    row.calls += g.calls;
    row.errors += g.errors;
    row.input += g.input_tokens;
    row.output += g.output_tokens;
    row.cost += g.cost_usd;
    row.unknown += g.unknown_cost_calls;
    map.set(g.role, row);
  }
  return [...map.values()];
}

type DayRow = {
  date: Date;
  calls: number;
  input: number;
  output: number;
  cost: number;
};

export default function Usage() {
  const from = dayStart(DAYS - 1);
  const to = dayStart(-1);
  const total = useQuery({
    queryKey: qk.settings.item("usage", from.toISOString()),
    queryFn: ({ signal }) =>
      api.get("/api/usage", usageSchema, {
        query: { from: from.toISOString(), to: to.toISOString() },
        signal,
      }),
  });
  const days = useQuery({
    queryKey: qk.settings.item("usage-days", from.toISOString()),
    queryFn: ({ signal }) =>
      api.get("/api/usage", usageDaysSchema, {
        query: { group: "day", from: from.toISOString(), to: to.toISOString() },
        signal,
      }),
  });
  const dayRows: DayRow[] = (days.data?.days ?? []).map((d) => ({
    date: new Date(`${d.day}T00:00:00Z`),
    calls: d.calls,
    input: d.input_tokens,
    output: d.output_tokens,
    cost: d.cost_usd,
  }));
  const daysLoading = days.isPending;
  const daysFailed = days.isError;

  const roleColumns: TableColumn<RoleRow>[] = [
    {
      key: "role",
      header: t("settings.usage.col.role"),
      cell: (r) => (ROLE_LABEL[r.role] ? t(ROLE_LABEL[r.role] as "settings.role.writing") : r.role),
    },
    {
      key: "calls",
      header: t("settings.usage.col.calls"),
      numeric: true,
      align: "end",
      cell: (r) => formatNumber(r.calls),
    },
    {
      key: "in",
      priority: "low",
      header: t("settings.usage.col.input"),
      numeric: true,
      align: "end",
      cell: (r) => formatNumber(r.input),
    },
    {
      key: "out",
      priority: "low",
      header: t("settings.usage.col.output"),
      numeric: true,
      align: "end",
      cell: (r) => formatNumber(r.output),
    },
    {
      key: "cost",
      header: t("settings.usage.col.cost"),
      numeric: true,
      align: "end",
      cell: (r) => formatUsd(r.cost),
    },
    {
      key: "unknown",
      priority: "low",
      header: t("settings.usage.col.unknown"),
      numeric: true,
      align: "end",
      cell: (r) => formatNumber(r.unknown),
    },
  ];
  const dayColumns: TableColumn<DayRow>[] = [
    { key: "day", header: t("settings.usage.col.day"), cell: (r) => formatDate(r.date) },
    {
      key: "calls",
      header: t("settings.usage.col.calls"),
      numeric: true,
      align: "end",
      cell: (r) => formatNumber(r.calls),
    },
    {
      key: "in",
      header: t("settings.usage.col.input"),
      numeric: true,
      align: "end",
      cell: (r) => formatNumber(r.input),
    },
    {
      key: "out",
      header: t("settings.usage.col.output"),
      numeric: true,
      align: "end",
      cell: (r) => formatNumber(r.output),
    },
    {
      key: "cost",
      header: t("settings.usage.col.cost"),
      numeric: true,
      align: "end",
      cell: (r) => formatUsd(r.cost),
    },
  ];

  return (
    <SectionPage title={t("settings.nav.usage")} lede={t("settings.usage.lede")}>
      <Group id="usage-summary" title={t("settings.usage.summary")}>
        {total.isPending ? (
          <SectionLoading>
            <Skeleton lines={2} />
          </SectionLoading>
        ) : total.isError ? (
          <Banner
            tone="danger"
            title={t("settings.usage.loadFailed")}
            action={
              <Button size="sm" onClick={() => void total.refetch()}>
                {t("common.retry")}
              </Button>
            }
          >
            {describeError(total.error)}
          </Banner>
        ) : (
          <>
            <dl className={u.totals}>
              <div className={u.total}>
                <dt>{t("settings.usage.col.calls")}</dt>
                <dd className="num">{formatNumber(total.data.totals.calls)}</dd>
              </div>
              <div className={u.total}>
                <dt>{t("settings.usage.tokens")}</dt>
                <dd className="num">
                  {formatNumber(total.data.totals.input_tokens + total.data.totals.output_tokens)}
                </dd>
              </div>
              <div className={u.total}>
                <dt>{t("settings.usage.col.cost")}</dt>
                <dd className="num">{formatUsd(total.data.totals.cost_usd)}</dd>
              </div>
              <div className={u.total}>
                <dt>{t("settings.usage.col.unknown")}</dt>
                <dd className="num">{formatNumber(total.data.totals.unknown_cost_calls)}</dd>
              </div>
            </dl>
            <p className={s.muted}>{t("settings.usage.unknownNote")}</p>
            {total.data.cost_note && (
              <Banner tone="info" title={t("settings.usage.costNote")}>
                {total.data.cost_note}
                {total.data.unpriced_models.length > 0 &&
                  ` ${t("settings.usage.unpricedModels", { models: total.data.unpriced_models.join(", ") })}`}
              </Banner>
            )}
          </>
        )}
      </Group>

      <Group id="usage-role" title={t("settings.usage.byRole")}>
        <Table
          caption={t("settings.usage.byRole")}
          hideCaption
          density="compact"
          columns={roleColumns}
          rows={total.data ? byRole(total.data) : []}
          getRowId={(r) => r.role}
          loading={total.isPending}
          empty={t("settings.usage.empty")}
        />
      </Group>

      <Group
        id="usage-day"
        title={t("settings.usage.byDay")}
        description={t("settings.usage.byDay.description")}
      >
        {daysFailed && (
          <Banner
            tone="warning"
            title={t("settings.usage.dayFailed")}
            action={
              <Button size="sm" onClick={() => void days.refetch()}>
                {t("common.retry")}
              </Button>
            }
          />
        )}
        <div className={u.sparklines}>
          <Sparkline
            title={t("settings.usage.spark.calls")}
            values={dayRows.map((d) => d.calls)}
            labels={dayRows.map((d) =>
              t("settings.usage.spark.day", {
                date: formatDate(d.date),
                value: formatNumber(d.calls),
              }),
            )}
            loading={daysLoading}
          />
          <Sparkline
            title={t("settings.usage.spark.cost")}
            values={dayRows.map((d) => d.cost)}
            labels={dayRows.map((d) =>
              t("settings.usage.spark.day", { date: formatDate(d.date), value: formatUsd(d.cost) }),
            )}
            loading={daysLoading}
          />
        </div>
        <Table
          caption={t("settings.usage.byDay")}
          hideCaption
          density="compact"
          columns={dayColumns}
          rows={dayRows.filter((d) => d.calls > 0).reverse()}
          getRowId={(r) => r.date.toISOString()}
          loading={daysLoading}
          empty={t("settings.usage.empty")}
        />
      </Group>
    </SectionPage>
  );
}

function Sparkline({
  title,
  values,
  labels,
  loading,
}: {
  title: string;
  values: number[];
  labels: string[];
  loading: boolean;
}) {
  const w = 300;
  const h = 48;
  const bar = w / values.length;
  const max = Math.max(0, ...values);
  const peakIndex = values.indexOf(max);
  const summary =
    max > 0
      ? t("settings.usage.spark.summary", { title, peak: labels[peakIndex] ?? "" })
      : t("settings.usage.spark.none", { title });
  return (
    <figure className={u.spark} aria-busy={loading || undefined}>
      <figcaption className={u.sparkTitle}>{title}</figcaption>
      <svg
        className={u.svg}
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={summary}
      >
        {values.map((v, i) => {
          const bh = max > 0 && v > 0 ? Math.max(2, (v / max) * (h - 2)) : 1;
          return (
            <rect
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed series of days
              key={i}
              className={v > 0 ? u.bar : u.barZero}
              x={i * bar + 1}
              y={h - bh}
              width={Math.max(1, bar - 2)}
              height={bh}
            >
              <title>{labels[i]}</title>
            </rect>
          );
        })}
      </svg>
      <p className={u.sparkNote}>{summary}</p>
    </figure>
  );
}
