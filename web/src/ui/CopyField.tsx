import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n/t.js";
import s from "./CopyField.module.css";
import { cx } from "./cx.js";
import { Field } from "./Field.js";
import { IconButton } from "./IconButton.js";
import { TextInput } from "./TextInput.js";

export type CopyFieldProps = {
  value: string;
  label?: string;
  help?: string;
  /** Accessible name when no visible label is given. */
  "aria-label"?: string;
  className?: string;
};

type CopyState = "idle" | "copied" | "failed";

/** A read-only mono value with a copy button. */
export function CopyField({ value, label, help, className, ...rest }: CopyFieldProps) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  const input = (
    <TextInput
      readOnly
      mono
      value={value}
      aria-label={label ? undefined : rest["aria-label"]}
      onFocus={(e) => e.currentTarget.select()}
      suffix={
        <IconButton
          size="sm"
          label={state === "copied" ? t("common.copied") : t("common.copy")}
          icon={state === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          onClick={copy}
        />
      }
    />
  );

  return (
    <div className={cx(s.root, className)}>
      {label ? (
        <Field label={label} help={help}>
          {input}
        </Field>
      ) : (
        input
      )}
      {state === "failed" && <p className={s.failed}>{t("common.copyFailed")}</p>}
      <span className="visually-hidden" role="status" aria-live="polite">
        {state === "copied" ? t("common.copied") : state === "failed" ? t("common.copyFailed") : ""}
      </span>
    </div>
  );
}
