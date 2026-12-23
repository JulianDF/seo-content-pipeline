import { formatNumber, t } from "../../../i18n/t.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { EmptyState } from "../../../ui/EmptyState.js";
import { Link } from "../../../ui/Link.js";
import { Tag } from "../../../ui/Tag.js";
import { useDraft } from "../context.js";
import { SelectedRules } from "../SelectedRules.js";
import s from "./panel.module.css";

const norm = (u: string) => u.replace(/\/+$/, "").toLowerCase();

/** The writer's plan: angle, outline, sources it verified and dropped, internal links. */
export function OutlineTab() {
  const { detail } = useDraft();
  const plan = detail.plan;
  const lang = detail.article.language;
  const dir = detail.article.direction;
  if (!plan) {
    return <EmptyState title={t("draft.plan.none")}>{t("draft.plan.noneBody")}</EmptyState>;
  }
  const verified = new Map(plan.verified_sources.map((v) => [norm(v.url), v]));
  const planned = new Set(plan.sources.map((x) => norm(x.url)));
  const kept = plan.sources.filter((x) => verified.has(norm(x.url)));
  const dropped = plan.sources.filter((x) => !verified.has(norm(x.url)));
  const extraVerified = plan.verified_sources.filter((v) => !planned.has(norm(v.url)));

  return (
    <ContentScope lang={lang} dir={dir} className={s.stack}>
      <section className={s.stack}>
        <h3 className={s.groupTitle}>{t("draft.outline.angle")}</h3>
        <p>{plan.angle}</p>
        <p className={s.muted}>
          {t("draft.outline.takeaway")} {plan.reader_takeaway}
        </p>
        <p className={s.muted}>
          {t("draft.outline.length", { count: formatNumber(plan.target_word_count) })}
          {plan.edited_by_editor && ` · ${t("draft.plan.edited")}`}
        </p>
        {plan.length_note && (
          <p className={s.muted}>
            {t("draft.outline.lengthNote")}: {plan.length_note}
          </p>
        )}
      </section>

      <SelectedRules rules={plan.selected_rules} panel />

      <section className={s.stack}>
        <h3 className={s.groupTitle}>{t("draft.outline.headings")}</h3>
        <ol className={s.outline}>
          {plan.outline.map((o, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: read-only list, never reordered
            <li key={`${i}-${o.heading}`} data-level={o.level}>
              <span className={s.checkTitle}>{o.heading}</span>
              {o.points.length > 0 && (
                <ul className={s.points}>
                  {o.points.map((p, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: read-only list, never reordered
                    <li key={`${j}-${p}`}>{p}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </section>

      <section className={s.stack}>
        <h3 className={s.groupTitle}>
          {t("draft.plan.verified", { count: kept.length + extraVerified.length })}
        </h3>
        {kept.length + extraVerified.length === 0 && (
          <p className={s.muted}>{t("draft.plan.noVerified")}</p>
        )}
        <ul className={s.checkList}>
          {kept.map((x) => {
            const v = verified.get(norm(x.url));
            return (
              <li key={x.url} className={s.check}>
                <Link to={x.url} external>
                  {v?.title || x.title || x.url}
                </Link>
                {x.use_for && (
                  <p className={s.why}>
                    <span className={s.label}>{t("draft.plan.supports")}</span> {x.use_for}
                  </p>
                )}
                {v?.excerpt && <p className={s.excerpt}>{v.excerpt.slice(0, 280)}</p>}
              </li>
            );
          })}
          {extraVerified.map((v) => (
            <li key={v.url} className={s.check}>
              <Link to={v.url} external>
                {v.title || v.url}
              </Link>
              {v.excerpt && <p className={s.excerpt}>{v.excerpt.slice(0, 280)}</p>}
            </li>
          ))}
        </ul>
      </section>

      {(dropped.length > 0 || plan.warnings.length > 0) && (
        <section className={s.stack}>
          <h3 className={s.groupTitle}>{t("draft.plan.dropped", { count: dropped.length })}</h3>
          <ul className={s.checkList}>
            {dropped.map((x) => (
              <li key={x.url} className={s.check}>
                <div className={s.tagRow}>
                  <Tag tone="warning">{t("draft.plan.notVerified")}</Tag>
                </div>
                <Link to={x.url} external>
                  {x.title || x.url}
                </Link>
                <p className={s.muted}>{t("draft.plan.droppedWhy")}</p>
              </li>
            ))}
          </ul>
          {plan.warnings.length > 0 && (
            <>
              <p className={s.label}>{t("draft.plan.writerNotes")}</p>
              <ul className={s.points}>
                {plan.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <section className={s.stack}>
        <h3 className={s.groupTitle}>
          {t("draft.plan.internal", { count: plan.internal_links.length })}
        </h3>
        {plan.internal_links.length === 0 && (
          <p className={s.muted}>{t("draft.outline.noLinks")}</p>
        )}
        <ul className={s.checkList}>
          {plan.internal_links.map((l) => (
            <li key={`${l.url}-${l.section_heading}`} className={s.check}>
              <Link to={l.url} external>
                {l.anchor_hint || l.url}
              </Link>
              {l.section_heading && (
                <p className={s.muted}>
                  {t("draft.outline.linkIn", { section: l.section_heading })}
                </p>
              )}
            </li>
          ))}
        </ul>
      </section>
    </ContentScope>
  );
}
