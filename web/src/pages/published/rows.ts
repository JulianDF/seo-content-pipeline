import type { PageRow } from "./api.js";

/** The same rule the weekly refresh proposal uses, so "Slipping" and the proposals agree. */
export function isSlipping(p: PageRow): boolean {
  const lost = p.previous.clicks - p.clicks;
  return (
    p.confidence !== "low" &&
    p.change.clicks_rel !== null &&
    p.change.clicks_rel <= -0.3 &&
    lost >= 20
  );
}

const sorters: Record<string, (p: PageRow) => number | string> = {
  clicks: (p) => p.clicks,
  impressions: (p) => p.impressions,
  ctr: (p) => p.ctr,
  position: (p) => p.position ?? Number.POSITIVE_INFINITY,
  change: (p) => p.change.clicks_abs,
  title: (p) => p.title.toLowerCase(),
};

export type RowFilter = { q: string; slipping: boolean; sort: string; dir: "asc" | "desc" };

/**
 * The rows the table shows: filtered by title and by "Slipping", then sorted. An unknown sort
 * key sorts by clicks. Ties fall back to the post id, so the order never jumps between renders.
 */
export function filterAndSortRows(rows: readonly PageRow[], f: RowFilter): PageRow[] {
  const q = f.q.trim().toLowerCase();
  const out = rows.filter(
    (p) => (!q || p.title.toLowerCase().includes(q)) && (!f.slipping || isSlipping(p)),
  );
  const key = sorters[f.sort] ?? (sorters.clicks as (p: PageRow) => number | string);
  const sign = f.dir === "asc" ? 1 : -1;
  return [...out].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sign || (a.wp_post_id < b.wp_post_id ? -1 : 1);
  });
}
