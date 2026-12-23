import { PanelRightClose } from "lucide-react";
import { type ReactNode, useId } from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import { IconButton } from "./IconButton.js";
import s from "./SidePanel.module.css";

export type EditorLayoutProps = {
  /** The reading column (usually a <ContentScope prose>). Centred, with the reading measure. */
  children: ReactNode;
  /** Content of the side panel: checks, comments, metadata. */
  panel: ReactNode;
  /** Accessible name of the panel landmark, for example "Checks and comments". */
  panelLabel: string;
  /**
   * On wide screens the panel is always shown unless this is false. On narrow screens it is a
   * sheet over the content, shown only while true. Toggle it with a button in the page header
   * and start it closed on narrow screens (for example with matchMedia("(max-width: 64rem)")).
   */
  panelOpen: boolean;
  onPanelOpenChange: (open: boolean) => void;
  /** Toolbar row above the reading column (formatting, autosave state). Sticky. */
  toolbar?: ReactNode;
  className?: string;
};

/** Full-bleed layout for the draft editor: a centred reading column and a side panel. */
export function EditorLayout({
  children,
  panel,
  panelLabel,
  panelOpen,
  onPanelOpenChange,
  toolbar,
  className,
}: EditorLayoutProps) {
  const panelId = useId();
  return (
    <div className={cx(s.frame, className)}>
      <div className={cx(s.layout, panelOpen ? s.open : s.closed)}>
        <div className={s.main}>
          {toolbar && <div className={s.toolbar}>{toolbar}</div>}
          <div className={s.column}>{children}</div>
        </div>
        <aside id={panelId} className={s.panel} aria-label={panelLabel}>
          <div className={s.panelHeader}>
            <IconButton
              label={t("common.hidePanel")}
              icon={<PanelRightClose />}
              size="sm"
              onClick={() => onPanelOpenChange(false)}
            />
          </div>
          <div className={s.panelBody}>{panel}</div>
        </aside>
      </div>
    </div>
  );
}

/** A titled group inside the side panel, separated by hairlines. */
export function PanelSection({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={s.section} aria-labelledby={id}>
      <div className={s.sectionHeader}>
        <h2 id={id} className={s.sectionTitle}>
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
