import { ArrowDown, ArrowRight, ArrowUp } from "lucide-react";
import { t } from "../../i18n/t.js";
import type { Confidence } from "./api.js";
import s from "./Change.module.css";
import { confidenceLabel, formatSigned, formatSignedPercent } from "./format.js";

/**
 * A change figure with its confidence. With low confidence the number is not shown as a figure
 * at all: "Too little data" in muted type. Direction is always a sign, an arrow and a word for
 * screen readers, never colour alone.
 */
export function Change({
  rel,
  abs,
  confidence,
  unit,
}: {
  rel: number | null;
  abs: number;
  confidence: Confidence;
  unit: string;
}) {
  if (confidence === "low") {
    return (
      <span className={s.cell}>
        <span className={s.muted} title={t("published.change.tooLittleHelp")}>
          {t("published.change.tooLittle")}
        </span>
        <span className={s.conf}>{confidenceLabel(confidence)}</span>
      </span>
    );
  }
  if (rel === null) {
    return (
      <span className={s.cell}>
        <span className={s.muted}>{t("published.change.none")}</span>
        <span className={s.conf}>{confidenceLabel(confidence)}</span>
      </span>
    );
  }
  const rounded = Math.round(rel * 100);
  const Icon = rounded > 0 ? ArrowUp : rounded < 0 ? ArrowDown : ArrowRight;
  const percent = formatSignedPercent(rel);
  const word =
    rounded > 0
      ? t("published.change.up", { percent: percent.replace("+", "") })
      : rounded < 0
        ? t("published.change.down", { percent: percent.replace("\u2212", "") })
        : t("published.change.flat");
  return (
    <span className={s.cell}>
      <span
        className={s.figure}
        data-direction={rounded > 0 ? "up" : rounded < 0 ? "down" : "flat"}
      >
        <Icon className={s.icon} aria-hidden="true" />
        <span aria-hidden="true" className="num">
          {percent}
        </span>
        <span className="visually-hidden">{word}</span>
      </span>
      <span className={s.conf}>
        <span className="num">
          {formatSigned(abs)} {unit}
        </span>
        {" \u00b7 "}
        {confidenceLabel(confidence)}
      </span>
    </span>
  );
}
