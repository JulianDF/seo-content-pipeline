import { formatDate, formatNumber, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Table, type TableColumn } from "../../ui/Table.js";
import { TextInput } from "../../ui/TextInput.js";
import { type BeforeAfter as Result, useBeforeAfter } from "./api.js";
import s from "./BeforeAfter.module.css";
import {
  confidenceLabel,
  formatCtr,
  formatPosition,
  formatSigned,
  formatSignedPercent,
} from "./format.js";
import type { ListState } from "./state.js";

/** Shown for the after window while it is incomplete, so a partial sum is never read as a result. */
const DASH = "\u2013";

type Row = {
  key: string;
  label: string;
  before: string;
  after: string;
  change: string;
  detail: string | null;
};

function rows(r: Result): Row[] {
  const rel = (b: number, a: number) => (b > 0 ? formatSignedPercent((a - b) / b) : null);
  const tooLittle = r.confidence === "low";
  const c = r.change;
  // No change figures at all while a window is incomplete (the server returns null).
  if (c === null) {
    return [
      ["clicks", t("published.table.clicks"), formatNumber(r.before.clicks), DASH],
      ["impressions", t("published.table.impressions"), formatNumber(r.before.impressions), DASH],
      ["ctr", t("published.table.ctr"), formatCtr(r.before.ctr), DASH],
      ["position", t("published.table.position"), formatPosition(r.before.position), DASH],
    ].map(([key, label, before, after]) => ({
      key: key as string,
      label: label as string,
      before: before as string,
      after: after as string,
      change: "",
      detail: null,
    }));
  }
  const pos = c.position_abs;
  return [
    {
      key: "clicks",
      label: t("published.table.clicks"),
      before: formatNumber(r.before.clicks),
      after: formatNumber(r.after.clicks),
      change: formatSigned(c.clicks_abs),
      detail: rel(r.before.clicks, r.after.clicks),
    },
    {
      key: "impressions",
      label: t("published.table.impressions"),
      before: formatNumber(r.before.impressions),
      after: formatNumber(r.after.impressions),
      change: formatSigned(c.impressions_abs),
      detail: rel(r.before.impressions, r.after.impressions),
    },
    {
      key: "ctr",
      label: t("published.table.ctr"),
      before: formatCtr(r.before.ctr),
      after: formatCtr(r.after.ctr),
      change: `${c.ctr_abs > 0 ? "+" : c.ctr_abs < 0 ? "\u2212" : ""}${Math.abs(c.ctr_abs * 100).toFixed(1)} pp`,
      detail: null,
    },
    {
      key: "position",
      label: t("published.table.position"),
      before: formatPosition(r.before.position),
      after: formatPosition(r.after.position),
      change:
        pos === null
          ? "\u2013"
          : pos < 0
            ? t("published.ba.betterPosition", { n: Math.abs(pos).toFixed(1) })
            : pos > 0
              ? t("published.ba.worsePosition", { n: pos.toFixed(1) })
              : t("published.ba.samePosition"),
      detail: null,
    },
  ].map((row) => (tooLittle ? { ...row, change: "", detail: null } : row));
}

/** Two equal windows either side of a date. States confidence and the data notes it is given. */
export function BeforeAfter({
  wpPostId,
  state,
  dataEnd,
}: {
  wpPostId: string;
  state: ListState;
  dataEnd: string | null;
}) {
  const q = useBeforeAfter(wpPostId, state.baDate, state.baWindow);
  const data = q.data;

  const columns: TableColumn<Row>[] = [
    { key: "label", header: t("published.ba.metric"), cell: (r) => r.label },
    {
      key: "before",
      header: t("published.ba.before"),
      numeric: true,
      cell: (r) => r.before,
    },
    {
      key: "after",
      header: t("published.ba.after"),
      numeric: true,
      cell: (r) => r.after,
    },
    {
      key: "change",
      header: t("published.ba.change"),
      numeric: true,
      cell: (r) =>
        data?.change === null ? (
          <span className={s.muted}>{t("published.ba.incomplete")}</span>
        ) : data?.confidence === "low" ? (
          <span className={s.muted}>{t("published.ba.tooLittle")}</span>
        ) : (
          <span className={s.change}>
            <span className="num">{r.change}</span>
            {r.detail && <span className={s.muted}>{r.detail}</span>}
          </span>
        ),
    },
  ];

  return (
    <section className={s.root} aria-labelledby="pub-ba">
      <h2 id="pub-ba" className={s.title}>
        {t("published.ba.title")}
      </h2>
      <p className={s.help}>{t("published.ba.description")}</p>
      <div className={s.controls}>
        <Field label={t("published.ba.date")}>
          <TextInput
            type="date"
            size="sm"
            value={state.baDate ?? ""}
            max={dataEnd ?? undefined}
            onChange={(e) => state.set({ baDate: e.target.value || null }, true)}
          />
        </Field>
        <Field label={t("published.ba.window")}>
          <Select
            size="sm"
            value={String(state.baWindow)}
            onChange={(e) => state.set({ baWindow: Number(e.target.value) as 14 | 28 | 56 })}
          >
            {[14, 28, 56].map((n) => (
              <option key={n} value={n}>
                {t("published.ba.days", { count: n })}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {state.baDate === null ? (
        <p className={s.help}>{t("published.ba.prompt")}</p>
      ) : q.isPending ? (
        <Skeleton lines={4} />
      ) : q.isError ? (
        <Banner tone="danger" title={t("published.ba.loadFailed")}>
          <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>
            {t("common.retry")}
          </Button>
        </Banner>
      ) : (
        data && (
          <>
            {data.notes.length > 0 && (
              <Banner tone="warning" title={t("published.ba.notes")}>
                <ul className={s.notes}>
                  {data.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </Banner>
            )}
            <Table
              caption={t("published.ba.caption", { date: formatDate(data.date) })}
              columns={columns}
              rows={rows(data)}
              getRowId={(r) => r.key}
              density="compact"
            />
            <p className={s.help}>
              {t("published.ba.before")}:{" "}
              {t("published.ba.range", {
                from: formatDate(data.before.start),
                to: formatDate(data.before.end),
              })}
              {". "}
              {t("published.ba.after")}:{" "}
              {t("published.ba.range", {
                from: formatDate(data.after.start),
                to: formatDate(data.after.end),
              })}
              .
            </p>
            {data.change === null && (
              <Banner tone="info" title={t("published.ba.incomplete")}>
                {t("published.ba.incomplete.body")}
              </Banner>
            )}
            <p className={s.confidence}>
              {t("published.confidence.label")}: <strong>{confidenceLabel(data.confidence)}</strong>
            </p>
            <p className={s.help}>{t("published.ba.caveat")}</p>
          </>
        )
      )}
    </section>
  );
}
