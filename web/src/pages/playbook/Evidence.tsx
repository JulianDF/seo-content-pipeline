import { formatNumber, type MessageKey, t } from "../../i18n/t.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Link } from "../../ui/Link.js";
import { Tag } from "../../ui/Tag.js";
import type { ProposalChange } from "./api.js";
import { dimensionLabel } from "./dimensions.js";
import s from "./Evidence.module.css";
import { type EvidenceView, httpUrl, THIN_ARTICLES } from "./lib.js";
import shared from "./shared.module.css";

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

const oneDecimal = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

function Thin() {
  return (
    <>
      <Tag tone="warning">{t("playbook.evidence.thin")}</Tag>
      <span className={shared.muted}>{t("playbook.evidence.thinHelp", { n: THIN_ARTICLES })}</span>
    </>
  );
}

/**
 * The evidence behind one proposed change: where it came from, the numbers and how thin they
 * are, and links to sources or example drafts. Every string from the server is rendered as text.
 */
export function Evidence({
  change,
  view,
  lang,
}: {
  change: ProposalChange;
  view: EvidenceView;
  lang: string;
}) {
  const sources = change.citations.filter((c) => httpUrl(c.url));
  const dropped =
    typeof change.evidence.dropped_citations === "number" ? change.evidence.dropped_citations : 0;
  /** The passage of the source behind a research change. */
  const quote = typeof change.evidence.quote === "string" ? change.evidence.quote : "";
  const nothing = sources.length === 0 && view.kind === "none";

  return (
    <div className={s.root}>
      {view.kind === "editorial" && (
        <>
          <p className={s.headline}>
            {view.supporting !== null && view.observed !== null ? (
              <span>
                {t("playbook.evidence.editorialCounts", {
                  supporting: view.supporting,
                  observed: view.observed,
                })}
              </span>
            ) : view.supporting !== null ? (
              <span>
                {t("playbook.evidence.editorialCountsOnly", { supporting: view.supporting })}
              </span>
            ) : null}
            {view.windowDays !== null && (
              <span className={shared.muted}>
                {t("playbook.evidence.window", { days: view.windowDays })}
              </span>
            )}
            {view.supporting !== null && view.supporting < THIN_ARTICLES && <Thin />}
          </p>
          {view.examples.length > 0 && (
            <div className={shared.tight}>
              <h5 className={shared.label}>{t("playbook.evidence.examples")}</h5>
              <ul className={s.examples}>
                {view.examples.map((e, i) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: the examples are a fixed, ordered list
                    key={i}
                    className={s.example}
                  >
                    <div className={shared.row}>
                      {e.category && (
                        <Tag>{t(`playbook.learning.obsCategory.${e.category}` as MessageKey)}</Tag>
                      )}
                      {e.articleId && (
                        <Link to={`/drafts/${encodeURIComponent(e.articleId)}`}>
                          {t("playbook.evidence.exampleOpen")}
                        </Link>
                      )}
                      {e.sectionKey && (
                        <span className={shared.mono}>
                          {t("playbook.evidence.sectionIn", { section: e.sectionKey })}
                        </span>
                      )}
                    </div>
                    {e.whatChanged && <p className={shared.muted}>{e.whatChanged}</p>}
                    {(e.before !== null || e.after !== null) && (
                      <div className={s.pair}>
                        {e.before !== null && (
                          <div className={s.snippet}>
                            <span className={shared.label}>{t("playbook.evidence.before")}</span>
                            <ContentScope lang={lang} as="p" className={s.snippetText}>
                              {e.before}
                            </ContentScope>
                          </div>
                        )}
                        {e.after !== null && (
                          <div className={s.snippet}>
                            <span className={shared.label}>{t("playbook.evidence.after")}</span>
                            <ContentScope lang={lang} as="p" className={s.snippetText}>
                              {e.after}
                            </ContentScope>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {view.kind === "ideas" && (
        <p className={s.headline}>
          {view.rejections !== null && view.decisions !== null && (
            <span>
              {t("playbook.evidence.ideasCounts", {
                rejections: view.rejections,
                decisions: view.decisions,
              })}
            </span>
          )}
          {view.windowDays !== null && (
            <span className={shared.muted}>
              {t("playbook.evidence.window", { days: view.windowDays })}
            </span>
          )}
          {view.rejections !== null && view.rejections < THIN_ARTICLES && <Thin />}
        </p>
      )}

      {view.kind === "rule_health" && (
        <div className={shared.tight}>
          <h5 className={shared.label}>{t("playbook.evidence.healthHeading")}</h5>
          {view.assessed !== null && view.met !== null && view.missed !== null && (
            <p className={s.headline}>
              <span>
                {t("playbook.evidence.healthCounts", {
                  assessed: view.assessed,
                  met: view.met,
                  missed: view.missed,
                })}
              </span>
              {view.assessed < THIN_ARTICLES && <Thin />}
            </p>
          )}
          {view.reasons.length > 0 && (
            <>
              <p className={shared.label}>{t("playbook.evidence.healthReasons")}</p>
              <ul>
                {view.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </>
          )}
          {view.windowDays !== null && (
            <p className={shared.muted}>
              {t("playbook.evidence.window", { days: view.windowDays })}
            </p>
          )}
        </div>
      )}

      {view.kind === "performance" && (
        <div className={shared.tight}>
          <h5 className={shared.label}>{t("playbook.evidence.perfHeading")}</h5>
          {view.articles !== null && (
            <p className={s.headline}>
              {t("playbook.evidence.perfArticles", { count: view.articles })}
            </p>
          )}
          {view.findings.length === 0 ? (
            <p className={shared.muted}>{t("playbook.evidence.perfNone")}</p>
          ) : (
            <ul className={s.findings}>
              {view.findings.map((f) => {
                const small = Math.min(f.better.n, f.worse.n) < THIN_ARTICLES;
                return (
                  <li key={`${f.dimension}-${f.better.value}-${f.worse.value}`}>
                    <p className={s.finding}>
                      {t("playbook.evidence.perfFinding", {
                        dimension: dimensionLabel(f.dimension),
                        better: f.better.value,
                        worse: f.worse.value,
                        betterMedian: oneDecimal.format(f.better.median),
                        worseMedian: oneDecimal.format(f.worse.median),
                        betterN: formatNumber(f.better.n),
                        worseN: formatNumber(f.worse.n),
                        diff: oneDecimal.format(f.diff),
                        low: oneDecimal.format(f.low),
                        high: oneDecimal.format(f.high),
                      })}
                    </p>
                    {small && (
                      <span className={shared.row}>
                        <Tag tone="warning">{t("playbook.evidence.perfSmall")}</Tag>
                        <span className={shared.muted}>
                          {t("playbook.evidence.perfSmallHelp", { n: THIN_ARTICLES })}
                        </span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className={s.caveat}>{t("playbook.evidence.perfObservational")}</p>
        </div>
      )}

      {quote !== "" && (
        <div className={shared.tight}>
          <h5 className={shared.label}>{t("playbook.evidence.quote")}</h5>
          <blockquote className={s.quote}>{quote}</blockquote>
        </div>
      )}

      {sources.length > 0 && (
        <div className={shared.tight}>
          <h5 className={shared.label}>
            {t("playbook.evidence.sources")} <span className={shared.num}>({sources.length})</span>
          </h5>
          <ul className={s.sources}>
            {sources.map((c) => (
              <li key={c.url}>
                <Link to={c.url} external>
                  {c.title}
                </Link>{" "}
                <span className={s.host}>{host(c.url)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {dropped > 0 && (
        <p className={shared.muted}>
          {t("playbook.evidence.droppedCitations", { count: dropped })}
        </p>
      )}
      {nothing && <p className={shared.muted}>{t("playbook.evidence.none")}</p>}
    </div>
  );
}
