import { useState } from "react";
import { t } from "../../../i18n/t.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { Field } from "../../../ui/Field.js";
import { Tag } from "../../../ui/Tag.js";
import { TextInput } from "../../../ui/TextInput.js";
import s from "./panel.module.css";

export type TermsFieldProps = {
  label: string;
  help: string;
  values: readonly string[];
  onChange: (values: string[]) => void;
  readOnly: boolean;
  /** Language of the terms, for `lang` and direction. */
  lang: string;
  /** Most terms the server accepts. */
  maxCount: number;
  /** Longest single term the server accepts. */
  maxLength: number;
};

/**
 * A short list of words or phrases: type one and press Enter or comma to add it, remove one
 * with its button. Used for secondary keywords, categories and tags.
 */
export function TermsField({
  label,
  help,
  values,
  onChange,
  readOnly,
  lang,
  maxCount,
  maxLength,
}: TermsFieldProps) {
  const [text, setText] = useState("");

  const add = (raw: string) => {
    const incoming = raw
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (incoming.length === 0) return;
    const next = [...values];
    for (const term of incoming) {
      const clipped = term.slice(0, maxLength);
      if (next.length >= maxCount) break;
      if (!next.some((v) => v.toLowerCase() === clipped.toLowerCase())) next.push(clipped);
    }
    setText("");
    if (next.length !== values.length) onChange(next);
  };

  return (
    <div className={s.stack}>
      <Field label={label} help={help}>
        <ContentScope lang={lang}>
          <TextInput
            value={text}
            readOnly={readOnly}
            maxLength={maxLength}
            placeholder={readOnly ? undefined : t("draft.details.termsPlaceholder")}
            onChange={(e) => {
              const v = e.target.value;
              if (v.includes(",")) add(v);
              else setText(v);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                // Enter adds the term; it must not submit or close anything around it.
                e.preventDefault();
                add(text);
              } else if (e.key === "Backspace" && text === "" && values.length > 0 && !readOnly) {
                onChange(values.slice(0, -1));
              }
            }}
            onBlur={() => add(text)}
          />
        </ContentScope>
      </Field>
      {values.length > 0 ? (
        <ContentScope lang={lang} className={s.tagRow}>
          {values.map((v) => (
            <Tag
              key={v}
              {...(readOnly ? {} : { onRemove: () => onChange(values.filter((x) => x !== v)) })}
            >
              {v}
            </Tag>
          ))}
        </ContentScope>
      ) : (
        <p className={s.muted}>{t("draft.details.none")}</p>
      )}
    </div>
  );
}
