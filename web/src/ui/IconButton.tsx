import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import { cx } from "./cx.js";
import s from "./IconButton.module.css";

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> & {
  /** Required accessible name. Also shown as the native tooltip unless `title` is set. */
  label: string;
  icon: ReactNode;
  size?: "sm" | "md";
  variant?: "quiet" | "secondary";
  type?: "button" | "submit";
  /** Makes it a toggle: sets aria-pressed and the pressed look. Leave out for a plain button. */
  pressed?: boolean;
};

/** A square button with only an icon. Always has an accessible label. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    icon,
    size = "md",
    variant = "quiet",
    type = "button",
    pressed,
    className,
    title,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      data-pressed={pressed || undefined}
      className={cx(s.iconButton, s[size], s[variant], className)}
      {...rest}
    >
      {icon}
    </button>
  );
});
