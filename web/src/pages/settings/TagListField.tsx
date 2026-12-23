import { type KeyboardEvent, useState } from "react";
import { t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Tag } from "../../ui/Tag.js";
import { TextInput } from "../../ui/TextInput.js";
import s from "./common.module.css";

/** A list of short strings: type, press Enter or Add. Each item can be removed. */
export function TagListField({
  label,
  help,
  values,
  onChange,
  readOnly = false,
  max = 100,
  placeholder,
  emptyText,
}: {
  label: string;
  help?: string;
  values: string[];
  onChange: (next: string[]) => void;
  readOnly?: boolean;
  max?: number;
  placeholder?: string;
  emptyText?: string;
}) {
  const [draft, setDraft] = useState("");

  function add() {
    const parts = draft
      .split(/[,\n]/)
      .map((p) => p.trim())
      .filter((p) => p !== "" && p.length <= 200);
    if (parts.length === 0) return;
    const next = [...values];
    for (const p of parts) {
      if (!next.some((v) => v.toLowerCase() === p.toLowerCase()) && next.length < max) next.push(p);
    }
    onChange(next);
    setDraft("");
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  }

  return (
    <Field label={label} help={help}>
      <div className={s.tagList}>
        {values.length > 0 ? (
          <ul className={s.tags} aria-label={label}>
            {values.map((v) => (
              <li key={v}>
                <Tag
                  label={v}
                  {...(readOnly ? {} : { onRemove: () => onChange(values.filter((x) => x !== v)) })}
                >
                  {v}
                </Tag>
              </li>
            ))}
          </ul>
        ) : (
          emptyText && <p className={s.muted}>{emptyText}</p>
        )}
        {!readOnly && (
          <div className={s.tagAdd}>
            <TextInput
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              placeholder={placeholder}
              disabled={values.length >= max}
            />
            <Button onClick={add} disabled={draft.trim() === ""}>
              {t("settings.tags.add")}
            </Button>
          </div>
        )}
      </div>
    </Field>
  );
}
