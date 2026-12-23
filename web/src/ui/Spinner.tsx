import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import s from "./Spinner.module.css";

export type SpinnerProps = {
  size?: "sm" | "md" | "lg";
  /** Accessible label. Pass null when visible text next to it already says what is loading. */
  label?: string | null;
  className?: string;
};

/** A quiet ring. Under reduced motion it stops turning. */
export function Spinner({ size = "md", label = t("common.loading"), className }: SpinnerProps) {
  const ring = <span className={cx(s.spinner, s[size], className)} aria-hidden="true" />;
  if (!label) return ring;
  return (
    <span role="status" className={s.wrap}>
      {ring}
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
