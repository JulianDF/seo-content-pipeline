import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { LanguageSelect } from "../../ui/LanguageSelect.js";
import { Textarea } from "../../ui/Textarea.js";
import { TextInput } from "../../ui/TextInput.js";
import s from "./NewDraftDialog.module.css";

export type NewDraftDialogProps = {
  open: boolean;
  lang: string;
  busy: boolean;
  onClose: () => void;
  onCreate: (v: { title: string; keyword: string; angle: string; language: string }) => void;
};

/** Start writing without an idea: a title, an optional keyword and notes for the writer. */
export function NewDraftDialog({ open, lang, busy, onClose, onCreate }: NewDraftDialogProps) {
  const formId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [keyword, setKeyword] = useState("");
  const [angle, setAngle] = useState("");
  const [language, setLanguage] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle("");
      setKeyword("");
      setAngle("");
      setLanguage("");
      setError(null);
    }
  }, [open]);

  function submit() {
    if (title.trim() === "") {
      setError(t("drafts.create.titleShort"));
      return;
    }
    onCreate({ title: title.trim(), keyword: keyword.trim(), angle: angle.trim(), language });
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
      title={t("drafts.create.title")}
      description={t("drafts.create.description")}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {t("drafts.create.submit")}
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
        <Field label={t("drafts.create.titleField")} required error={error ?? undefined}>
          <ContentScope lang={lang}>
            <TextInput
              ref={titleRef}
              value={title}
              maxLength={300}
              onChange={(e) => setTitle(e.target.value)}
            />
          </ContentScope>
        </Field>
        <Field label={t("drafts.create.keyword")} optional>
          <ContentScope lang={lang}>
            <TextInput
              value={keyword}
              maxLength={200}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </ContentScope>
        </Field>
        <Field label={t("common.language")} help={t("common.language.help")} optional>
          <LanguageSelect value={language} onChange={setLanguage} />
        </Field>
        <Field label={t("drafts.create.angle")} help={t("drafts.create.angleHelp")} optional>
          <ContentScope lang={lang}>
            <Textarea
              minRows={4}
              maxLength={1000}
              value={angle}
              onChange={(e) => setAngle(e.target.value)}
            />
          </ContentScope>
        </Field>
      </form>
    </Dialog>
  );
}
