import { useEffect, useRef } from "react";
import { t } from "../../../i18n/t.js";
import { Tab, TabList, TabPanel, Tabs } from "../../../ui/Tabs.js";
import { useDraft } from "../context.js";
import type { PanelTab } from "../Session.js";
import { DetailsTab } from "./DetailsTab.js";
import { HistoryTab } from "./HistoryTab.js";
import { ImagesTab } from "./ImagesTab.js";
import { OutlineTab } from "./OutlineTab.js";
import s from "./panel.module.css";
import { ReviewTab } from "./ReviewTab.js";
import { RewriteTab } from "./RewriteTab.js";

/** The side panel: six tabs about the open article. */
export function DraftPanel({
  tab,
  onTabChange,
}: {
  tab: PanelTab;
  onTabChange: (t: PanelTab) => void;
}) {
  const { detail } = useDraft();
  const list = useRef<HTMLDivElement>(null);
  // The tab list scrolls at narrow widths; keep the active tab in view when it changes from
  // elsewhere (a button that opens Images, for example).
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when the tab changes
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[data-state="active"]')
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [tab]);
  const openReview =
    detail.editorial_report?.blocking.filter((b) => b.status === "open").length ?? 0;
  const pending = detail.suggestions.length;
  const openComments = detail.comments.filter((c) => c.status === "open").length;

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => onTabChange(v as PanelTab)}
      className={s.tabs}
      activationMode="manual"
    >
      <TabList ref={list} aria-label={t("draft.panel.label")} className={s.tabList}>
        <Tab value="review" count={openReview > 0 ? openReview : undefined}>
          {t("draft.tab.review")}
        </Tab>
        <Tab
          value="rewrite"
          count={pending + openComments > 0 ? pending + openComments : undefined}
        >
          {t("draft.tab.rewrite")}
        </Tab>
        {detail.plan && <Tab value="outline">{t("draft.tab.outline")}</Tab>}
        <Tab value="images">{t("draft.tab.images")}</Tab>
        <Tab value="history">{t("draft.tab.history")}</Tab>
        <Tab value="details">{t("draft.tab.details")}</Tab>
      </TabList>
      <TabPanel value="review" className={s.tabPanel}>
        <ReviewTab />
      </TabPanel>
      <TabPanel value="rewrite" className={s.tabPanel}>
        <RewriteTab />
      </TabPanel>
      {detail.plan && (
        <TabPanel value="outline" className={s.tabPanel}>
          <OutlineTab />
        </TabPanel>
      )}
      <TabPanel value="images" className={s.tabPanel}>
        <ImagesTab />
      </TabPanel>
      <TabPanel value="history" className={s.tabPanel}>
        <HistoryTab />
      </TabPanel>
      <TabPanel value="details" className={s.tabPanel}>
        <DetailsTab />
      </TabPanel>
    </Tabs>
  );
}
