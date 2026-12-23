import { type MessageKey, t } from "../../../i18n/t.js";
import { Tag } from "../../../ui/Tag.js";
import type { EditorialReportT, RuleAssessmentT } from "../api.js";
import { useRuleTitles } from "../useRuleTitles.js";
import s from "./panel.module.css";

/** The rules the article still misses, then every other rule, collapsed. */
export function RuleAssessmentSection({ report }: { report: EditorialReportT }) {
  const ruleTitle = useRuleTitles();
  const rows = report.rule_assessment;
  if (rows.length === 0) return null;
  const missed = rows.filter((r) => r.result === "missed");
  const rest = rows.filter((r) => r.result !== "missed");
  const list = (items: RuleAssessmentT[]) => (
    <ul className={s.checkList}>
      {items.map((r) => (
        <li key={r.rule_key} className={s.checkCompact}>
          <div className={s.rowBetween}>
            <p className={s.checkTitle}>{ruleTitle(r.rule_key)}</p>
            <div className={s.tagRow}>
              <Tag>{t(`draft.review.tier.${r.tier}` as MessageKey)}</Tag>
              {r.result !== "missed" && (
                <Tag tone={r.result === "met" ? "success" : "neutral"}>
                  {t(`draft.review.result.${r.result}` as MessageKey)}
                </Tag>
              )}
            </div>
          </div>
          {r.reason && <p className={s.why}>{r.reason}</p>}
        </li>
      ))}
    </ul>
  );
  return (
    <section className={s.stack} aria-labelledby="review-assessment">
      <h3 id="review-assessment" className={s.groupTitle}>
        {t("draft.review.missed", { count: missed.length })}
      </h3>
      {missed.length === 0 ? (
        <p className={s.muted}>{t("draft.review.missedNone")}</p>
      ) : (
        list(missed)
      )}
      {rest.length > 0 && (
        <details className={s.details}>
          <summary className={s.summary}>
            {t("draft.review.otherRules", { count: rest.length })}
          </summary>
          {list(rest)}
        </details>
      )}
    </section>
  );
}
