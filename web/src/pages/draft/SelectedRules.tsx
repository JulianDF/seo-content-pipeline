import type { SelectedRule } from "@scp/shared/articles";
import { t } from "../../i18n/t.js";
import s from "./draft.module.css";
import p from "./panel/panel.module.css";
import { useRuleTitles } from "./useRuleTitles.js";

/**
 * The playbook rules the planner chose for an article, each with the planner's reason.
 * `panel` uses the side panel's look; otherwise the outline page's.
 */
export function SelectedRules({ rules, panel }: { rules: SelectedRule[]; panel?: boolean }) {
  const title = useRuleTitles();
  const heading = t("draft.outline.rules", { count: rules.length });
  const muted = panel ? p.muted : s.muted;
  return (
    <section className={panel ? p.stack : undefined} aria-label={heading}>
      {panel ? <h3 className={p.groupTitle}>{heading}</h3> : <h2 className={s.h2}>{heading}</h2>}
      {rules.length === 0 ? (
        <p className={muted}>{t("draft.outline.noRules")}</p>
      ) : (
        <>
          <p className={muted}>{t("draft.outline.rulesHelp")}</p>
          <ul className={panel ? p.checkList : s.plainList}>
            {rules.map((r) => (
              <li key={r.key} className={panel ? p.check : undefined}>
                <strong>{title(r.key)}</strong>
                {r.reason && <p className={muted}>{r.reason}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
