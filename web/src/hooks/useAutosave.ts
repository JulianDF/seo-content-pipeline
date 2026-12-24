import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../api/errors.js";

export type AutosaveState = "idle" | "dirty" | "saving" | "saved" | "error";

export type AutosaveOptions<T> = {
  /** The current value. A change (by `isEqual`) marks it dirty and schedules a save. */
  value: T;
  /** Persists the value. Throw (or reject) on failure. */
  save: (value: T) => Promise<unknown>;
  /** Debounce in milliseconds after the last change. Default 1200. */
  delay?: number;
  /** Turn saving off, for example until the document has loaded. Default true. */
  enabled?: boolean;
  /**
   * Send nothing for now, but keep the changes: they stay dirty and are saved once this is false
   * again. `flush` resolves false while there are changes. Default false.
   */
  hold?: boolean;
  /** Default: strict equality, or JSON equality for objects. */
  isEqual?: (a: T, b: T) => boolean;
};

export type Autosave = {
  state: AutosaveState;
  /** True while there are changes not yet confirmed by the server. */
  dirty: boolean;
  lastSavedAt: Date | null;
  /** Readable message of the last failure. */
  error: string | null;
  /** Save now. Resolves true when everything is saved. */
  flush: () => Promise<boolean>;
  /** Try again after an error. */
  retry: () => void;
};

const RETRY_DELAYS = [2000, 5000, 15000];

function defaultEqual<T>(a: T, b: T): boolean {
  if (a === b) return true;
  if (typeof a === "object" && typeof b === "object")
    return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

/**
 * Debounced save with visible state. Saves after `delay` of quiet, flushes when the window
 * loses focus or the tab is hidden, retries failures three times (2 s, 5 s, 15 s) and then
 * stays in "error" until `retry()` or the next change. Pair it with `useLeaveGuard`:
 *
 *   const autosave = useAutosave({ value: draft, save: (v) => api.put(url, v, schema) });
 *   const leaveGuard = useLeaveGuard({ when: autosave.dirty, onBeforeLeave: autosave.flush });
 *   return <>{leaveGuard}<AutosaveStatus autosave={autosave} /></>;
 *
 * The first value passed is treated as already saved.
 */
export function useAutosave<T>({
  value,
  save,
  delay = 1200,
  enabled = true,
  hold = false,
  isEqual = defaultEqual,
}: AutosaveOptions<T>): Autosave {
  const [state, setState] = useState<AutosaveState>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saved = useRef<T>(value);
  const latest = useRef<T>(value);
  const saveRef = useRef(save);
  const equalRef = useRef(isEqual);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const attempts = useRef(0);
  saveRef.current = save;
  equalRef.current = isEqual;
  latest.current = value;
  const holdRef = useRef(hold);
  holdRef.current = hold;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    // Two callers may wait for the same save; only one of them may start the next.
    while (inFlight.current) await inFlight.current;
    const snapshot = latest.current;
    if (equalRef.current(snapshot, saved.current)) {
      setState((s) => (s === "dirty" || s === "error" ? "saved" : s));
      return true;
    }
    if (holdRef.current) {
      setState("dirty");
      return false;
    }
    setState("saving");
    const p = (async () => {
      try {
        await saveRef.current(snapshot);
        saved.current = snapshot;
        attempts.current = 0;
        setError(null);
        setLastSavedAt(new Date());
        const stillDirty = !equalRef.current(latest.current, snapshot);
        setState(stillDirty ? "dirty" : "saved");
        return !stillDirty;
      } catch (err) {
        setError(errorMessage(err));
        setState("error");
        const wait = RETRY_DELAYS[attempts.current];
        attempts.current += 1;
        // No retries behind the back of a page that was closed.
        if (wait !== undefined && mounted.current)
          timer.current = setTimeout(() => void run(), wait);
        return false;
      } finally {
        inFlight.current = null;
      }
    })();
    inFlight.current = p;
    const ok = await p;
    // A change arrived while saving: save it too.
    if (ok === false || equalRef.current(latest.current, saved.current)) return ok;
    return run();
  }, []);

  // Schedule a save after each change.
  useEffect(() => {
    if (!enabled) {
      saved.current = value;
      return;
    }
    if (equalRef.current(value, saved.current)) return;
    attempts.current = 0;
    setState((s) => (s === "saving" ? s : "dirty"));
    clearTimeout(timer.current);
    if (hold) return;
    timer.current = setTimeout(() => void run(), delay);
  }, [value, enabled, hold, delay, run]);

  // Flush when the user switches window or tab.
  useEffect(() => {
    if (!enabled) return;
    const onHide = () => {
      if (!equalRef.current(latest.current, saved.current)) void run();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onHide();
    };
    window.addEventListener("blur", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, run]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const retry = useCallback(() => {
    attempts.current = 0;
    void run();
  }, [run]);

  return {
    state,
    dirty: state === "dirty" || state === "saving" || state === "error",
    lastSavedAt,
    error,
    flush: run,
    retry,
  };
}
