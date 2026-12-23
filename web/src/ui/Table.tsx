import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import { Skeleton } from "./Skeleton.js";
import s from "./Table.module.css";

export type TableColumn<T> = {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  sortable?: boolean;
  align?: "start" | "end";
  width?: "auto" | "min" | "wide";
  numeric?: boolean;
  /**
   * `low` columns leave the table when the table's own width is under 44rem (a container query,
   * not the viewport). Their content moves into an expandable detail row under each row, opened
   * with a button in the row. Default `high`: always a column.
   */
  priority?: "high" | "low";
};

export type TableSort = { key: string; direction: "asc" | "desc" };

export type TableProps<T> = {
  caption: string;
  hideCaption?: boolean;
  columns: ReadonlyArray<TableColumn<T>>;
  rows: ReadonlyArray<T>;
  getRowId: (row: T) => string;
  sort?: TableSort | null;
  onSortChange?: (sort: TableSort) => void;
  loading?: boolean;
  /** Shown in one full-width cell when there are no rows. */
  empty?: ReactNode;
  /** Cell at the end of each row, usually a Menu trigger IconButton. Receives the accessible label ("Actions for ..."). */
  rowActions?: (row: T, label: string) => ReactNode;
  /** Accessible name of a row, used to label its actions. */
  getRowLabel?: (row: T) => string;
  /** Makes the first column's content a button. */
  onRowClick?: (row: T) => void;
  density?: "compact" | "comfortable";
  className?: string;
};

const SKELETON_ROWS = ["a", "b", "c", "d", "e"];

function ariaSort(sort: TableSort | null | undefined, key: string) {
  if (!sort || sort.key !== key) return undefined;
  return sort.direction === "asc" ? "ascending" : "descending";
}

/** A typed data table with sortable headers, loading and empty states. */
export function Table<T>({
  caption,
  hideCaption = false,
  columns,
  rows,
  getRowId,
  sort,
  onSortChange,
  loading = false,
  empty,
  rowActions,
  getRowLabel,
  onRowClick,
  density = "comfortable",
  className,
}: TableProps<T>) {
  const lowColumns = columns.filter((c) => c.priority === "low");
  const collapsible = lowColumns.length > 0;
  const colCount = columns.length + (rowActions ? 1 : 0) + (collapsible ? 1 : 0);
  const idBase = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  function toggleRow(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function toggleSort(key: string) {
    const next: TableSort =
      sort?.key === key && sort.direction === "asc"
        ? { key, direction: "desc" }
        : { key, direction: "asc" };
    onSortChange?.(next);
  }

  return (
    <section
      className={cx(s.wrap, className)}
      data-density={density}
      // Keyboard users can scroll a wide table.
      // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be focusable
      tabIndex={0}
      aria-label={caption}
    >
      <table className={s.table} aria-busy={loading || undefined}>
        <caption className={cx(s.caption, hideCaption && "visually-hidden")}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((col) => {
              const sorted = sort?.key === col.key ? sort.direction : null;
              const Icon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
              return (
                <th
                  key={col.key}
                  scope="col"
                  className={cx(
                    s.th,
                    s[`w-${col.width ?? "auto"}`],
                    col.priority === "low" && s.low,
                  )}
                  data-align={col.align ?? (col.numeric ? "end" : "start")}
                  aria-sort={col.sortable ? (ariaSort(sort, col.key) ?? "none") : undefined}
                >
                  {col.sortable ? (
                    <button
                      type="button"
                      className={s.sortButton}
                      onClick={() => toggleSort(col.key)}
                      title={t("table.sortBy", { name: col.header })}
                    >
                      <span>{col.header}</span>
                      <Icon className={cx(s.sortIcon, !sorted && s.sortIdle)} aria-hidden="true" />
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
            {collapsible && (
              <th scope="col" className={cx(s.th, s["w-min"], s.toggleCell)}>
                <span className="visually-hidden">{t("table.details")}</span>
              </th>
            )}
            {rowActions && (
              <th scope="col" className={cx(s.th, s["w-min"])}>
                <span className="visually-hidden">{t("common.more")}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            SKELETON_ROWS.map((id) => (
              <tr key={id} className={s.row}>
                {columns.map((col) => (
                  <td key={col.key} className={cx(s.td, col.priority === "low" && s.low)}>
                    <Skeleton width="75" />
                  </td>
                ))}
                {collapsible && <td className={cx(s.td, s.toggleCell)} />}
                {rowActions && <td className={s.td} />}
              </tr>
            ))
          ) : rows.length === 0 ? (
            <tr>
              <td className={s.emptyCell} colSpan={colCount}>
                {empty}
              </td>
            </tr>
          ) : (
            rows.flatMap((row) => {
              const rowId = getRowId(row);
              const detailId = `${idBase}-${rowId}`;
              const expanded = open.has(rowId);
              const name = getRowLabel ? getRowLabel(row) : rowId;
              const main = (
                <tr key={rowId} className={cx(s.row, onRowClick && s.clickable)}>
                  {columns.map((col, i) => {
                    const content = col.cell(row);
                    return (
                      <td
                        key={col.key}
                        className={cx(s.td, col.numeric && "num", col.priority === "low" && s.low)}
                        data-align={col.align ?? (col.numeric ? "end" : "start")}
                      >
                        {onRowClick && i === 0 ? (
                          <button
                            type="button"
                            className={s.rowButton}
                            onClick={() => onRowClick(row)}
                          >
                            {content}
                          </button>
                        ) : (
                          content
                        )}
                      </td>
                    );
                  })}
                  {collapsible && (
                    <td className={cx(s.td, s.actions, s.toggleCell)} data-align="end">
                      <button
                        type="button"
                        className={s.expandButton}
                        aria-expanded={expanded}
                        aria-controls={detailId}
                        onClick={() => toggleRow(rowId)}
                      >
                        <ChevronDown className={s.expandIcon} aria-hidden="true" />
                        <span className="visually-hidden">
                          {t(expanded ? "table.hideDetails" : "table.showDetails", { name })}
                        </span>
                      </button>
                    </td>
                  )}
                  {rowActions && (
                    <td className={cx(s.td, s.actions)} data-align="end">
                      {rowActions(row, t("table.rowActions", { name }))}
                    </td>
                  )}
                </tr>
              );
              if (!collapsible) return [main];
              return [
                main,
                <tr
                  key={`${rowId}:detail`}
                  id={detailId}
                  className={s.detailRow}
                  hidden={!expanded}
                >
                  <td className={s.detailCell} colSpan={colCount}>
                    <dl className={s.detailList}>
                      {lowColumns.map((col) => (
                        <div key={col.key} className={s.detailItem}>
                          <dt>{col.header}</dt>
                          <dd>{col.cell(row)}</dd>
                        </div>
                      ))}
                    </dl>
                  </td>
                </tr>,
              ];
            })
          )}
        </tbody>
      </table>
      {loading && (
        <span className="visually-hidden" role="status">
          {t("table.loading")}
        </span>
      )}
    </section>
  );
}
