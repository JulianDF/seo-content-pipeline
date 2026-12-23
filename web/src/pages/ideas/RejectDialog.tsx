import { REJECT_REASONS, type RejectReason } from "@scp/shared/ideas";
import { useEffect, useId, useState } from "react";
import { type MessageKey, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Dialog } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { RadioGroup } from "../../ui/RadioGroup.js";
import { Textarea } from "../../ui/Textarea.js";
import s from "./Dialogs.module.css";

export type RejectDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How many ideas are rejected with this one reason. */
  count: number;
  busy: boolean;
  onConfirm: (reason: RejectReason, note: string) => void;
};

/**
 * One reason, required, from the server's list; a note is optional. The reasons are learning
 * data, so choosing is one click (or arrow keys) and confirming is Enter on the button.
 */
export function RejectDialog({ open, onOpenChange, count, busy, onConfirm }: RejectDialogProps) {
  const formId = useId();
  const [reason, setReason] = useState<RejectReason | null>(null);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (open) {
      setReason(null);
      setNote("");
      setMissing(false);
    }
  }, [open]);

  function submit() {
    if (!reason) {
      setMissing(true);
      return;
    }
    onConfirm(reason, note.trim());
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      busy={busy}
      title={count > 1 ? t("ideas.reject.titleMany", { count }) : t("ideas.reject.title")}
      description={t("ideas.reject.description")}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {count > 1 ? t("ideas.reject.confirmMany", { count }) : t("ideas.reject.confirm")}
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
        <RadioGroup
          name="reject-reason"
          legend={t("ideas.reject.reason")}
          orientation="horizontal"
          value={reason ?? ""}
          error={missing && !reason ? t("ideas.reject.required") : undefined}
          options={REJECT_REASONS.map((r) => ({
            value: r,
            label: t(`ideas.reason.${r}` as MessageKey),
          }))}
          onChange={(v) => {
            setReason(v as RejectReason);
            setMissing(false);
          }}
        />
        <Field label={t("ideas.reject.note")} help={t("ideas.reject.noteHelp")} optional>
          <Textarea
            minRows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}
