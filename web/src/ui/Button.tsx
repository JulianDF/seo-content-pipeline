import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import s from "./Button.module.css";
import { cx } from "./cx.js";
import { Spinner } from "./Spinner.js";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger" | "link";
export type ButtonSize = "sm" | "md" | "lg";

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, keeps the width and blocks clicks. The label stays readable. */
  loading?: boolean;
  /** Icon before the label (a lucide icon element). */
  icon?: ReactNode;
  /** Icon after the label. */
  iconEnd?: ReactNode;
  type?: "button" | "submit" | "reset";
};

/**
 * One primary button per view. Secondary for the other actions, quiet for low-emphasis
 * actions in rows and toolbars, danger only for destructive confirmation, link for an action
 * that reads as a link in running text (it is still a button: it does something, not goes somewhere).
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    icon,
    iconEnd,
    type = "button",
    className,
    children,
    disabled,
    onClick,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(s.button, s[variant], s[size], loading && s.loading, className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {loading ? <Spinner size="sm" label={null} /> : icon}
      {children !== undefined && <span className={s.label}>{children}</span>}
      {iconEnd}
    </button>
  );
});
