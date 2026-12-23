import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "./cx.js";
import s from "./List.module.css";

export type ListProps = {
  "aria-label": string;
  children: ReactNode;
  className?: string;
};

/** A dense list of rows separated by hairlines. */
export function List({ children, className, ...rest }: ListProps) {
  return (
    // biome-ignore lint/a11y/noRedundantRoles: keeps list semantics when list-style is removed
    <ul className={cx(s.list, className)} role="list" aria-label={rest["aria-label"]}>
      {children}
    </ul>
  );
}

export type ListItemProps = {
  title: ReactNode;
  description?: ReactNode;
  /** Right-aligned small muted text such as a date or count. */
  meta?: ReactNode;
  /** Before the title, such as a StatusDot or icon. */
  leading?: ReactNode;
  /** Controls at the row end. They stay clickable above the stretched title link. */
  trailing?: ReactNode;
  /** Internal route. */
  href?: string;
  onClick?: () => void;
  selected?: boolean;
  className?: string;
};

/** One row of a List. The title is the interactive element when href or onClick is set. */
export function ListItem({
  title,
  description,
  meta,
  leading,
  trailing,
  href,
  onClick,
  selected = false,
  className,
}: ListItemProps) {
  const current = selected ? "true" : undefined;
  let heading: ReactNode = title;
  if (href) {
    heading = (
      <Link to={href} className={s.titleAction} aria-current={current}>
        {title}
      </Link>
    );
  } else if (onClick) {
    heading = (
      <button type="button" className={s.titleAction} onClick={onClick} aria-current={current}>
        {title}
      </button>
    );
  }
  return (
    <li
      className={cx(s.item, (href || onClick) && s.interactive, className)}
      data-selected={selected || undefined}
    >
      {leading && <span className={s.leading}>{leading}</span>}
      <div className={s.main}>
        <div className={s.title}>{heading}</div>
        {description && <div className={s.description}>{description}</div>}
      </div>
      {meta && <span className={s.meta}>{meta}</span>}
      {trailing && <span className={s.trailing}>{trailing}</span>}
    </li>
  );
}
