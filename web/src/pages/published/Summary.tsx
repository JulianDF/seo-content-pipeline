import { formatDate, formatNumber, formatRelative, t } from "../../i18n/t.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { useConnection, useSummary } from "./api.js";
import { Change } from "./Change.js";
import s from "./Summary.module.css";

/** Header figures: clicks and impressions for the last 28 days against the 28 before. */
export function Summary() {
  const summary = useSummary();
  const connection = useConnection();

  if (summary.isPending) return <Skeleton lines={3} />;
  if (summary.isError) return <p className={s.error}>{t("published.summary.loadFailed")}</p>;
  const d = summary.data;
  const days = d.period?.days ?? 28;
  const hasData = d.period !== null && d.posts > 0;
  const c = connection.data?.connection;
  const status = !d.connected
    ? { tone: "neutral" as const, text: t("published.connection.none") }
    : c?.status === "error"
      ? { tone: "warning" as const, text: t("published.connection.error") }
      : {
          tone: c?.status === "ok" ? ("success" as const) : ("neutral" as const),
          text: t("published.connection.connected"),
        };

  return (
    <section className={s.root} aria-labelledby="pub-summary">
      <div className={s.head}>
        <h2 id="pub-summary" className={s.title}>
          {t("published.summary.title", { days })}
          {d.period && (
            <span className={s.period}>
              {" "}
              {t("published.summary.period", {
                from: formatDate(d.period.current.start),
                to: formatDate(d.period.current.end),
              })}
            </span>
          )}
        </h2>
        <p className={s.meta}>
          <StatusDot tone={status.tone}>{status.text}</StatusDot>
          <span>
            {d.last_synced_at
              ? `${t("published.summary.synced")}: ${formatRelative(d.last_synced_at)}`
              : t("published.summary.neverSynced")}
          </span>
        </p>
      </div>
      {hasData && (
        <dl className={s.figures}>
          {(
            [
              {
                key: "clicks",
                label: t("published.summary.clicks"),
                value: d.totals.clicks,
                rel: d.totals.change.clicks_rel,
                abs: d.totals.change.clicks_abs,
                conf: d.confidence,
              },
              {
                key: "impressions",
                label: t("published.summary.impressions"),
                value: d.totals.impressions,
                rel: d.totals.change.impressions_rel,
                abs: d.totals.change.impressions_abs,
                conf: d.confidence,
              },
            ] as const
          ).map((f) => (
            <div key={f.key} className={s.figure}>
              <dt className={s.label}>{f.label}</dt>
              <dd className={s.value}>
                <span className={`${s.big} num`}>{formatNumber(f.value)}</span>
                <span className={s.change}>
                  <Change rel={f.rel} abs={f.abs} confidence={f.conf} unit={f.key} />
                  <span className={s.vs}>{t("published.summary.vsPrevious", { days })}</span>
                </span>
              </dd>
            </div>
          ))}
          <div className={s.figure}>
            <dt className={s.label}>{t("published.summary.posts")}</dt>
            <dd className={s.value}>
              <span className={`${s.big} num`}>{formatNumber(d.posts)}</span>
            </dd>
          </div>
        </dl>
      )}
      <p className={s.scope}>{t("published.scope")}</p>
    </section>
  );
}
