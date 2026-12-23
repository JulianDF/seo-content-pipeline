import { Crosshair } from "lucide-react";
import { hasMessage, type MessageKey, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { Link } from "../../../ui/Link.js";
import { Tag } from "../../../ui/Tag.js";
import type { Tone } from "../../../ui/tone.js";
import type { EditorialReportT, FactCheckClaimT } from "../api.js";
import { useDraft } from "../context.js";
import s from "./panel.module.css";

const STATUS_TONE: Record<FactCheckClaimT["status"], Tone> = {
  contradicted: "danger",
  not_found: "warning",
  supported: "success",
};
const STATUS_RANK: Record<FactCheckClaimT["status"], number> = {
  contradicted: 0,
  not_found: 1,
  supported: 2,
};

function kindLabel(kind: string): string {
  const key = `draft.fact.kind.${kind}`;
  return hasMessage(key) ? t(key) : kind;
}

/** Source links come from a model's search results: only plain web addresses become links. */
function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function orderClaims(claims: FactCheckClaimT[]) {
  return claims
    .map((c, i) => ({ c, i }))
    .sort((a, b) => STATUS_RANK[a.c.status] - STATUS_RANK[b.c.status] || a.i - b.i)
    .map((x) => x.c);
}

function ClaimRow({ claim }: { claim: FactCheckClaimT }) {
  const draft = useDraft();
  const { detail } = draft;
  const lang = detail.article.language;
  const dir = detail.article.direction;
  const sectionKey = claim.section_key;
  return (
    <li className={claim.in_final === false ? `${s.check} ${s.gone}` : s.check}>
      <div className={s.rowBetween}>
        <div className={s.tagRow}>
          <Tag tone={STATUS_TONE[claim.status]}>
            {t(`draft.fact.status.${claim.status}` as MessageKey)}
          </Tag>
          <Tag>{kindLabel(claim.kind)}</Tag>
          {claim.in_final === false && <Tag>{t("draft.fact.removed")}</Tag>}
        </div>
      </div>
      <ContentScope lang={lang} dir={dir} className={s.quote}>
        {claim.claim}
      </ContentScope>
      {claim.checked_against && (
        <p className={s.why}>
          <span className={s.label}>{t("draft.fact.checkedAgainst")}</span>{" "}
          {t(`draft.fact.against.${claim.checked_against}` as MessageKey)}
        </p>
      )}
      {claim.note && (
        <p className={s.why}>
          <span className={s.label}>{t("draft.fact.note")}</span> {claim.note}
        </p>
      )}
      {claim.source_url && (
        <p className={s.why}>
          <span className={s.label}>{t("draft.fact.source")}</span>{" "}
          {isWebUrl(claim.source_url) ? (
            <Link to={claim.source_url} external>
              {claim.source_url}
            </Link>
          ) : (
            claim.source_url
          )}
        </p>
      )}
      {sectionKey && claim.in_final !== false && (
        <div className={s.actions}>
          <Button
            size="sm"
            variant="quiet"
            icon={<Crosshair />}
            onClick={() => draft.reveal(sectionKey)}
          >
            {t("draft.review.show")}
          </Button>
        </div>
      )}
    </li>
  );
}

/** The risky claims of the draft and what the editor found for each. Information for the person. */
export function FactCheckSection({ report }: { report: EditorialReportT }) {
  const fc = report.fact_check;
  if (!fc) return null;
  const rows = orderClaims(fc.claims);
  return (
    <section className={s.stack} aria-labelledby="review-fact">
      <h3 id="review-fact" className={s.groupTitle}>
        {t("draft.fact.title", { count: rows.length })}
      </h3>
      {fc.error && (
        <Banner tone="warning" title={t("draft.fact.failed")}>
          {fc.error}
        </Banner>
      )}
      {rows.length === 0 ? (
        !fc.error && <p className={s.muted}>{t("draft.fact.empty")}</p>
      ) : (
        <>
          <p className={s.muted}>{t("draft.fact.help")}</p>
          <ul className={s.checkList}>
            {rows.map((c) => (
              <ClaimRow key={c.id} claim={c} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** How many searches were used, and the pages the writer found. */
export function ResearchSection({ report }: { report: EditorialReportT }) {
  const usage = report.searches;
  const used = usage.writer + usage.seo + usage.fact_check;
  const unavailable = usage.budget > 0 && !usage.writer_search_available;
  const sources = report.writer_sources.filter((w) => isWebUrl(w.url));
  return (
    <section className={s.stack} aria-labelledby="review-research">
      <h3 id="review-research" className={s.groupTitle}>
        {t("draft.research.title")}
      </h3>
      <div>
        {usage.budget === 0 ? (
          <p className={s.muted}>{t("draft.research.off")}</p>
        ) : (
          <p className={s.muted}>
            {t("draft.research.searches", {
              used,
              budget: usage.budget,
              writer: usage.writer,
              seo: usage.seo,
              check: usage.fact_check,
            })}
          </p>
        )}
        {usage.cap !== null && (
          <p className={s.muted}>{t("draft.research.cap", { used, cap: usage.cap })}</p>
        )}
        {usage.calls.length > 0 && (
          <details className={s.details}>
            <summary className={s.summary}>{t("draft.research.calls")}</summary>
            <ul className={s.factList}>
              {usage.calls.map((c, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: read-only list of stored calls
                <li key={i}>
                  {t("draft.research.callRow", { step: c.step, used: c.used, granted: c.granted })}
                </li>
              ))}
            </ul>
          </details>
        )}
        {unavailable && <p className={s.warnText}>{t("draft.research.writerUnavailable")}</p>}
        {report.fact_check && !usage.fact_check_search_available && (
          <p className={s.warnText}>{t("draft.research.checkUnavailable")}</p>
        )}
      </div>
      {sources.length > 0 && (
        <details className={s.details}>
          <summary className={s.summary}>
            {t("draft.research.sources", { count: sources.length })}
          </summary>
          <p className={s.muted}>{t("draft.research.sourcesHelp")}</p>
          <ul className={s.urlList}>
            {sources.map((w) => (
              <li key={w.url}>
                <Link to={w.url} external>
                  {w.title || w.url}
                </Link>
                {w.snippet && <p className={s.why}>{w.snippet}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** The voice examples the writer had, or the note that it had none. */
export function ExemplarsSection({ report }: { report: EditorialReportT }) {
  const ex = report.exemplars;
  return (
    <section className={s.stack} aria-labelledby="review-exemplars">
      <h3 id="review-exemplars" className={s.groupTitle}>
        {t("draft.exemplars.title")}
      </h3>
      {ex.length === 0 ? (
        <p className={s.muted}>{t("draft.exemplars.none")}</p>
      ) : (
        <>
          <p className={s.muted}>{t("draft.exemplars.help")}</p>
          <ul className={s.checkList}>
            {ex.map((e) => (
              <li key={`${e.kind}:${e.id}`} className={s.checkCompact}>
                <div className={s.rowBetween}>
                  <p className={s.checkTitle}>
                    {e.url && isWebUrl(e.url) ? (
                      <Link to={e.url} external>
                        {e.title || e.url}
                      </Link>
                    ) : (
                      e.title
                    )}
                  </p>
                  <div className={s.tagRow}>
                    <Tag>{t(`draft.exemplars.kind.${e.kind}` as MessageKey)}</Tag>
                    <Tag tone={e.pinned ? "accent" : "neutral"}>
                      {e.pinned ? t("draft.exemplars.pinned") : t("draft.exemplars.auto")}
                    </Tag>
                  </div>
                </div>
                {e.note && <p className={s.why}>{e.note}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Playbook rules that need your input. Older reports also list the publishing rules. */
export function PersonRulesSection({ report }: { report: EditorialReportT }) {
  const rules = report.person_rules;
  if (rules.length === 0) return null;
  const needInput = rules.filter((r) => r.reason === "needs_input");
  const publisher = rules.filter((r) => r.reason !== "needs_input");
  const list = (items: typeof rules) => (
    <ul className={s.checkList}>
      {items.map((r) => (
        <li key={r.key} className={s.checkCompact}>
          <p className={s.checkTitle}>{r.title}</p>
          <p className={s.why}>{r.body}</p>
          {r.suggestion && (
            <p className={s.found}>
              <span className={s.label}>{t("draft.person.suggestion")}</span> {r.suggestion}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <section className={s.stack} aria-labelledby="review-person">
      <h3 id="review-person" className={s.groupTitle}>
        {t("draft.person.title", { count: rules.length })}
      </h3>
      {needInput.length > 0 && (
        <>
          <p className={s.label}>{t("draft.person.needsInput", { count: needInput.length })}</p>
          <p className={s.muted}>{t("draft.person.needsInputHelp")}</p>
          {list(needInput)}
        </>
      )}
      {publisher.length > 0 && (
        <>
          <p className={s.label}>{t("draft.person.publisher", { count: publisher.length })}</p>
          <p className={s.muted}>{t("draft.person.help")}</p>
          {list(publisher)}
        </>
      )}
    </section>
  );
}
