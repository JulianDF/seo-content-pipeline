import type { ReactNode } from "react";
import { useDocumentTitle } from "../hooks/useDocumentTitle.js";
import { cx } from "../ui/cx.js";
import s from "./Page.module.css";

export type PageProps = {
  /** Page title: shown as the h1 and in the browser tab. */
  title: string;
  /** Tab title when it should differ from the heading (for example an article title). */
  documentTitle?: string;
  /** One line under the title. */
  description?: ReactNode;
  /** The primary action (one primary Button) and any secondary ones, at the inline end. */
  actions?: ReactNode;
  /** Small line above the title: a back link or breadcrumb. */
  eyebrow?: ReactNode;
  /** Tabs or filters directly under the header, on the same hairline. */
  toolbar?: ReactNode;
  /**
   * "standard": centred column up to --size-page with page padding.
   * "wide": full width with page padding (tables with many columns).
   * "full": no header padding or width limit; the page lays out its own content (draft editor
   * with <EditorLayout>). The header is still rendered unless `hideHeader`.
   */
  layout?: "standard" | "wide" | "full";
  hideHeader?: boolean;
  className?: string;
  children: ReactNode;
};

/** Every page starts with this. It sets the document title and the page header. */
export function Page({
  title,
  documentTitle,
  description,
  actions,
  eyebrow,
  toolbar,
  layout = "standard",
  hideHeader = false,
  className,
  children,
}: PageProps) {
  useDocumentTitle(documentTitle ?? title);
  return (
    <div className={cx(s.page, s[layout], className)}>
      {hideHeader ? (
        <h1 className="visually-hidden">{title}</h1>
      ) : (
        <header className={s.header}>
          <div className={s.headerInner}>
            <div className={s.heading}>
              {eyebrow && <div className={s.eyebrow}>{eyebrow}</div>}
              <h1 className={s.title}>{title}</h1>
              {description && <p className={s.description}>{description}</p>}
            </div>
            {actions && <div className={s.actions}>{actions}</div>}
          </div>
          {toolbar && <div className={s.toolbar}>{toolbar}</div>}
        </header>
      )}
      <div className={s.body}>{children}</div>
    </div>
  );
}

/** A titled section inside a page, separated by generous space and a hairline. */
export function PageSection({
  title,
  description,
  actions,
  children,
  id,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className={s.section} aria-labelledby={id} id={id ? `${id}-section` : undefined}>
      <div className={s.sectionHeader}>
        <div>
          <h2 id={id} className={s.sectionTitle}>
            {title}
          </h2>
          {description && <p className={s.sectionDescription}>{description}</p>}
        </div>
        {actions && <div className={s.actions}>{actions}</div>}
      </div>
      {children}
    </section>
  );
}
