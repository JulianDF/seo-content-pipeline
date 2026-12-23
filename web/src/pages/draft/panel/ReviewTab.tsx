import { Crosshair } from "lucide-react";
import { formatRelative, type MessageKey, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { EmptyState } from "../../../ui/EmptyState.js";
import { Link } from "../../../ui/Link.js";
import { Robot } from "../../../ui/Robot.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Tag } from "../../../ui/Tag.js";
import type { Tone } from "../../../ui/tone.js";
import type { AppliedEditT, BlockingCommentT, EditorialReportT, PersonNoteT } from "../api.js";
import { useDraft } from "../context.js";
import { useRuleTitles } from "../useRuleTitles.js";
import {
  ExemplarsSection,
  FactCheckSection,
  PersonRulesSection,
  ResearchSection,
} from "./FactCheck.js";
import { Measurements } from "./Measurements.js";
import s from "./panel.module.css";
import { RuleAssessmentSection } from "./RuleAssessment.js";
import { SeoSection } from "./SeoSection.js";

const VERDICT_TONE: Record<EditorialReportT["verdict"], Tone> = {
  approve: "success",
  revised: "info",
  needs_person: "warning",
  not_reviewed: "neutral",
};

const VERDICT_BODY: Record<EditorialReportT["verdict"], MessageKey> = {
  approve: "draft.review.verdict.approveBody",
  revised: "draft.review.verdict.revisedBody",
  needs_person: "draft.review.verdict.needsPersonBody",
  not_reviewed: "draft.review.verdict.notReviewedBody",
};

/**
 * The AI editor's review of the draft, and the measurements of the text. All of it is
 * information for a person to weigh. Nothing here blocks anything.
 */
export function ReviewTab() {
  const draft = useDraft();
  const { detail } = draft;
  const report = detail.editorial_report;
  const lang = detail.article.language;
  const dir = detail.article.direction;
  const ruleTitle = useRuleTitles();

  const actions = (
    sectionKey: string | null,
    quote: string,
    instruction: string,
    rewrite: boolean,
  ) => (
    <div className={s.actions}>
      {sectionKey && (
        <Button
          size="sm"
          variant="quiet"
          icon={<Crosshair />}
          onClick={() => draft.reveal(sectionKey, quote || undefined)}
        >
          {t("draft.review.show")}
        </Button>
      )}
      {rewrite && sectionKey && draft.editable && instruction && (
        <Button
          size="sm"
          variant="quiet"
          onClick={() => draft.openRewrite({ sectionKey, instruction })}
        >
          {t("draft.review.rewriteThis")}
        </Button>
      )}
    </div>
  );

  const quoteOf = (q: string) =>
    q && (
      <ContentScope lang={lang} dir={dir} className={s.quote}>
        {q}
      </ContentScope>
    );

  const blockingItem = (c: BlockingCommentT) => (
    <li key={c.id} className={s.check}>
      <div className={s.tagRow}>
        <Tag tone="warning">{t(`draft.review.kind.${c.kind}` as MessageKey)}</Tag>
        <Tag tone={c.status === "revised" ? "info" : "danger"}>
          {t(`draft.review.status.${c.status}` as MessageKey)}
        </Tag>
      </div>
      {quoteOf(c.quote)}
      <p className={s.found}>
        <span className={s.label}>{t("draft.review.problem")}</span> {c.problem}
      </p>
      {c.suggestion && (
        <p className={s.why}>
          <span className={s.label}>{t("draft.review.suggestion")}</span> {c.suggestion}
        </p>
      )}
      {c.rule_key && (
        <p className={s.why}>
          <span className={s.label}>{t("draft.review.rule")}</span> {ruleTitle(c.rule_key)}
        </p>
      )}
      {actions(c.section_key, c.quote, c.suggestion || c.problem, c.status === "open")}
    </li>
  );

  const editItem = (e: AppliedEditT, i: number) => (
    <li key={i} className={s.check}>
      <div className={s.tagRow}>
        {e.field && <Tag>{t(`draft.review.field.${e.field}` as MessageKey)}</Tag>}
        <Tag tone="info">{t(`draft.review.why.${e.reason_kind}` as MessageKey)}</Tag>
      </div>
      <p className={s.found}>{e.reason}</p>
      {e.rule_key && (
        <p className={s.why}>
          <span className={s.label}>{t("draft.review.rule")}</span> {ruleTitle(e.rule_key)}
        </p>
      )}
      {/* An edit of a link alone leaves the words as they were. */}
      {e.before !== e.after && (
        <>
          <span className={s.label}>{t("draft.review.before")}</span>
          {quoteOf(e.before) || <p className={s.muted}>{t("draft.review.nothing")}</p>}
          <span className={s.label}>{t("draft.review.after")}</span>
          {quoteOf(e.after) || <p className={s.muted}>{t("draft.review.nothing")}</p>}
        </>
      )}
      {actions(e.section_key, e.after, "", false)}
    </li>
  );

  const noteItem = (n: PersonNoteT, i: number) => (
    <li key={i} className={s.check}>
      {quoteOf(n.quote)}
      <p className={s.found}>
        <span className={s.label}>{t("draft.review.noteLabel")}</span> {n.note}
      </p>
      {n.rule_key && (
        <p className={s.why}>
          <span className={s.label}>{t("draft.review.rule")}</span> {ruleTitle(n.rule_key)}
        </p>
      )}
      {actions(n.section_key, n.quote, n.note, true)}
    </li>
  );

  if (!report) {
    return (
      <div className={s.stack}>
        <EmptyState title={t("draft.review.none")}>{t("draft.review.noneBody")}</EmptyState>
        <Measurements />
      </div>
    );
  }

  return (
    <div className={s.stack}>
      {report.broken_links.length > 0 && (
        <Banner
          tone="warning"
          title={t("draft.review.broken", { count: report.broken_links.length })}
        >
          <p>{t("draft.review.brokenHelp")}</p>
          <ul className={s.urlList}>
            {report.broken_links.map((l) => (
              <li key={l.url}>
                {/^https?:\/\//i.test(l.url) ? (
                  <Link to={l.url} external>
                    {l.url}
                  </Link>
                ) : (
                  l.url
                )}
                <span className={s.muted}>
                  {" "}
                  {l.reason}.{" "}
                  {t(l.removed ? "draft.review.brokenRemoved" : "draft.review.brokenKept")}
                </span>
              </li>
            ))}
          </ul>
        </Banner>
      )}

      <section className={s.stack} aria-labelledby="review-verdict">
        <h3 id="review-verdict" className={s.groupTitle}>
          <Robot as="editor" className={s.titleRobot} />
          <StatusDot tone={VERDICT_TONE[report.verdict]}>
            {t(`draft.review.verdict.${report.verdict}`)}
          </StatusDot>
        </h3>
        <p className={s.muted}>{t(VERDICT_BODY[report.verdict])}</p>
        {report.summary && (
          <ContentScope lang={lang} dir={dir}>
            <p>{report.summary}</p>
          </ContentScope>
        )}
        <p className={s.muted}>
          {t("draft.review.readAt", { time: formatRelative(report.generated_at) })}
        </p>
      </section>

      {report.error && <Banner tone="danger" title={report.error} />}
      {report.warnings.length > 0 && (
        <Banner tone="info" title={t("draft.review.warnings")}>
          <ul>
            {report.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Banner>
      )}

      {report.blocking.length > 0 && (
        <section className={s.stack} aria-labelledby="review-blocking">
          <h3 id="review-blocking" className={s.groupTitle}>
            {t("draft.review.blocking", { count: report.blocking.length })}
          </h3>
          <ul className={s.checkList}>{report.blocking.map(blockingItem)}</ul>
        </section>
      )}

      {report.edits.length > 0 && (
        <section className={s.stack} aria-labelledby="review-edits">
          <h3 id="review-edits" className={s.groupTitle}>
            {t("draft.review.edits", { count: report.edits.length })}
          </h3>
          <p className={s.muted}>{t("draft.review.editsHelp")}</p>
          <ul className={s.checkList}>{report.edits.map(editItem)}</ul>
        </section>
      )}

      <FactCheckSection report={report} />

      {report.notes_for_person.length > 0 && (
        <section className={s.stack} aria-labelledby="review-forperson">
          <h3 id="review-forperson" className={s.groupTitle}>
            {t("draft.review.forYou", { count: report.notes_for_person.length })}
          </h3>
          <p className={s.muted}>{t("draft.review.forYouHelp")}</p>
          <ul className={s.checkList}>{report.notes_for_person.map(noteItem)}</ul>
        </section>
      )}

      <SeoSection report={report} />
      <RuleAssessmentSection report={report} />

      {report.writer_note && (
        <section className={s.stack} aria-labelledby="review-writernote">
          <h3 id="review-writernote" className={s.groupTitle}>
            {t("draft.review.writerNote")}
          </h3>
          <ContentScope lang={lang} dir={dir}>
            <p>{report.writer_note}</p>
          </ContentScope>
        </section>
      )}

      <ResearchSection report={report} />
      <ExemplarsSection report={report} />
      <PersonRulesSection report={report} />

      <Measurements />
    </div>
  );
}
