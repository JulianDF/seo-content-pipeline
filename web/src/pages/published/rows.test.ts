import { describe, expect, it } from "vitest";
import type { PageRow } from "./api.js";
import { filterAndSortRows } from "./rows.js";

function row(id: string, over: Partial<PageRow> & { lost?: number; rel?: number | null }): PageRow {
  const clicks = over.clicks ?? 100;
  const lost = over.lost ?? 0;
  return {
    wp_post_id: id,
    title: over.title ?? `Post ${id}`,
    url: `https://example.com/${id}`,
    published_at: null,
    article_id: null,
    playbook_version: null,
    length_band: null,
    clicks,
    impressions: over.impressions ?? 1000,
    ctr: over.ctr ?? 0.1,
    position: over.position === undefined ? 5 : over.position,
    previous: { clicks: clicks + lost, impressions: 1000, ctr: 0.1, position: 5 },
    change: {
      clicks_abs: -lost,
      clicks_rel: over.rel === undefined ? (lost === 0 ? 0 : -lost / (clicks + lost)) : over.rel,
      impressions_abs: 0,
      impressions_rel: 0,
      position_abs: 0,
    },
    confidence: over.confidence ?? "high",
    declining: over.declining ?? false,
    days_with_data: 28,
  } as PageRow;
}

describe("filterAndSortRows", () => {
  const rows = [
    row("1", { title: "Zebra care", clicks: 10 }),
    row("2", { title: "apple pruning", clicks: 300 }),
    row("3", { title: "Mulch basics", clicks: 40, lost: 60, position: null, declining: true }),
  ];
  const f = { q: "", slipping: false, sort: "clicks", dir: "desc" as const };

  it("sorts by clicks, and by a text key without regard to case", () => {
    expect(filterAndSortRows(rows, f).map((r) => r.wp_post_id)).toEqual(["2", "3", "1"]);
    expect(
      filterAndSortRows(rows, { ...f, sort: "title", dir: "asc" }).map((r) => r.title),
    ).toEqual(["apple pruning", "Mulch basics", "Zebra care"]);
  });

  it("puts a missing position last when sorting ascending", () => {
    const ids = filterAndSortRows(rows, { ...f, sort: "position", dir: "asc" }).map(
      (r) => r.wp_post_id,
    );
    expect(ids.at(-1)).toBe("3");
  });

  it("filters by title text and by what the server calls declining", () => {
    expect(filterAndSortRows(rows, { ...f, q: " PRUN " }).map((r) => r.wp_post_id)).toEqual(["2"]);
    expect(filterAndSortRows(rows, { ...f, slipping: true }).map((r) => r.wp_post_id)).toEqual([
      "3",
    ]);
  });

  it("falls back to clicks for an unknown sort key and breaks ties by id", () => {
    expect(filterAndSortRows(rows, { ...f, sort: "nope" }).map((r) => r.wp_post_id)).toEqual([
      "2",
      "3",
      "1",
    ]);
    const tied = [row("b", { clicks: 5 }), row("a", { clicks: 5 })];
    expect(filterAndSortRows(tied, f).map((r) => r.wp_post_id)).toEqual(["a", "b"]);
  });
});
