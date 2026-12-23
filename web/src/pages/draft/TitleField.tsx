import { t } from "../../i18n/t.js";
import s from "./draft.module.css";

/**
 * The article title, edited in place. A textarea that grows with its text (no inline styles:
 * `field-sizing: content`, with a hidden replica in the same grid cell as the fallback).
 */
export function TitleField({
  value,
  readOnly,
  onChange,
  onEnter,
}: {
  value: string;
  readOnly: boolean;
  onChange: (v: string) => void;
  onEnter: () => void;
}) {
  const empty = value.trim() === "";
  return (
    <div className={s.title} data-value={`${value} `}>
      <textarea
        className={s.titleInput}
        aria-label={t("draft.title.label")}
        aria-invalid={!readOnly && empty ? true : undefined}
        placeholder={t("draft.title.placeholder")}
        rows={1}
        maxLength={300}
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value.replaceAll(/\s*\n\s*/g, " "))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter();
          }
        }}
      />
      {!readOnly && empty && <p className={s.titleError}>{t("draft.title.required")}</p>}
    </div>
  );
}
