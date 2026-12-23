import { formatNumber, t } from "../../i18n/t.js";
import type { Confidence } from "./api.js";

const pct1 = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
const pct0 = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });
const pos = new Intl.NumberFormat("en", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const formatCtr = (v: number) => pct1.format(v);
export const formatPosition = (v: number | null) => (v === null ? "\u2013" : pos.format(v));

/** "+12%" or "-8%" with a real minus sign, never colour alone. */
export function formatSignedPercent(rel: number): string {
  const rounded = Math.round(rel * 100);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "\u2212" : "";
  return `${sign}${pct0.format(Math.abs(rounded) / 100)}`;
}
export function formatSigned(n: number): string {
  const sign = n > 0 ? "+" : n < 0 ? "\u2212" : "";
  return `${sign}${formatNumber(Math.abs(n))}`;
}

export function confidenceLabel(c: Confidence): string {
  return t(`published.confidence.${c}`);
}

/** Minimum articles per experiment group, from performance/constants.ts. */
export const EXPERIMENT_MIN_GROUP_SIZE = 8;
