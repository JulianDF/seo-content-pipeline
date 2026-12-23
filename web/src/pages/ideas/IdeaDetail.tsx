import type { IdeaView } from "@scp/shared/ideas";
import { formatNumber, hasMessage, type MessageKey, t } from "../../i18n/t.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Link } from "../../ui/Link.js";
import { Table, type TableColumn } from "../../ui/Table.js";
import s from "./IdeaDetail.module.css";

type Term = IdeaView["evidence"]["terms"][number];

function signalKind(kind: string): string {
  const key = `ideas.signalKind.${kind}`;
  return hasMessage(key) ? t(key as MessageKey) : kind;
}

/** The full rationale, every evidence item, overlapping posts and the suggested angle. */
export function IdeaDetail({ idea, lang }: { idea: IdeaView; lang: string }) {
  const ev = idea.evidence;
  const measured = !ev.estimated;

  const columns: TableColumn<Term>[] = [
    {
      key: "term",
      header: t("ideas.detail.term"),
      width: "wide",
      cell: (row) => (
        <ContentScope as="span" lang={lang}>
          {row.term}
        </ContentScope>
      ),
    },
    {
      key: "volume",
      header: t("ideas.detail.volume"),
      numeric: true,
      align: "end",
      cell: (row) =>
        row.volume === null ? (
          <span className={s.muted}>{t("ideas.detail.volumeNone")}</span>
        ) : (
          <span>
            {formatNumber(row.volume)}
            {!measured && <span className={s.basis}> ({t("ideas.detail.estimated")})</span>}
          </span>
        ),
    },
    { key: "kind", header: t("ideas.detail.signalKind"), cell: (row) => signalKind(row.kind) },
    { key: "source", header: t("ideas.detail.source"), cell: (row) => row.source },
  ];

  return (
    <div className={s.detail}>
      {ev.rationale && (
        <section className={s.block}>
          <h3 className={s.heading}>{t("ideas.detail.rationale")}</h3>
          <ContentScope lang={lang} className={s.text}>
            {ev.rationale}
          </ContentScope>
        </section>
      )}

      <section className={s.block}>
        <h3 className={s.heading}>{t("ideas.detail.angle")}</h3>
        {idea.angle ? (
          <ContentScope lang={lang} className={s.text}>
            {idea.angle}
          </ContentScope>
        ) : (
          <p className={s.muted}>{t("ideas.detail.noAngle")}</p>
        )}
        {idea.target_words !== null && (
          <p className={s.secondary}>
            <span className={s.label}>{t("ideas.detail.targetWords")}</span>{" "}
            {t("ideas.detail.targetWordsValue", { count: formatNumber(idea.target_words) })}
          </p>
        )}
        {idea.writer_notes && (
          <>
            <h3 className={s.heading}>{t("ideas.detail.writerNotes")}</h3>
            <ContentScope lang={lang} className={`${s.text} ${s.notes}`}>
              {idea.writer_notes}
            </ContentScope>
          </>
        )}
        {idea.secondary_keywords.length > 0 && (
          <p className={s.secondary}>
            <span className={s.label}>{t("ideas.detail.secondary")}</span>{" "}
            {idea.secondary_keywords.map((kw) => (
              <ContentScope as="span" lang={lang} key={kw} className={s.chip}>
                {kw}
              </ContentScope>
            ))}
          </p>
        )}
      </section>

      {ev.performance && (
        <section className={s.block}>
          <h3 className={s.heading}>{t("ideas.detail.performance")}</h3>
          <ul className={s.plain}>
            <li>
              {t("ideas.detail.clicks", {
                before: formatNumber(ev.performance.clicks_before),
                after: formatNumber(ev.performance.clicks_after),
              })}
            </li>
            <li>
              {t("ideas.detail.impressions", {
                before: formatNumber(ev.performance.impressions_before),
                after: formatNumber(ev.performance.impressions_after),
              })}
            </li>
            {ev.performance.position_before !== null && ev.performance.position_after !== null && (
              <li>
                {t("ideas.detail.position", {
                  before: ev.performance.position_before.toFixed(1),
                  after: ev.performance.position_after.toFixed(1),
                })}
              </li>
            )}
            <li>
              {t("ideas.detail.confidence", {
                level: t(`ideas.confidence.${ev.performance.confidence}`),
              })}
            </li>
          </ul>
          {ev.performance.losing_queries.length > 0 && (
            <>
              <p className={s.label}>{t("ideas.detail.losing")}</p>
              <ul className={s.plain}>
                {ev.performance.losing_queries.map((q) => (
                  <li key={q.query}>
                    <ContentScope as="span" lang={lang}>
                      {q.query}
                    </ContentScope>
                    :{" "}
                    {t("ideas.detail.losingRow", {
                      before: formatNumber(q.clicks_before),
                      after: formatNumber(q.clicks_after),
                    })}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {ev.ranking_overlap && (
        <section className={s.block}>
          <h3 className={s.heading}>{t("ideas.detail.ranking")}</h3>
          <p className={s.text}>
            <ContentScope as="span" lang={lang}>
              {ev.ranking_overlap.query}
            </ContentScope>
            {": "}
            {t("ideas.detail.rankingText", {
              position: Math.round(ev.ranking_overlap.position),
              clicks: formatNumber(ev.ranking_overlap.clicks),
              impressions: formatNumber(ev.ranking_overlap.impressions),
            })}
          </p>
        </section>
      )}

      <section className={s.block}>
        <h3 className={s.heading}>{t("ideas.detail.terms")}</h3>
        {ev.terms.some((x) => x.volume !== null) && (
          <p className={s.basis}>
            {t(measured ? "ideas.detail.basisMeasured" : "ideas.detail.basisEstimated")}
          </p>
        )}
        {ev.terms.length > 0 ? (
          <Table
            caption={t("ideas.detail.terms")}
            hideCaption
            density="compact"
            columns={columns}
            rows={ev.terms}
            getRowId={(row) => row.term}
          />
        ) : (
          <p className={s.muted}>{t("ideas.detail.noTerms")}</p>
        )}
        {ev.questions.length > 0 && (
          <>
            <p className={s.label}>{t("ideas.detail.questions")}</p>
            <ul className={s.plain}>
              {ev.questions.map((q) => (
                <li key={q}>
                  <ContentScope as="span" lang={lang}>
                    {q}
                  </ContentScope>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className={s.block}>
        <h3 className={s.heading}>{t("ideas.detail.posts")}</h3>
        {ev.similar_posts.length > 0 ? (
          <ul className={s.plain}>
            {ev.similar_posts.map((p) => (
              <li key={p.url}>
                <Link to={p.url} external>
                  <ContentScope as="span" lang={lang}>
                    {p.title}
                  </ContentScope>
                </Link>{" "}
                <span className={s.basis}>
                  {t("ideas.detail.postSimilarity", { percent: Math.round(p.similarity * 100) })}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={s.muted}>{t("ideas.detail.noPosts")}</p>
        )}
      </section>
    </div>
  );
}
