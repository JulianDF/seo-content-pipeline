import { type ChangeEvent, type ReactNode, useId } from "react";
import { cx } from "./cx.js";
import { Fieldset } from "./Field.js";
import s from "./RadioGroup.module.css";

export type RadioOption = {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
};

export type RadioGroupProps = {
  name: string;
  legend: ReactNode;
  options: RadioOption[];
  /** Controlled value. Omit for an uncontrolled group and use `defaultValue`. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  orientation?: "vertical" | "horizontal";
  help?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  className?: string;
};

/** Native radios inside a <Fieldset>. Arrow keys move between options as the browser does. */
export function RadioGroup({
  name,
  legend,
  options,
  value,
  defaultValue,
  onChange,
  orientation = "vertical",
  help,
  error,
  disabled,
  className,
}: RadioGroupProps) {
  const auto = useId();
  return (
    <Fieldset legend={legend} help={help} error={error} className={className}>
      <div className={cx(s.list, orientation === "horizontal" && s.horizontal)}>
        {options.map((o) => {
          const descId = o.description ? `${auto}-${o.value}-desc` : undefined;
          return (
            <label key={o.value} className={s.item}>
              <input
                className={s.input}
                type="radio"
                name={name}
                value={o.value}
                disabled={disabled || o.disabled}
                aria-describedby={descId}
                aria-invalid={error ? true : undefined}
                {...(value !== undefined
                  ? { checked: value === o.value }
                  : defaultValue !== undefined
                    ? { defaultChecked: defaultValue === o.value }
                    : {})}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  if (e.target.checked) onChange?.(o.value);
                }}
              />
              <span className={s.text}>
                <span className={s.label}>{o.label}</span>
                {o.description && (
                  <span id={descId} className={s.description}>
                    {o.description}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </Fieldset>
  );
}
