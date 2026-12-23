import { forwardRef, type InputHTMLAttributes, type ReactNode, useId } from "react";
import { cx } from "./cx.js";
import { useFieldControl } from "./Field.js";
import s from "./Switch.module.css";

export type SwitchProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "role" | "children"
> & {
  children: ReactNode;
  /** Second line under the label. */
  description?: ReactNode;
};

/** On/off setting that takes effect at once. Native checkbox with role="switch". */
export const Switch = forwardRef<HTMLInputElement, SwitchProps>(function Switch(
  { children, description, className, ...rest },
  ref,
) {
  const auto = useId();
  const descId = description ? `${auto}-desc` : undefined;
  const wiring = useFieldControl({
    ...rest,
    "aria-describedby": [descId, rest["aria-describedby"]].filter(Boolean).join(" ") || undefined,
  });
  return (
    <label className={cx(s.root, className)}>
      {/* biome-ignore lint/a11y/useAriaPropsForRole: a native checkbox exposes its checked state */}
      <input {...rest} {...wiring} ref={ref} type="checkbox" role="switch" className={s.input} />
      <span className={s.text}>
        <span className={s.label}>{children}</span>
        {description && (
          <span id={descId} className={s.description}>
            {description}
          </span>
        )}
      </span>
    </label>
  );
});
