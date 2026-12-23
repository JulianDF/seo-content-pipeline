import type { IdeaView } from "@scp/shared/ideas";
import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import s from "./Dialogs.module.css";
import type { EditValues } from "./EditDialog.js";
import { LengthField, parseLength } from "./LengthField.js";
import { NotesField } from "./NotesField.js";
import { startLength, startValues } from "./start.js";

/** The length and notes as typed, so that switching to the full edit loses nothing. */
export type Typed = { length: string; notes: string };

/** The last step before an idea is written: its length and notes, ready to start as they are. */
export function WriteDialog({
  idea,
  lang,
  busy,
  onClose,
  onStart,
  onEdit,
}: {
  idea: IdeaView | null;
  lang: string;
  busy: boolean;
  onClose: () => void;
  onStart: (idea: IdeaView, changes: Partial<EditValues>) => void;
  onEdit: (idea: IdeaView, typed: Typed) => void;
}) {
  const formId = useId();
  const startRef = useRef<HTMLButtonElement>(null);
  const [length, setLength] = useState("");
  const [lengthBad, setLengthBad] = useState(false);
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (idea) {
      setLength(startLength(idea));
      setLengthBad(false);
      setNotes(idea.writer_notes ?? "");
    }
  }, [idea]);

  function submit() {
    if (!idea || busy) return;
    const words = parseLength(length);
    if (words === undefined) {
      setLengthBad(true);
      return;
    }
    onStart(idea, startValues(idea, words, notes));
  }

  return (
    <Dialog
      open={idea !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      busy={busy}
      dirty={idea !== null && (length !== startLength(idea) || notes !== (idea.writer_notes ?? ""))}
      initialFocus={startRef}
      dismissOnBackdrop={false}
      title={t("ideas.start.title")}
      description={
        <bdi lang={lang} dir="auto">
          {idea?.title}
        </bdi>
      }
      footer={
        <>
          <DialogCancel>{t("common.cancel")}</DialogCancel>
          <Button ref={startRef} type="submit" form={formId} variant="primary" loading={busy}>
            {t("ideas.start.submit")}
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
        <LengthField
          value={length}
          invalid={lengthBad}
          onChange={(v) => {
            setLength(v);
            setLengthBad(false);
          }}
        />
        <NotesField value={notes} lang={lang} onChange={setNotes} />
        <p>
          <Button
            variant="link"
            disabled={busy}
            onClick={() => {
              if (idea) onEdit(idea, { length, notes });
            }}
          >
            {t("ideas.start.edit")}
          </Button>
        </p>
      </form>
    </Dialog>
  );
}
