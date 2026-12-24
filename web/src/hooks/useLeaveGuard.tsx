import { type ReactNode, useEffect, useRef } from "react";
import { useBlocker } from "react-router-dom";
import { t } from "../i18n/t.js";
import { ConfirmDialog } from "../ui/ConfirmDialog.js";

export type LeaveGuardOptions = {
  /** Block while true (usually `autosave.dirty`). */
  when: boolean;
  /**
   * Tried first when the user navigates away inside the app, for example `autosave.flush`.
   * If it resolves true, navigation continues without asking.
   */
  onBeforeLeave?: () => Promise<boolean>;
};

/**
 * Blocks in-app route changes and tab close while there is unsaved work. Returns the confirm
 * dialog element: render it somewhere in the page.
 */
export function useLeaveGuard({ when, onBeforeLeave }: LeaveGuardOptions): ReactNode {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      when && currentLocation.pathname !== nextLocation.pathname,
  );
  const tried = useRef(false);
  // The person can answer the question while the save still runs; only the first one proceeds.
  const left = useRef(false);
  const leave = () => {
    if (left.current || blocker.state !== "blocked") return;
    left.current = true;
    blocker.proceed();
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  // Tab close, reload, external links: the browser shows its own prompt.
  useEffect(() => {
    if (!when) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [when]);

  // Try to save first; only ask when that fails.
  useEffect(() => {
    if (blocker.state !== "blocked") {
      tried.current = false;
      if (blocker.state === "unblocked") left.current = false;
      return;
    }
    if (tried.current || !onBeforeLeave) return;
    tried.current = true;
    void onBeforeLeave().then((ok) => {
      if (ok) leaveRef.current();
    });
  }, [blocker, onBeforeLeave]);

  const asking = blocker.state === "blocked" && (!onBeforeLeave || tried.current);
  return (
    <ConfirmDialog
      open={asking}
      onOpenChange={(open) => {
        if (!open && blocker.state === "blocked") blocker.reset();
      }}
      title={t("leave.title")}
      description={t("leave.body")}
      cancelLabel={t("leave.stay")}
      confirmLabel={t("leave.leave")}
      danger
      onConfirm={leave}
    />
  );
}
