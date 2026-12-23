import { ChevronDown } from "lucide-react";
import { forwardRef, type SelectHTMLAttributes } from "react";
import { cx } from "./cx.js";
import { useFieldControl } from "./Field.js";
import s from "./Select.module.css";

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & {
  size?: "sm" | "md";
};

/** Native select styled like a text box. Pass <option> and <optgroup> as children. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { size = "md", className, children, ...rest },
  ref,
) {
  const wiring = useFieldControl(rest);
  return (
    <div className={cx(s.box, s[size], className)}>
      <select ref={ref} className={s.select} {...rest} {...wiring}>
        {children}
      </select>
      <ChevronDown className={s.chevron} />
    </div>
  );
});
