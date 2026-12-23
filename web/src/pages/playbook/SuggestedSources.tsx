import type { ResearchState, SourceSuggestion } from "@scp/shared/playbook";
import { type ReactNode, useState } from "react";
import { useApiErrorToast } from "../../api/errors.js";
import { formatRelative, type MessageKey, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Link } from "../../ui/Link.js";
import { Tag } from "../../ui/Tag.js";
import { useResearch, useResearchMutations } from "./api.js";
import l from "./Learning.module.css";
import { categoryLabel } from "./lib.js";
import shared from "./shared.module.css";
import v from "./Versions.module.css";

/**
 * Suggested changes to the watch list, each accepted or rejected by an admin. `run` is the button
 * that starts a search. The watch list below shows the loading and error states of this query.
 */
export function SuggestedSources({ isAdmin, run }: { isAdmin: boolean; run: ReactNode }) {
  const { data } = useResearch();
  if (!data) return null;
  const { suggestions, last_source_run: last } = data;
  return (
    <div className={shared.stack}>
      <div className={shared.tight}>
        <h3 className={shared.label}>{t("playbook.sources.heading")}</h3>
        <p className={shared.muted}>{t("playbook.sources.help")}</p>
        <p className={shared.muted}>
          {last
            ? t("playbook.sources.lastRun", {
                when: formatRelative(last.finished_at),
                count: last.report.suggested,
              })
            : t("playbook.sources.neverRun")}
        </p>
        {last && last.report.dropped.length > 0 && <Dropped items={last.report.dropped} />}
      </div>
      {suggestions.length > 0 && (
        <ul className={l.obsList} aria-label={t("playbook.sources.heading")}>
          {suggestions.map((s) => (
            <Suggestion key={s.id} suggestion={s} isAdmin={isAdmin} />
          ))}
        </ul>
      )}
      {run}
    </div>
  );
}

function Suggestion({
  suggestion: s,
  isAdmin,
}: {
  suggestion: SourceSuggestion;
  isAdmin: boolean;
}) {
  const { decideSource } = useResearchMutations();
  const showError = useApiErrorToast();
  const [choice, setChoice] = useState<boolean | null>(null);

  async function decide(accept: boolean) {
    setChoice(accept);
    try {
      await decideSource.mutateAsync({ id: s.id, accept });
    } catch (err) {
      showError(err, { title: t("playbook.sources.decideFailed") });
    }
  }

  const kind = [
    t(`playbook.research.type.${s.type}` as MessageKey),
    t(`playbook.research.authority.${s.authority}` as MessageKey),
    ...s.categories.map(categoryLabel),
  ].join(", ");
  return (
    <li className={l.obs}>
      <div className={shared.row}>
        <Tag tone={s.action === "add" ? "info" : "neutral"}>
          {t(`playbook.sources.action.${s.action}` as MessageKey)}
        </Tag>
        <Link to={s.url} external>
          {s.title}
        </Link>
      </div>
      <p className={l.loopText}>{s.reason}</p>
      <p className={shared.muted}>{kind}</p>
      {isAdmin && (
        <div className={shared.row}>
          {[true, false].map((accept) => {
            const verb = accept ? "accept" : "reject";
            return (
              <Button
                key={verb}
                size="sm"
                variant={accept ? "secondary" : "quiet"}
                aria-label={t(`playbook.sources.${verb}Label` as MessageKey, {
                  action: t(`playbook.sources.action.${s.action}` as MessageKey),
                  title: s.title,
                })}
                disabled={decideSource.isPending}
                loading={decideSource.isPending && choice === accept}
                onClick={() => void decide(accept)}
              >
                {t(`playbook.sources.${verb}` as MessageKey)}
              </Button>
            );
          })}
        </div>
      )}
    </li>
  );
}

type DroppedItem = NonNullable<ResearchState["last_source_run"]>["report"]["dropped"][number];

/** What the last search named and code refused. The addresses are unchecked, so not links. */
function Dropped({ items }: { items: readonly DroppedItem[] }) {
  return (
    <details className={v.details}>
      <summary>{t("playbook.sources.dropped", { count: items.length })}</summary>
      <div className={v.detailList}>
        <ul className={v.pageList}>
          {items.map((d, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a stored report never changes
            <li key={i}>
              {t(`playbook.sources.action.${d.action}` as MessageKey)}: {d.title} (
              <span className={shared.mono}>{d.url}</span>). {d.reason}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
