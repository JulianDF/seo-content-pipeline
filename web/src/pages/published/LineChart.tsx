import { useEffect, useId, useRef, useState } from "react";
import { formatDate, formatNumber, t } from "../../i18n/t.js";
import s from "./LineChart.module.css";

export type DayPoint = { date: string; clicks: number; impressions: number };

const HEIGHT = 120;
const PAD = { top: 8, right: 8, bottom: 22, left: 40 } as const;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return step * exp;
}

function shortDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function Series({
  points,
  field,
  title,
  width,
  active,
  onActive,
  currentStart,
  tone,
}: {
  points: DayPoint[];
  field: "clicks" | "impressions";
  title: string;
  width: number;
  active: number | null;
  onActive: (i: number | null) => void;
  currentStart: string;
  tone: "primary" | "secondary";
}) {
  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const max = niceMax(Math.max(0, ...points.map((p) => p[field])));
  const x = (i: number) => PAD.left + (points.length <= 1 ? 0 : (i / (points.length - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const d = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(p[field]).toFixed(1)}`)
    .join(" ");
  const boundary = points.findIndex((p) => p.date >= currentStart);
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const labelIdx = [0, Math.floor((points.length - 1) / 2), points.length - 1];

  function indexAt(clientX: number, rect: DOMRect): number {
    const rel = (clientX - rect.left - PAD.left) / innerW;
    return Math.min(points.length - 1, Math.max(0, Math.round(rel * (points.length - 1))));
  }
  const p = active === null ? null : points[active];

  return (
    <figure className={s.series}>
      <figcaption className={s.caption}>{title}</figcaption>
      <svg
        className={s.svg}
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        aria-hidden="true"
        focusable="false"
      >
        {boundary > 0 && (
          <rect
            className={s.previousBand}
            x={PAD.left}
            y={PAD.top}
            width={Math.max(0, x(boundary) - PAD.left)}
            height={innerH}
          />
        )}
        {ticks.map((v) => (
          <g key={v}>
            <line className={s.grid} x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
            <text className={s.axis} x={PAD.left - 6} y={y(v) + 4} textAnchor="end">
              {formatNumber(Math.round(v))}
            </text>
          </g>
        ))}
        {labelIdx.map((i, k) => (
          <text
            key={i}
            className={s.axis}
            x={x(i)}
            y={HEIGHT - 6}
            textAnchor={k === 0 ? "start" : k === 2 ? "end" : "middle"}
          >
            {points[i] ? shortDate(points[i].date) : ""}
          </text>
        ))}
        <path className={tone === "primary" ? s.linePrimary : s.lineSecondary} d={d} />
        {p && active !== null && (
          <g>
            <line
              className={s.cursor}
              x1={x(active)}
              x2={x(active)}
              y1={PAD.top}
              y2={PAD.top + innerH}
            />
            <circle className={s.dot} cx={x(active)} cy={y(p[field])} r={4} />
          </g>
        )}
        <rect
          className={s.hit}
          x={PAD.left}
          y={0}
          width={innerW}
          height={HEIGHT}
          onPointerMove={(e) =>
            onActive(indexAt(e.clientX, e.currentTarget.getBoundingClientRect()))
          }
          onPointerLeave={() => onActive(null)}
        />
      </svg>
    </figure>
  );
}

/**
 * Two stacked line charts (clicks, impressions) on one date axis. SVG attributes carry all the
 * geometry and classes carry the style. Keyboard: focus the chart, then arrow keys move a
 * readout. A visually hidden table holds the same numbers.
 */
export function LineChart({ points, currentStart }: { points: DayPoint[]; currentStart: string }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const hintId = useId();
  const p = active === null ? null : points[active];

  const totalClicks = points.reduce((a, b) => a + b.clicks, 0);
  const totalImpr = points.reduce((a, b) => a + b.impressions, 0);
  const peak = points.reduce((m, b) => (b.clicks > m.clicks ? b : m), points[0] as DayPoint);

  function onKeyDown(e: React.KeyboardEvent) {
    const last = points.length - 1;
    const cur = active ?? (e.key === "ArrowLeft" ? last + 1 : -1);
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(last, cur + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, cur - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else if (e.key === "Escape") {
      setActive(null);
      return;
    }
    if (next !== null) {
      e.preventDefault();
      setActive(next);
    }
  }

  const first = points[0];
  const lastPoint = points[points.length - 1];
  if (!first || !lastPoint) return null;

  return (
    <div className={s.root}>
      <p className={s.summary}>
        {t("published.chart.summary", {
          from: formatDate(first.date),
          to: formatDate(lastPoint.date),
          clicks: totalClicks,
          impressions: totalImpr,
          peakDay: formatDate(peak.date),
          peak: peak.clicks,
        })}
      </p>
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable region with arrow-key navigation */}
      <div
        ref={ref}
        className={s.plot}
        role="group"
        aria-label={t("published.chart.focusLabel", { hint: t("published.chart.hint") })}
        aria-describedby={hintId}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: arrow keys move the readout
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
      >
        {width > 0 && (
          <>
            <Series
              points={points}
              field="clicks"
              title={t("published.chart.clicks")}
              width={width}
              active={active}
              onActive={setActive}
              currentStart={currentStart}
              tone="primary"
            />
            <Series
              points={points}
              field="impressions"
              title={t("published.chart.impressions")}
              width={width}
              active={active}
              onActive={setActive}
              currentStart={currentStart}
              tone="secondary"
            />
          </>
        )}
      </div>
      <p id={hintId} className={s.readout} aria-live="polite">
        {p
          ? t("published.chart.readout", {
              date: formatDate(p.date),
              clicks: p.clicks,
              impressions: p.impressions,
            })
          : t("published.chart.hint")}
      </p>
      <p className={s.legend}>
        <span className={s.swatch} aria-hidden="true" />
        {t("published.chart.previousBand")}
      </p>
      <table className="visually-hidden">
        <caption>{t("published.chart.table")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("published.chart.date")}</th>
            <th scope="col">{t("published.table.clicks")}</th>
            <th scope="col">{t("published.table.impressions")}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((d) => (
            <tr key={d.date}>
              <th scope="row">{formatDate(d.date)}</th>
              <td>{d.clicks}</td>
              <td>{d.impressions}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
