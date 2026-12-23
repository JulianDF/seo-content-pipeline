import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useCurrentUser } from "../../auth/auth.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { UnsavedProvider } from "../../hooks/useUnsaved.js";
import { t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tab, TabList, TabPanel, Tabs } from "../../ui/Tabs.js";
import { useStyleGuide, useStyleProposals } from "./api.js";
import { Examples } from "./Examples.js";
import { Guidelines } from "./Guidelines.js";
import { Notes, Proposals } from "./Notes.js";
import { VoiceNotes } from "./VoiceNotes.js";
import { VoiceProfile } from "./VoiceProfile.js";
import s from "./voice.module.css";

const TABS = ["voice", "notes", "examples", "guidelines"] as const;
type TabName = (typeof TABS)[number];

export default function StyleGuidePage() {
  const isAdmin = useCurrentUser().role === "admin";
  const lang = useSiteLanguage();
  const guide = useStyleGuide();
  const pending = useStyleProposals("pending");
  const [params, setParams] = useSearchParams();

  // The guidelines are a setting only admins may read.
  const tabs = TABS.filter((x) => isAdmin || x !== "guidelines");
  const requested = tabs.find((x) => x === params.get("tab"));
  // Notes opens first when proposals wait. Chosen once, from a fresh count, so that deciding
  // the last one does not move the page to another tab.
  const [auto, setAuto] = useState<TabName | null>(null);
  if (auto === null && (pending.isFetchedAfterMount || pending.isError)) {
    setAuto((pending.data?.proposals.length ?? 0) > 0 ? "notes" : "voice");
  }
  const tab = requested ?? auto;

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

  const proposals = pending.data?.proposals ?? [];
  // Every panel stays mounted, so that typed text survives a change of tab.
  const panel = (name: TabName) =>
    ({ value: name, forceMount: true, hidden: tab !== name }) as const;

  return (
    <Page title={t("page.styleGuide.title")} description={t("styleGuide.description")}>
      {(guide.isError && !guide.data) || (pending.isError && !pending.data) ? (
        <Banner
          tone="danger"
          action={
            <Button
              size="sm"
              onClick={() => {
                void guide.refetch();
                void pending.refetch();
              }}
            >
              {t("styleGuide.retry")}
            </Button>
          }
        >
          {t("styleGuide.loadFailed")}
        </Banner>
      ) : !guide.data || !pending.data || tab === null ? (
        <div role="status" aria-label={t("app.loading")}>
          <Skeleton variant="text" lines={4} />
          <Skeleton variant="text" lines={4} />
        </div>
      ) : (
        <UnsavedProvider>
          <div className={s.stack}>
            {!isAdmin && <p className={s.muted}>{t("styleGuide.adminOnly")}</p>}
            <Tabs value={tab} onValueChange={select}>
              <TabList aria-label={t("styleGuide.tabs.label")}>
                <Tab value="voice">{t("styleGuide.tab.voice")}</Tab>
                <Tab value="notes" count={proposals.length > 0 ? proposals.length : undefined}>
                  {t("styleGuide.tab.notes")}
                </Tab>
                <Tab value="examples">{t("styleGuide.tab.examples")}</Tab>
                {isAdmin && <Tab value="guidelines">{t("styleGuide.tab.guidelines")}</Tab>}
              </TabList>
              <TabPanel {...panel("voice")}>
                <div className={s.stack}>
                  <VoiceNotes canEdit={isAdmin} language={lang} />
                  <VoiceProfile canEdit={isAdmin} language={lang} />
                </div>
              </TabPanel>
              <TabPanel {...panel("notes")}>
                <div className={s.stack}>
                  {proposals.length > 0 && (
                    <Proposals proposals={proposals} isAdmin={isAdmin} lang={lang} />
                  )}
                  <Notes notes={guide.data.notes} isAdmin={isAdmin} lang={lang} />
                </div>
              </TabPanel>
              <TabPanel {...panel("examples")}>
                <Examples isAdmin={isAdmin} lang={lang} />
              </TabPanel>
              {isAdmin && (
                <TabPanel {...panel("guidelines")}>
                  <Guidelines />
                </TabPanel>
              )}
            </Tabs>

            <details className={s.details}>
              <summary className={s.summary}>{t("styleGuide.prompt.summary")}</summary>
              <p className={s.muted}>{t("styleGuide.prompt.help")}</p>
              {guide.data.prompt_text.trim() === "" ? (
                <p className={s.muted}>{t("styleGuide.prompt.empty")}</p>
              ) : (
                <ContentScope lang={lang} as="pre" className={s.prompt}>
                  {guide.data.prompt_text}
                </ContentScope>
              )}
            </details>
          </div>
        </UnsavedProvider>
      )}
    </Page>
  );
}
