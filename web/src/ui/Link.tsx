import { ExternalLink } from "lucide-react";
import { type AnchorHTMLAttributes, forwardRef } from "react";
import { Link as RouterLink } from "react-router-dom";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import s from "./Link.module.css";

export type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  /** Internal path ("/articles") or, with `external`, a full URL. */
  to: string;
  /** Opens in a new tab with an icon and a note for screen readers. */
  external?: boolean;
  variant?: "default" | "quiet";
};

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { to, external = false, variant = "default", className, children, ...rest },
  ref,
) {
  const cls = cx(s.link, variant === "quiet" && s.quiet, className);
  if (external) {
    return (
      <a ref={ref} href={to} target="_blank" rel="noreferrer noopener" className={cls} {...rest}>
        {children}
        <ExternalLink className={s.icon} />
        <span className="visually-hidden"> {t("ui.opensInNewTab")}</span>
      </a>
    );
  }
  return (
    <RouterLink ref={ref} to={to} className={cls} {...rest}>
      {children}
    </RouterLink>
  );
});
