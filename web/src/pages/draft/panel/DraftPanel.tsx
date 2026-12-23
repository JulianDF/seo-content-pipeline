import { ArrowLeft } from "lucide-react";
import { useEffect, useRef } from "react";
import { type MessageKey, t } from "../../../i18n/t.js";
import { Button } from "../../../ui/Button.js";
import { Tab, TabList, TabPanel, Tabs } from "../../../ui/Tabs.js";
import { useDraft } from "../context.js";
import type { MainTab, PanelTab } from "../Session.js";
import { DetailsTab } from "./DetailsTab.js";
import { HistoryTab } from "./HistoryTab.js";
import { ImagesTab } from "./ImagesTab.js";
import s from "./panel.module.css";
import { ReviewTab } from "./ReviewTab.js";
import { RewriteTab } from "./RewriteTab.js";

/** The side panel: four tabs about the open article, and the history view over them. */
export function DraftPanel({
  tab,
  mainTab,
  onTabChange,
}: {
  tab: PanelTab;
  /** The tab "Back" returns to from the history. */
  mainTab: MainTab;
  onTabChange: (t: PanelTab) => void;
}) {
  const { detail } = useDraft();
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef(tab);
  // The control that opened or closed the history is gone from the panel: move focus along.
  useEffect(() => {
    const from = previous.current;
    previous.current = tab;
    if (from === tab) return;
    if (tab === "history")
      root.current?.querySelector<HTMLElement>("[data-history-back] button")?.focus();
    else if (from === "history" && document.activeElement === document.body)
      root.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus();
  }, [tab]);
  // Once opened, the Images tab stays mounted: an accepted image proposal is placed only after
  // the library has described it, and unmounting would drop that step.
  const imagesOpened = useRef(false);
  if (tab === "images") imagesOpened.current = true;
  const openReview =
    detail.editorial_report?.blocking.filter((b) => b.status === "open").length ?? 0;
  const pending = detail.suggestions.length;
  const openComments = detail.comments.filter((c) => c.status === "open").length;

  return (
    <Tabs
      ref={root}
      value={tab}
      onValueChange={(v) => onTabChange(v as PanelTab)}
      className={s.tabs}
      activationMode="manual"
    >
      {tab === "history" ? (
        <div className={s.historyHead} data-history-back>
          <Button
            size="sm"
            variant="quiet"
            icon={<ArrowLeft aria-hidden="true" />}
            onClick={() => onTabChange(mainTab)}
          >
            {t("draft.history.back", { tab: t(`draft.tab.${mainTab}` as MessageKey) })}
          </Button>
          <h2 className={s.groupTitle}>{t("draft.tab.history")}</h2>
        </div>
      ) : (
        <TabList aria-label={t("draft.panel.label")} className={s.tabList}>
          <Tab value="review" count={openReview > 0 ? openReview : undefined}>
            {t("draft.tab.review")}
          </Tab>
          <Tab
            value="rewrite"
            count={pending + openComments > 0 ? pending + openComments : undefined}
          >
            {t("draft.tab.rewrite")}
          </Tab>
          <Tab value="images">{t("draft.tab.images")}</Tab>
          <Tab value="details">{t("draft.tab.details")}</Tab>
        </TabList>
      )}
      <TabPanel value="review" className={s.tabPanel}>
        <ReviewTab />
      </TabPanel>
      <TabPanel value="rewrite" className={s.tabPanel}>
        <RewriteTab />
      </TabPanel>
      <TabPanel
        value="images"
        className={s.tabPanel}
        forceMount={imagesOpened.current ? true : undefined}
        hidden={tab !== "images"}
      >
        <ImagesTab />
      </TabPanel>
      <TabPanel value="details" className={s.tabPanel}>
        <DetailsTab />
      </TabPanel>
      {tab === "history" && (
        <div className={s.tabPanel}>
          <HistoryTab />
        </div>
      )}
    </Tabs>
  );
}
