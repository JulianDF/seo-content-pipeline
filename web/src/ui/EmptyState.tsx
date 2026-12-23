import type { ReactNode } from "react";
import { cx } from "./cx.js";
import s from "./EmptyState.module.css";

export type EmptyStateProps = {
  title: string;
  /** One sentence. */
  children?: ReactNode;
  /** A lucide icon element. */
  icon?: ReactNode;
  /** One action, usually a Button. */
  action?: ReactNode;
  align?: "start" | "center";
  /** Heading level for the title. */
  as?: "h2" | "h3" | "h4" | "p";
  className?: string;
};

/** What to show when there is nothing yet: a title, one sentence and one action. */
export function EmptyState({
  title,
  children,
  icon,
  action,
  align = "start",
  as: Heading = "h3",
  className,
}: EmptyStateProps) {
  return (
    <div className={cx(s.empty, className)} data-align={align}>
      {icon && (
        <span className={s.icon} aria-hidden="true">
          {icon}
        </span>
      )}
      <Heading className={s.title}>{title}</Heading>
      {children && <p className={s.text}>{children}</p>}
      {action && <div className={s.action}>{action}</div>}
    </div>
  );
}
