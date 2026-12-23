import { t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Tab, TabList, Tabs } from "../../ui/Tabs.js";
import { ArticlesTab } from "./ArticlesTab.js";
import { Detail } from "./Detail.js";
import { ExperimentsTab } from "./Experiments.js";
import { type Tab as TabName, useListState } from "./state.js";

export default function PublishedPage() {
  const state = useListState();

  if (state.post) {
    return (
      <Page
        title={t("page.published.title")}
        description={t("published.description")}
        layout="wide"
      >
        <Detail id={state.post} state={state} />
      </Page>
    );
  }

  return (
    <Page
      title={t("page.published.title")}
      description={t("published.description")}
      layout="wide"
      toolbar={
        <Tabs
          value={state.tab}
          onValueChange={(v) => state.set({ tab: v as TabName, exp: null, page: 1 })}
        >
          <TabList aria-label={t("published.tabs")}>
            <Tab value="articles">{t("published.tab.articles")}</Tab>
            <Tab value="experiments">{t("published.tab.experiments")}</Tab>
          </TabList>
        </Tabs>
      }
    >
      {state.tab === "articles" ? <ArticlesTab state={state} /> : <ExperimentsTab state={state} />}
    </Page>
  );
}
