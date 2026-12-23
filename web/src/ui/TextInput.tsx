import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";
import { cx } from "./cx.js";
import { useFieldControl } from "./Field.js";
import s from "./TextInput.module.css";

export type TextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "prefix"> & {
  size?: "sm" | "md";
  /** Short non-interactive text or icon inside the start of the box, such as "https://". */
  prefix?: ReactNode;
  /** Content inside the end of the box, such as a unit or an IconButton. */
  suffix?: ReactNode;
  /** Monospace text, for ids, keys and URLs. */
  mono?: boolean;
};

/** Single-line text input. Put it inside <Field> for its label, help and error. */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { size = "md", prefix, suffix, mono, className, type = "text", ...rest },
  ref,
) {
  const wiring = useFieldControl(rest);
  return (
    <div className={cx(s.box, s[size], className)} data-mono={mono || undefined}>
      {prefix && <span className={s.affix}>{prefix}</span>}
      <input ref={ref} type={type} className={s.input} {...rest} {...wiring} />
      {suffix && <span className={s.affix}>{suffix}</span>}
    </div>
  );
});
