import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { LanguageSelect } from "../../ui/LanguageSelect.js";
import { TextInput } from "../../ui/TextInput.js";
import s from "./Dialogs.module.css";
import { LengthField, parseLength } from "./LengthField.js";
import { NotesField } from "./NotesField.js";

/** What the server did with the idea, so the dialog can say so. */
export type CreateOutcome = {
  kind: "new" | "refresh";
  title: string;
  /** The existing post a refresh is about, when the idea names it. */
  post: string | null;
  /** A new idea that still shows an overlap with a post that already ranks. */
  overlap: boolean;
};

export type CreateDialogProps = {
  open: boolean;
  lang: string;
  busy: boolean;
  outcome: CreateOutcome | null;
  onClose: () => void;
  onCreate: (v: {
    title: string;
    keyword: string;
    notes: string;
    targetWords: number | null;
    /** Empty: the site's language. */
    language: string;
  }) => void;
  onAnother: () => void;
};

/** Add an idea of your own. After the server answers, the same dialog shows what happened. */
export function CreateDialog({
  open,
  lang,
  busy,
  outcome,
  onClose,
  onCreate,
  onAnother,
}: CreateDialogProps) {
  const formId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [keyword, setKeyword] = useState("");
  const [notes, setNotes] = useState("");
  const [length, setLength] = useState("");
  const [lengthBad, setLengthBad] = useState(false);
  const [language, setLanguage] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && !outcome) {
      setTitle("");
      setKeyword("");
      setNotes("");
      setLength("");
      setLengthBad(false);
      setLanguage("");
      setError(null);
    }
  }, [open, outcome]);

  function submit() {
    if (title.trim().length < 3) {
      setError(t("ideas.edit.titleShort"));
      return;
    }
    const targetWords = parseLength(length);
    if (targetWords === undefined) {
      setLengthBad(true);
      return;
    }
    onCreate({
      title: title.trim(),
      keyword: keyword.trim(),
      notes: notes.trim(),
      targetWords,
      language,
    });
  }

  if (outcome) {
    return (
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (!o) onClose();
        }}
        size="sm"
        title={t("ideas.create.title")}
        footer={
          <>
            <Button onClick={onAnother}>{t("ideas.create.another")}</Button>
            <Button variant="primary" onClick={onClose}>
              {t("ideas.create.done")}
            </Button>
          </>
        }
      >
        {outcome.kind === "refresh" ? (
          <Banner tone="info" title={t("ideas.create.refreshTitle")}>
            <p>{t("ideas.create.refreshBody")}</p>
            {outcome.post && (
              <ContentScope lang={lang}>
                <strong>{outcome.post}</strong>
              </ContentScope>
            )}
          </Banner>
        ) : (
          <Banner
            tone={outcome.overlap ? "warning" : "success"}
            title={t("ideas.create.addedTitle")}
          >
            {outcome.overlap ? t("ideas.create.overlapNote") : t("ideas.create.addedBody")}
          </Banner>
        )}
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      busy={busy}
      initialFocus={titleRef}
      dismissOnBackdrop={false}
      title={t("ideas.create.title")}
      description={t("ideas.create.description")}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {t("ideas.create.submit")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={t("ideas.create.titleField")} required error={error ?? undefined}>
          <ContentScope lang={lang}>
            <TextInput
              ref={titleRef}
              value={title}
              maxLength={300}
              onChange={(e) => setTitle(e.target.value)}
            />
          </ContentScope>
        </Field>
        <Field label={t("ideas.create.keyword")} optional>
          <ContentScope lang={lang}>
            <TextInput
              value={keyword}
              maxLength={200}
              onChange={(e) => setKeyword(e.target.value)}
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
