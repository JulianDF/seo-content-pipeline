import { useCallback, useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";
const KEY = "scp.theme";
const listeners = new Set<() => void>();

function read(): ThemeChoice {
  const v = document.documentElement.dataset.theme;
  return v === "light" || v === "dark" ? v : "system";
}

/** The theme choice. "system" follows prefers-color-scheme. Stored in localStorage. */
export function useTheme(): [ThemeChoice, (next: ThemeChoice) => void] {
  const theme = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => "system" as const,
  );
  const set = useCallback((next: ThemeChoice) => {
    const root = document.documentElement;
    if (next === "system") delete root.dataset.theme;
    else root.dataset.theme = next;
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // Storage unavailable: the choice lasts for this page only.
    }
    for (const l of listeners) l();
  }, []);
  return [theme, set];
}
