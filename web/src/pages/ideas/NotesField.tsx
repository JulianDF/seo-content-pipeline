import { type MessageKey, t } from "../../i18n/t.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Field } from "../../ui/Field.js";
import { Textarea } from "../../ui/Textarea.js";
import s from "./Dialogs.module.css";

const PROMPTS: MessageKey[] = ["ideas.notes.tried", "ideas.notes.think", "ideas.notes.wrong"];

/** Notes for the writer, with three questions about what only this person can say. */
export function NotesField({
  value,
  lang,
  onChange,
}: {
  value: string;
  lang: string;
  onChange: (value: string) => void;
}) {
  const help = (
    <>
      {t("ideas.notes.help")}
      {PROMPTS.map((key) => (
        <span key={key} className={s.prompt}>
          {t(key)}
        </span>
      ))}
    </>
  );
  return (
    <Field label={t("ideas.notes.label")} help={help} optional>
      <ContentScope lang={lang}>
        <Textarea
          minRows={4}
          maxLength={2000}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </ContentScope>
    </Field>
  );
}
