import {
  type ChangeEvent,
  forwardRef,
  type TextareaHTMLAttributes,
  useCallback,
  useState,
} from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import { useFieldControl } from "./Field.js";
import s from "./Textarea.module.css";

export type TextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "rows"> & {
  /** Smallest height in text rows. Default 3. */
  minRows?: number;
  /** Tallest height in text rows. Past it the box scrolls. Unset means it grows freely. */
  maxRows?: number;
  /** Monospace text, for prompts, markup and ids. */
  mono?: boolean;
};

const MAX_STEP = 20;
const clampRows = (n: number) => Math.min(MAX_STEP, Math.max(1, Math.round(n)));

/**
 * Multi-line text input that grows with its content. No inline styles: modern browsers use
 * `field-sizing: content`, others use a hidden replica of the text stacked in one grid cell.
 */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { minRows = 3, maxRows, mono, className, onChange, value, defaultValue, ...rest },
  ref,
) {
  const wiring = useFieldControl(rest);
  const initial = value ?? defaultValue ?? "";
  const [replica, setReplica] = useState(String(initial));
  const controlled = value !== undefined;
  const shown = controlled ? String(value) : replica;

  const handleChange = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => {
      setReplica(e.target.value);
      onChange?.(e);
    },
    [onChange],
  );

  return (
    <div
      className={cx(s.box, className)}
      data-value={`${shown}\n`}
      data-min={clampRows(minRows)}
      data-max={maxRows === undefined ? undefined : clampRows(maxRows)}
      data-mono={mono || undefined}
    >
      <textarea
        ref={ref}
        className={s.textarea}
        rows={clampRows(minRows)}
        value={value}
        defaultValue={defaultValue}
        onChange={handleChange}
        {...rest}
        {...wiring}
      />
    </div>
  );
});

/** "120 / 500". Put it in the `aside` of a <Field>. Turns red when the limit is passed. */
export function CharCount({ count, max }: { count: number; max: number }) {
  return (
    <span className={cx(s.count, "num")} data-over={count > max || undefined}>
      {t("ui.charCount", { count, max })}
    </span>
  );
}
