import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
} from "react";
import { useLeaveGuard } from "./useLeaveGuard.js";

type Report = (id: string, dirty: boolean) => void;

const UnsavedContext = createContext<Report | null>(null);

/**
 * One leave guard for every form below it. A router supports only one blocker at a time, so
 * forms that share a page report here instead of each calling `useLeaveGuard`.
 */
export function UnsavedProvider({ children }: { children: ReactNode }) {
  const [dirtyForms, setDirtyForms] = useState<ReadonlySet<string>>(new Set());
  const report = useCallback<Report>((id, dirty) => {
    setDirtyForms((current) => {
      if (current.has(id) === dirty) return current;
      const next = new Set(current);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const guard = useLeaveGuard({ when: dirtyForms.size > 0 });
  return (
    <UnsavedContext.Provider value={report}>
      {children}
      {guard}
    </UnsavedContext.Provider>
  );
}

/** Tells the page that this form holds unsaved input. Only the fact is shared, never values. */
export function useUnsaved(dirty: boolean): void {
  const report = useContext(UnsavedContext);
  if (!report) throw new Error("useUnsaved must be inside an UnsavedProvider");
  const id = useId();
  useEffect(() => {
    report(id, dirty);
  }, [report, id, dirty]);
  useEffect(() => () => report(id, false), [report, id]);
}
