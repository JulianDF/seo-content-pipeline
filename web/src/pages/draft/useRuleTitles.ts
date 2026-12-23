import { useMemo } from "react";
import { usePlaybook } from "../playbook/api.js";

/** Titles of the playbook rules by key. A key that is no longer active shows as itself. */
export function useRuleTitles(): (key: string) => string {
  const playbook = usePlaybook();
  const titles = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of playbook.data?.categories ?? []) {
      for (const r of c.rules) map.set(r.key, r.title);
    }
    return map;
  }, [playbook.data]);
  return (key) => titles.get(key) ?? key;
}
