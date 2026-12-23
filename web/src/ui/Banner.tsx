import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "../i18n/t.js";
import s from "./Banner.module.css";
import { cx } from "./cx.js";
import { IconButton } from "./IconButton.js";

export type BannerTone = "info" | "warning" | "danger" | "success";

export type BannerProps = {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  /** Usually a small Button. */
  action?: ReactNode;
  onDismiss?: () => void;
  /** Warning and danger banners use role="alert" only when urgent; otherwise role="status". */
  urgent?: boolean;
  className?: string;
};

const icons = {
  info: Info,
  warning: AlertTriangle,
  danger: AlertCircle,
  success: CheckCircle2,
} as const;

/** A page-level message with a tone, optional action and optional dismiss. */
export function Banner({
  tone = "info",
  title,
  children,
  action,
  onDismiss,
  urgent = false,
  className,
}: BannerProps) {
  const Icon = icons[tone];
  const role = urgent && (tone === "warning" || tone === "danger") ? "alert" : "status";
  return (
    <div className={cx(s.banner, className)} data-tone={tone} role={role}>
      <Icon className={s.icon} aria-hidden="true" />
      <div className={s.body}>
        {title && <p className={s.title}>{title}</p>}
        {children && <div className={s.text}>{children}</div>}
        {action && <div className={s.action}>{action}</div>}
      </div>
      {onDismiss && (
        <IconButton
          size="sm"
          label={t("common.dismiss")}
          icon={<X aria-hidden="true" />}
          onClick={onDismiss}
          className={s.dismiss}
        />
      )}
    </div>
  );
}
