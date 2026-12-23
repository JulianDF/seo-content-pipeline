import { t } from "../../i18n/t.js";
import type { PlannedStep } from "../../ui/JobProgress.js";
import { usePlaybookMutations } from "./api.js";
import { RunJob } from "./Learning.js";
import { SuggestedSources } from "./SuggestedSources.js";
import shared from "./shared.module.css";
import { WatchList } from "./WatchList.js";

/** The watch list of playbook research, and the suggested changes to it. */
export function Sources({ isAdmin }: { isAdmin: boolean }) {
  const { runSourceSearch } = usePlaybookMutations();
  const steps: PlannedStep[] = [
    { name: "search", label: t("playbook.sources.step.search") },
    { name: "check", label: t("playbook.sources.step.check") },
    { name: "save", label: t("playbook.sources.step.save") },
  ];
  return (
    <section className={shared.stack} aria-labelledby="playbook-watched">
      <h2 id="playbook-watched" className={shared.heading}>
        {t("playbook.research.heading")}
      </h2>
      <p className={shared.muted}>{t("playbook.research.help")}</p>
      <SuggestedSources
        isAdmin={isAdmin}
        run={
          <RunJob
            trackKey="playbook:sources"
            label={t("playbook.sources.run")}
            title={t("playbook.sources.job")}
            steps={steps}
            start={runSourceSearch}
            isAdmin={isAdmin}
          />
        }
      />
      <WatchList isAdmin={isAdmin} />
    </section>
  );
}
