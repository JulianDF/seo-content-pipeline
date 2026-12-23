import { hasMessage, type MessageKey, t } from "../../../i18n/t.js";
import { Robot } from "../../../ui/Robot.js";
import { Tag } from "../../../ui/Tag.js";
import type { Tone } from "../../../ui/tone.js";
import type { EditorialReportT, SeoRequestT } from "../api.js";
import { useDraft } from "../context.js";
import { useRuleTitles } from "../useRuleTitles.js";
import s from "./panel.module.css";

type Outcome = "done" | "adapted" | "declined" | "not_applied" | "unanswered";

const OUTCOME_TONE: Record<Outcome, Tone> = {
  done: "success",
  adapted: "success",
  declined: "neutral",
  not_applied: "warning",
  unanswered: "warning",
};

/** What came of a request. An answer without a change in the text does not count as done. */
function outcomeOf(r: SeoRequestT): Outcome {
  if (r.answer === null) return "unanswered";
  if (r.answer === "declined") return "declined";
  return r.applied === 0 || r.not_applied.length > 0 ? "not_applied" : r.answer;
}

/** What the SEO specialist asked the writer for, and what the writer did with it. */
export function SeoSection({ report }: { report: EditorialReportT }) {
  const ruleTitle = useRuleTitles();
  const { sections } = useDraft().detail;
  const { seo } = report;
  if (!seo) return null;
  // The specialist names a section by its key, or a field.
  const placeOf = (where: string) => {
    const field = `draft.review.field.${where}`;
    if (hasMessage(field)) return t(field);
    if (where === "intro") return t("draft.seo.intro");
    return sections.find((x) => x.key === where)?.heading || where;
  };
  const searched = report.searches.calls.some((c) => c.step === "SEO");
  return (
    <section className={s.stack} aria-labelledby="review-seo">
      <h3 id="review-seo" className={s.groupTitle}>
        <Robot as="seo" className={s.titleRobot} />
        {t("draft.seo.title")}
      </h3>
      <p>{seo.assessment}</p>
      {!searched && <p className={s.muted}>{t("draft.seo.noSearch")}</p>}
      {seo.requests.length === 0 ? (
        <p className={s.muted}>{t("draft.seo.none")}</p>
      ) : (
        <>
          <p className={s.label}>{t("draft.seo.requests", { count: seo.requests.length })}</p>
          <ul className={s.checkList}>
            {seo.requests.map((r, i) => {
              const outcome = outcomeOf(r);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: read-only list of a stored report
                <li key={i} className={s.check}>
                  <div className={s.rowBetween}>
                    <p className={s.checkTitle}>{placeOf(r.where)}</p>
                    <Tag tone={OUTCOME_TONE[outcome]}>
                      {t(`draft.seo.outcome.${outcome}` as MessageKey)}
                    </Tag>
                  </div>
                  <p className={s.found}>{r.change}</p>
                  <p className={s.why}>
                    <span className={s.label}>{t("draft.seo.why")}</span> {r.problem}
                  </p>
                  {r.rule_keys.length > 0 && (
                    <p className={s.why}>
                      <span className={s.label}>
                        {t(r.rule_keys.length === 1 ? "draft.review.rule" : "draft.seo.rules")}
                      </span>{" "}
                      {r.rule_keys.map(ruleTitle).join("; ")}
                    </p>
                  )}
                  {r.note && (
                    <p className={s.why}>
                      <span className={s.label}>{t("draft.seo.answer")}</span> {r.note}
                    </p>
                  )}
                  {r.not_applied.map((text) => (
                    <p key={text} className={s.why}>
                      <span className={s.label}>{t("draft.seo.notInText")}</span> {text}
                    </p>
                  ))}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {seo.for_person.length > 0 && (
        <>
          <p className={s.label}>{t("draft.seo.forPerson")}</p>
          <ul>
            {seo.for_person.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
