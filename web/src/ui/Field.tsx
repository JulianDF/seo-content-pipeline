import { createContext, type ReactNode, useContext, useId } from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import s from "./Field.module.css";

type FieldContextValue = {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
};

const FieldContext = createContext<FieldContextValue | null>(null);

/**
 * Props a control spreads onto its input so the label, help and error are wired with aria.
 * Explicit props passed to the control win over the field's values.
 */
export function useFieldControl(props: {
  id?: string | undefined;
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling" | undefined;
  required?: boolean | undefined;
}) {
  const field = useContext(FieldContext);
  const describedBy =
    [field?.describedBy, props["aria-describedby"]].filter(Boolean).join(" ") || undefined;
  const invalid = props["aria-invalid"] ?? (field?.invalid ? true : undefined);
  return {
    id: props.id ?? field?.id,
    "aria-describedby": describedBy,
    "aria-invalid": invalid,
    required: props.required ?? (field?.required || undefined),
  };
}

export type FieldProps = {
  label: ReactNode;
  /** One sentence under the label explaining what the value is for. */
  help?: ReactNode;
  /** Error message. Turns the field invalid and is announced with the control. */
  error?: ReactNode;
  required?: boolean;
  /** Shows "(optional)" after the label. Use on forms where most fields are required. */
  optional?: boolean;
  /** Visually hide the label (it stays for screen readers). */
  hideLabel?: boolean;
  /** Extra content at the end of the label row, such as a character count. */
  aside?: ReactNode;
  id?: string;
  className?: string;
  children: ReactNode;
};

/** Label, help text and error around one control. Controls pick up the wiring from context. */
export function Field({
  label,
  help,
  error,
  required = false,
  optional = false,
  hideLabel = false,
  aside,
  id,
  className,
  children,
}: FieldProps) {
  const auto = useId();
  const controlId = id ?? `f${auto}`;
  const helpId = help ? `${controlId}-help` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [errorId, helpId].filter(Boolean).join(" ") || undefined;
  return (
    <FieldContext.Provider
      value={{ id: controlId, describedBy, invalid: Boolean(error), required }}
    >
      <div className={cx(s.field, error ? s.invalid : undefined, className)}>
        <div className={cx(s.labelRow, hideLabel && "visually-hidden")}>
          <label className={s.label} htmlFor={controlId}>
            {label}
            {optional && <span className={s.optional}> ({t("common.optional")})</span>}
          </label>
          {aside && <span className={s.aside}>{aside}</span>}
        </div>
        {help && (
          <p id={helpId} className={s.help}>
            {help}
          </p>
        )}
        {children}
        {error && (
          <p id={errorId} className={s.error}>
            {error}
          </p>
        )}
      </div>
    </FieldContext.Provider>
  );
}

/** Groups related controls (radio group, checkbox list) under a legend. */
export function Fieldset({
  legend,
  help,
  error,
  className,
  children,
}: {
  legend: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const auto = useId();
  const helpId = help ? `fs${auto}-help` : undefined;
  const errorId = error ? `fs${auto}-error` : undefined;
  return (
    <fieldset
      className={cx(s.fieldset, error ? s.invalid : undefined, className)}
      aria-describedby={[errorId, helpId].filter(Boolean).join(" ") || undefined}
    >
      <legend className={s.label}>{legend}</legend>
      {help && (
        <p id={helpId} className={s.help}>
          {help}
        </p>
      )}
      {children}
      {error && (
        <p id={errorId} className={s.error}>
          {error}
        </p>
      )}
    </fieldset>
  );
}
