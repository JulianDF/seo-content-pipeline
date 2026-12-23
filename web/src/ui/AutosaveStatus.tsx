import { useEffect, useState } from "react";
import type { Autosave } from "../hooks/useAutosave.js";
import { formatRelative, t } from "../i18n/t.js";
import s from "./AutosaveStatus.module.css";
import { Button } from "./Button.js";
import { StatusDot } from "./StatusDot.js";

/** The save state of a document, for the editor toolbar. Polite live region. */
export function AutosaveStatus({
  autosave,
}: {
  autosave: Pick<Autosave, "state" | "lastSavedAt" | "error" | "retry">;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  const { state, lastSavedAt, error, retry } = autosave;
  return (
    <span className={s.status} aria-live="polite">
      {state === "idle" && (
        <StatusDot tone="neutral" hollow>
          {t("autosave.idle")}
        </StatusDot>
      )}
      {state === "dirty" && (
        <StatusDot tone="warning" hollow>
          {t("autosave.dirty")}
        </StatusDot>
      )}
      {state === "saving" && (
        <StatusDot tone="accent" pulse>
          {t("autosave.saving")}
        </StatusDot>
      )}
      {state === "saved" && lastSavedAt && (
        <StatusDot tone="success">
          {t("autosave.saved", { time: formatRelative(lastSavedAt) })}
        </StatusDot>
      )}
      {state === "error" && (
        <>
          <StatusDot tone="danger">{t("autosave.error", { reason: error ?? "" })}</StatusDot>
          <Button size="sm" variant="quiet" onClick={retry}>
            {t("autosave.retry")}
          </Button>
        </>
      )}
    </span>
  );
}
