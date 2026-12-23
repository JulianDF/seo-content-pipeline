import { TITLE_MAX, TITLE_MIN } from "@scp/shared/articles";
import type { IdeaView } from "@scp/shared/ideas";
import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { LanguageSelect } from "../../ui/LanguageSelect.js";
import { Textarea } from "../../ui/Textarea.js";
import { TextInput } from "../../ui/TextInput.js";
import s from "./Dialogs.module.css";
import { LengthField, parseLength } from "./LengthField.js";
import { NotesField } from "./NotesField.js";
import { startLength } from "./start.js";
import type { Typed } from "./WriteDialog.js";

export type EditValues = {
  title: string;
  target_keyword: string;
  secondary_keywords: string[];
  angle: string;
  /** Null clears the length. */
  target_words: number | null;
  /** Null clears the notes. */
  writer_notes: string | null;
  /** Null resets to the site's language. */
  language: string | null;
};

export type EditDialogProps = {
  idea: IdeaView | null;
  /** The length and notes already typed in the write window, when the edit was opened from it. */
  typed: Typed | null;
  lang: string;
  busy: boolean;
  onClose: () => void;
  /** Only the fields that changed. */
  onSave: (idea: IdeaView, changes: Partial<EditValues>, thenWrite: boolean) => void;
};

function parseList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Edit an open idea before it is written: title, keywords and the angle for the writer. */
export function EditDialog({ idea, typed, lang, busy, onClose, onSave }: EditDialogProps) {
  const formId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [keyword, setKeyword] = useState("");
  const [secondary, setSecondary] = useState("");
  const [angle, setAngle] = useState("");
  const [length, setLength] = useState("");
  const [lengthBad, setLengthBad] = useState(false);
  const [notes, setNotes] = useState("");
  const [language, setLanguage] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (idea) {
      setTitle(idea.title);
      setKeyword(idea.target_keyword);
      setSecondary(idea.secondary_keywords.join(", "));
      setAngle(idea.angle);
      setLength(typed?.length ?? String(idea.target_words ?? ""));
      setLengthBad(false);
      setNotes(typed?.notes ?? idea.writer_notes ?? "");
      setLanguage(idea.language ?? "");
      setError(null);
    }
  }, [idea, typed]);

  function submit(thenWrite: boolean) {
    if (!idea) return;
    if (title.trim().length < TITLE_MIN) {
      setError(t("ideas.edit.titleShort"));
      return;
    }
    const changes: Partial<EditValues> = {};
    if (title.trim() !== idea.title) changes.title = title.trim();
    if (keyword.trim() !== idea.target_keyword && keyword.trim() !== "")
      changes.target_keyword = keyword.trim();
    const list = parseList(secondary);
    if (list.join("\u0000") !== idea.secondary_keywords.join("\u0000"))
      changes.secondary_keywords = list;
    if (angle.trim() !== idea.angle) changes.angle = angle.trim();
    const targetWords = parseLength(length);
    if (targetWords === undefined) {
      setLengthBad(true);
      return;
    }
    if (targetWords !== idea.target_words) changes.target_words = targetWords;
    const writerNotes = notes.trim() === "" ? null : notes.trim();
    if (writerNotes !== (idea.writer_notes ?? null)) changes.writer_notes = writerNotes;
    // Only sent when it changed.
    if (language !== (idea.language ?? "")) changes.language = language === "" ? null : language;
    onSave(idea, changes, thenWrite);
  }

  // A length the write window only showed (the default) is not something the person typed.
  const dirty =
    idea !== null &&
    (title !== idea.title ||
      keyword !== idea.target_keyword ||
      secondary !== idea.secondary_keywords.join(", ") ||
      angle !== idea.angle ||
      (length !== String(idea.target_words ?? "") &&
        !(typed !== null && length === startLength(idea))) ||
      notes !== (idea.writer_notes ?? "") ||
      language !== (idea.language ?? ""));

  return (
    <Dialog
      dirty={dirty}
      open={idea !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      busy={busy}
      initialFocus={titleRef}
      dismissOnBackdrop={false}
      title={t("ideas.edit.title")}
      description={t("ideas.edit.description")}
      footer={
        <>
          <DialogCancel>{t("common.cancel")}</DialogCancel>
          <Button type="submit" form={formId} disabled={busy}>
            {t("ideas.edit.save")}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => submit(true)}>
            {t("ideas.edit.saveAndWrite")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
      >
        <Field label={t("ideas.edit.titleField")} required error={error ?? undefined}>
          <ContentScope lang={lang}>
            <TextInput
              ref={titleRef}
              value={title}
              maxLength={TITLE_MAX}
              onChange={(e) => setTitle(e.target.value)}
            />
          </ContentScope>
        </Field>
        <Field label={t("ideas.edit.keyword")}>
          <ContentScope lang={lang}>
            <TextInput
              value={keyword}
              maxLength={200}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </ContentScope>
        </Field>
        <Field label={t("ideas.edit.secondary")} help={t("ideas.edit.secondaryHelp")} optional>
          <ContentScope lang={lang}>
            <TextInput value={secondary} onChange={(e) => setSecondary(e.target.value)} />
          </ContentScope>
        </Field>
        <Field label={t("ideas.edit.angle")} help={t("ideas.edit.angleHelp")} optional>
          <ContentScope lang={lang}>
            <Textarea
              minRows={3}
              maxLength={2000}
              value={angle}
              onChange={(e) => setAngle(e.target.value)}
            />
          </ContentScope>
        </Field>
        <LengthField
          value={length}
          invalid={lengthBad}
          onChange={(v) => {
            setLength(v);
            setLengthBad(false);
          }}
        />
        <Field label={t("common.language")} help={t("common.language.help")} optional>
          <LanguageSelect value={language} onChange={setLanguage} />
        </Field>
        <NotesField value={notes} lang={lang} onChange={setNotes} />
      </form>
    </Dialog>
  );
}
