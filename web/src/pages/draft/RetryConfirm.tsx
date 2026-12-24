import { t } from "../../i18n/t.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";

/** Asks before the writer replaces a person's edits. Used by the draft and the drafts list. */
export function RetryConfirm({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("draft.retry.confirmTitle")}
      description={t("draft.retry.confirmBody")}
      confirmLabel={t("draft.retry.confirm")}
      danger
      onConfirm={onConfirm}
    />
  );
}
