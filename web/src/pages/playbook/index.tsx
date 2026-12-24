import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useCurrentUser } from "../../auth/auth.js";
import { UnsavedProvider } from "../../hooks/useUnsaved.js";
import { t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tab, TabList, TabPanel, Tabs } from "../../ui/Tabs.js";
import { usePlaybook, useProposalList, useResearch } from "./api.js";
import { Learning } from "./Learning.js";
import { Proposals } from "./Proposals.js";
import { Rules } from "./Rules.js";
import { Sources } from "./Sources.js";
import shared from "./shared.module.css";
import { Versions } from "./Versions.js";

const TABS = ["proposals", "rules", "versions", "learning", "sources"] as const;
type TabName = (typeof TABS)[number];

export default function PlaybookPage() {
  const isAdmin = useCurrentUser().role === "admin";
  const [params, setParams] = useSearchParams();
  const pending = useProposalList("pending");
  const playbook = usePlaybook();

  const raw = params.get("tab");
  const requested = TABS.find((x) => x === raw);
  const suggestionCount = useResearch().data?.suggestions.length;
  const pendingCount = pending.data?.proposals.length;
  // Proposals open first when something waits for a decision, Rules otherwise. The choice is
  // made once, so applying the last proposal does not move the page to another tab.
  const [auto, setAuto] = useState<TabName | null>(null);
  if (auto === null && pendingCount !== undefined) {
    setAuto(pendingCount > 0 ? "proposals" : "rules");
  }
  const tab: TabName | null = requested ?? auto;

  function select(next: string) {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set("tab", next);
        return p;
      },
      { replace: true },
    );
  }

  const version = playbook.data?.version.number;

  return (
    <Page
      title={t("page.playbook.title")}
      description={
        version !== undefined
          ? `${t("playbook.description")} ${t("playbook.version", { number: version })}.`
          : t("playbook.description")
      }
    >
      {tab === null ? (
        <div className={shared.loading} role="status" aria-label={t("app.loading")}>
          <Skeleton variant="text" lines={3} />
          <Skeleton variant="block" />
        </div>
      ) : (
        <UnsavedProvider>
          <Tabs value={tab} onValueChange={select}>
            <TabList aria-label={t("playbook.tabs.label")}>
              <Tab value="proposals" count={pendingCount ?? 0}>
                {t("playbook.tab.proposals")}
              </Tab>
              <Tab value="rules" count={playbook.data?.rule_count}>
                {t("playbook.tab.rules")}
              </Tab>
              <Tab value="versions">{t("playbook.tab.versions")}</Tab>
              <Tab value="learning">{t("playbook.tab.learning")}</Tab>
              <Tab value="sources" count={suggestionCount || undefined}>
                {t("playbook.tab.sources")}
              </Tab>
            </TabList>
            {/* Stays mounted, so that review decisions survive a change of tab. */}
            <TabPanel value="proposals" forceMount hidden={tab !== "proposals"}>
              <Proposals isAdmin={isAdmin} onOpenLearning={() => select("learning")} />
            </TabPanel>
            <TabPanel value="rules">
              <Rules isAdmin={isAdmin} />
            </TabPanel>
            <TabPanel value="versions">
              <Versions isAdmin={isAdmin} />
            </TabPanel>
            <TabPanel value="learning">
              <Learning isAdmin={isAdmin} onOpenProposals={() => select("proposals")} />
            </TabPanel>
            <TabPanel value="sources">
              <Sources isAdmin={isAdmin} />
            </TabPanel>
          </Tabs>
        </UnsavedProvider>
      )}
    </Page>
  );
}
