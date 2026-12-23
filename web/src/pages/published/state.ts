import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";

export type Tab = "articles" | "experiments";

export type ListState = {
  tab: Tab;
  q: string;
  days: 28 | 90;
  sort: string;
  dir: "asc" | "desc";
  page: number;
  slipping: boolean;
  post: string | null;
  exp: string | null;
  baDate: string | null;
  baWindow: 14 | 28 | 56;
  set: (patch: Partial<Omit<ListState, "set">>, replace?: boolean) => void;
};

/** All page state lives in the query string, so any view can be linked and survives reload. */
export function useListState(): ListState {
  const [params, setParams] = useSearchParams();

  const set = useCallback(
    (patch: Partial<Omit<ListState, "set">>, replace = false) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const put = (k: string, v: string | null, dflt?: string) => {
            if (v === null || v === "" || v === dflt) next.delete(k);
            else next.set(k, v);
          };
          if ("tab" in patch) put("tab", patch.tab ?? null, "articles");
          if ("q" in patch) put("q", patch.q ?? null);
          if ("days" in patch)
            put("days", patch.days === undefined ? null : String(patch.days), "28");
          if ("sort" in patch) put("sort", patch.sort ?? null, "clicks");
          if ("dir" in patch) put("dir", patch.dir ?? null, "desc");
          if ("page" in patch)
            put("page", patch.page === undefined ? null : String(patch.page), "1");
          if ("slipping" in patch) put("slipping", patch.slipping ? "1" : null);
          if ("post" in patch) put("post", patch.post ?? null);
          if ("exp" in patch) put("exp", patch.exp ?? null);
          if ("baDate" in patch) put("ba", patch.baDate ?? null);
          if ("baWindow" in patch)
            put("bw", patch.baWindow === undefined ? null : String(patch.baWindow), "28");
          return next;
        },
        { replace },
      );
    },
    [setParams],
  );

  return useMemo(() => {
    const get = (k: string) => params.get(k);
    const pageNum = Number.parseInt(get("page") ?? "1", 10);
    const ba = get("ba");
    return {
      tab: get("tab") === "experiments" ? "experiments" : "articles",
      q: get("q") ?? "",
      days: get("days") === "90" ? 90 : 28,
      sort: get("sort") ?? "clicks",
      dir: get("dir") === "asc" ? "asc" : "desc",
      page: Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1,
      slipping: get("slipping") === "1",
      post: get("post"),
      exp: get("exp"),
      baDate: ba && /^\d{4}-\d{2}-\d{2}$/.test(ba) ? ba : null,
      baWindow: get("bw") === "14" ? 14 : get("bw") === "56" ? 56 : 28,
      set,
    } satisfies ListState;
  }, [params, set]);
}
