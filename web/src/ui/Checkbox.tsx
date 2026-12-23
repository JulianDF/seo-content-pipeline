import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import s from "./Checkbox.module.css";
import { cx } from "./cx.js";
import { useFieldControl } from "./Field.js";

export type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children"> & {
  children: ReactNode;
  /** Second line under the label. */
  description?: ReactNode;
  /** Shows the mixed state (a "select all" over a partly selected list). */
  indeterminate?: boolean;
};

/** Native checkbox, restyled. Works inside <Fieldset> or on its own. */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { children, description, indeterminate = false, className, ...rest },
  ref,
) {
  const inner = useRef<HTMLInputElement | null>(null);
  const auto = useId();
  const descId = description ? `${auto}-desc` : undefined;
  const wiring = useFieldControl({
    ...rest,
    "aria-describedby": [descId, rest["aria-describedby"]].filter(Boolean).join(" ") || undefined,
  });
  useEffect(() => {
    if (inner.current) inner.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <label className={cx(s.root, className)}>
      <input
        {...rest}
        {...wiring}
        ref={(node) => {
          inner.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        type="checkbox"
        className={s.input}
      />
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
