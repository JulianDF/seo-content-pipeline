import { X } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import s from "./Tag.module.css";
import type { Tone } from "./tone.js";

export type TagProps = {
  tone?: Tone;
  children: ReactNode;
  /** When set, a remove button is shown. */
  onRemove?: () => void;
  /** Name used in the remove button label. Defaults to the children when they are text. */
  label?: string;
  className?: string;
};

/** A small inline label. Not interactive unless it can be removed. */
export function Tag({ tone = "neutral", children, onRemove, label, className }: TagProps) {
  const name = label ?? (typeof children === "string" ? children : "");
  return (
    <span className={cx(s.tag, className)} data-tone={tone}>
      <span className={s.text}>{children}</span>
      {onRemove && (
        <button
          type="button"
          className={s.remove}
          aria-label={t("tag.remove", { name })}
          title={t("tag.remove", { name })}
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
