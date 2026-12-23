import { type ReactNode, useState } from "react";
import { useUnsaved } from "../../hooks/useUnsaved.js";
import { t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { Field } from "../../ui/Field.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { TextInput } from "../../ui/TextInput.js";
import s from "./common.module.css";

export type SecretFieldProps = {
  label: string;
  help?: ReactNode;
  /** Whether a secret is stored. The value itself never reaches the browser. */
  present: boolean;
  /** "env": set in the server's environment. "saved": stored through this page. */
  source: "env" | "saved" | null;
  /** Extra non-secret detail, for example "ending 1a2b". */
  detail?: string | null;
  /** A stored secret that cannot be read (for example after APP_SECRET changed). */
  problem?: string | null;
  /** Read-only view for editors: shows the state, no controls. */
  readOnly?: boolean;
  /** Hides Remove (secrets set in the environment cannot be removed here either way). */
  canRemove?: boolean;
  /** Saves the typed value. Resolve true on success so the field clears the value. */
  onSave: (value: string) => Promise<boolean>;
  onRemove?: () => Promise<boolean>;
  /** Offered next to Save once `error` is set, for example to save a key that failed its test. */
  onSaveAnyway?: (value: string) => Promise<boolean>;
  removeTitle?: string;
  removeDescription?: string;
  error?: ReactNode;
  /** Controls to show next to Replace and Remove, such as "Test key". */
  extra?: ReactNode;
  /** The typed value is cleared on cancel and after a successful save. */
  placeholder?: string;
  /** Input type: "password" (default) hides the characters. */
  inputLabel?: string;
};

/**
 * One secret (API key, application password). The server never returns it, so the field shows
 * only whether one is set and where it comes from. The typed value lives in this component's
 * state until the save succeeds, is never prefilled, and is cleared at once afterwards.
 */
export function SecretField({
  label,
  help,
  present,
  source,
  detail,
  problem,
  readOnly = false,
  canRemove = true,
  onSave,
  onRemove,
  onSaveAnyway,
  removeTitle,
  removeDescription,
  error,
  extra,
  placeholder,
}: SecretFieldProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const showInput = !readOnly && (!present || editing);
  // A typed key is guarded like other input. It stays in this component's state only.
  useUnsaved(value.trim() !== "");

  async function save(force = false) {
    if (value.trim() === "") return;
    setBusy(true);
    const ok = await (force && onSaveAnyway ? onSaveAnyway(value) : onSave(value));
    setBusy(false);
    if (ok) {
      setValue("");
      setEditing(false);
    }
  }

  function cancel() {
    setValue("");
    setEditing(false);
  }

  return (
    <div className={s.secret}>
      {present && (
        <div className={s.secretRow}>
          <span className="visually-hidden">{label}: </span>
          <StatusDot tone={problem ? "danger" : "success"}>
            {problem
              ? t("settings.secret.unreadable")
              : source === "env"
                ? t("settings.secret.env")
                : t("settings.secret.saved")}
          </StatusDot>
          {detail && <span className={s.muted}>{detail}</span>}
          {!readOnly && !editing && (
            <>
              <Button size="sm" onClick={() => setEditing(true)}>
                {t("settings.secret.replace")}
              </Button>
              {canRemove && source !== "env" && onRemove && (
                <Button size="sm" variant="quiet" onClick={() => setConfirmRemove(true)}>
                  {t("settings.secret.remove")}
                </Button>
              )}
              {extra}
            </>
          )}
        </div>
      )}
      {problem && <p className={s.muted}>{problem}</p>}
      {present && source === "env" && !editing && (
        <p className={s.muted}>{t("settings.secret.envNote")}</p>
      )}
      {!present && readOnly && (
        <StatusDot tone="neutral" hollow>
          {t("settings.secret.none")}
        </StatusDot>
      )}
      {showInput && (
        <form
          className={s.form}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label={label} help={help} error={error}>
            <TextInput
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              data-1p-ignore
              data-lpignore="true"
              placeholder={placeholder}
              mono
            />
          </Field>
          <div className={s.actions}>
            <Button type="submit" variant="primary" loading={busy} disabled={value.trim() === ""}>
              {t("settings.secret.save")}
            </Button>
            {error && onSaveAnyway && (
              <Button onClick={() => void save(true)} disabled={busy || value.trim() === ""}>
                {t("settings.secret.saveAnyway")}
              </Button>
            )}
            {present && (
              <Button onClick={cancel} disabled={busy}>
                {t("common.cancel")}
              </Button>
            )}
          </div>
        </form>
      )}
      {onRemove && (
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          title={removeTitle ?? t("settings.secret.removeTitle", { name: label })}
          description={removeDescription ?? t("settings.secret.removeBody")}
          confirmLabel={t("settings.secret.remove")}
          danger
          onConfirm={async () => {
            const ok = await onRemove();
            if (!ok) throw new Error("remove failed");
          }}
        />
      )}
    </div>
  );
}
