import { ChevronLeft, ChevronRight } from "lucide-react";
import { t } from "../i18n/t.js";
import { Button } from "./Button.js";
import { cx } from "./cx.js";
import s from "./Pagination.module.css";

export type PaginationProps = {
  /** Current page, starting at 1. */
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  total?: number;
  pageSize?: number;
  className?: string;
};

/** Previous and next with a "Page 2 of 9" status, and the item range when the total is known. */
export function Pagination({
  page,
  pageCount,
  onPageChange,
  total,
  pageSize,
  className,
}: PaginationProps) {
  const range =
    total !== undefined && pageSize !== undefined && total > 0
      ? t("pagination.range", {
          from: (page - 1) * pageSize + 1,
          to: Math.min(page * pageSize, total),
          total,
        })
      : null;
  return (
    <nav className={cx(s.nav, className)} aria-label={t("pagination.label")}>
      <p className={s.status} aria-live="polite">
        {range && <span className={s.range}>{range}</span>}
        <span>{t("pagination.status", { page, pages: pageCount })}</span>
      </p>
      <div className={s.buttons}>
        <Button
          variant="quiet"
          size="sm"
          icon={<ChevronLeft aria-hidden="true" />}
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          {t("pagination.previous")}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          iconEnd={<ChevronRight aria-hidden="true" />}
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
        >
          {t("pagination.next")}
        </Button>
      </div>
    </nav>
  );
}
