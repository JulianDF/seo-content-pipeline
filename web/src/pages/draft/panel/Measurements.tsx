import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "../../../api/client.js";
import { useApiErrorToast } from "../../../api/errors.js";
import { qk } from "../../../api/keys.js";
import { formatNumber, t } from "../../../i18n/t.js";
import { Button } from "../../../ui/Button.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { KeyValue, type KeyValueItem } from "../../../ui/KeyValue.js";
import { Link } from "../../../ui/Link.js";
import { type ArticleDetail, type MeasurementsT, measurementsResponseSchema } from "../api.js";
import { useDraft } from "../context.js";
import s from "./panel.module.css";

function keywordPlaces(k: NonNullable<MeasurementsT["keyword"]>): string[] {
  const places: string[] = [];
  if (k.in_title) places.push(t("draft.measure.inTitle"));
  if (k.in_meta_title) places.push(t("draft.measure.inMetaTitle"));
  if (k.in_meta_description) places.push(t("draft.measure.inMetaDesc"));
  if (k.in_slug) places.push(t("draft.measure.inSlug"));
  if (k.in_introduction) places.push(t("draft.measure.inIntro"));
  return places;
}

/**
 * Counts taken from the text by the app, shown as plain facts. Only things that are technical
 * faults (links that did not load, images without alt text) are pulled out, and even those are
 * information for the person, not a gate.
 */
export function Measurements() {
  const draft = useDraft();
  const { detail, articleId } = draft;
  const m = detail.measurements;
  const qc = useQueryClient();
  const showError = useApiErrorToast();

  const measure = useMutation({
    mutationFn: async () => {
      if (!(await draft.ensureSaved())) throw new Error("unsaved");
      return api.post(`/api/articles/${articleId}/measurements`, {}, measurementsResponseSchema);
    },
    onSuccess: (res) => {
      qc.setQueryData<ArticleDetail>(qk.articles.detail(articleId), (old) =>
        old ? { ...old, measurements: res.measurements } : old,
      );
    },
    onError: (err) => {
      if (err instanceof Error && err.message === "unsaved") return;
      showError(err, { title: t("draft.review.measureFailed"), retry: () => measure.mutate() });
    },
  });

  const button = (
    <Button
      size="sm"
      icon={<RefreshCw />}
      loading={measure.isPending}
      disabled={detail.current_version === null || draft.push.locked}
      onClick={() => measure.mutate()}
    >
      {t("draft.review.measure")}
    </Button>
  );

  if (!m) {
    return (
      <section className={s.stack} aria-labelledby="measure-title">
        <h3 id="measure-title" className={s.groupTitle}>
          {t("draft.measure.title")}
        </h3>
        <p className={s.muted}>{t("draft.measure.none")}</p>
        {button}
      </section>
    );
  }

  const outOfDate = draft.dirty || m.revision !== draft.revision();
  const places = m.keyword ? keywordPlaces(m.keyword) : [];
  const requestedPresent = m.requested_links.filter((l) => l.present).length;
  const requestedMissing = m.requested_links.filter((l) => !l.present);

  const items: KeyValueItem[] = [
    {
      label: t("draft.measure.words"),
      value:
        m.target_words !== null
          ? t("draft.measure.wordsValue", {
              words: formatNumber(m.words),
              target: formatNumber(m.target_words),
            })
          : formatNumber(m.words),
    },
    ...(m.requested_words !== null
      ? [{ label: t("draft.measure.requested"), value: formatNumber(m.requested_words) }]
      : []),
    { label: t("draft.measure.titleChars"), value: formatNumber(m.title_chars) },
    { label: t("draft.measure.metaTitleChars"), value: formatNumber(m.meta_title_chars) },
    { label: t("draft.measure.metaDescChars"), value: formatNumber(m.meta_description_chars) },
    { label: t("draft.measure.excerptChars"), value: formatNumber(m.excerpt_chars) },
    {
      label: t("draft.measure.slug"),
      value: (
        <span>
          {m.slug || "-"} ({t("draft.measure.slugWords", { count: m.slug_words })})
        </span>
      ),
    },
    { label: t("draft.measure.headings"), value: formatNumber(m.headings.length) },
    { label: t("draft.measure.h1"), value: formatNumber(m.h1_in_body) },
    { label: t("draft.measure.paragraphs"), value: formatNumber(m.paragraphs) },
    {
      label: t("draft.measure.longest"),
      value: t("draft.measure.longestValue", { count: formatNumber(m.longest_paragraph_words) }),
    },
    ...(m.keyword
      ? [
          {
            label: t("draft.measure.keyword"),
            value: (
              <ContentScope as="span" lang={m.language}>
                {m.keyword.keyword}
                <br />
                {places.length > 0
                  ? t("draft.measure.keywordIn", { places: places.join(", ") })
                  : t("draft.measure.keywordNowhere")}
                <br />
                {t("draft.measure.keywordCounts", {
                  occurrences: m.keyword.occurrences,
                  headings: m.keyword.headings_with_keyword,
                })}
                {m.keyword.close_occurrences !== undefined ? (
                  <>
                    <br />
                    {t("draft.measure.keywordClose", {
                      sentences: m.keyword.close_occurrences,
                      headings: m.keyword.close_headings_with_keyword ?? 0,
                      intro: m.keyword.close_in_introduction
                        ? t("draft.measure.keywordCloseIntro")
                        : "",
                    })}
                  </>
                ) : null}
                {m.keyword.longest_subphrase ? (
                  <>
                    <br />
                    {t("draft.measure.keywordSub", {
                      phrase: m.keyword.longest_subphrase,
                      count: m.keyword.longest_subphrase_occurrences ?? 0,
                    })}
                  </>
                ) : null}
              </ContentScope>
            ),
          },
        ]
      : []),
    {
      label: t("draft.measure.external"),
      value:
        m.external_links.total === 0
          ? t("draft.measure.externalNone")
          : t(
              m.external_links.total === 1
                ? m.external_links.by_host.length === 1
                  ? "draft.measure.externalValueOne"
                  : "draft.measure.externalValueOneLink"
                : m.external_links.by_host.length === 1
                  ? "draft.measure.externalValueOneSite"
                  : "draft.measure.externalValue",
              {
                count: m.external_links.total,
                sites: m.external_links.by_host.length,
              },
            ),
    },
    {
      label: t("draft.measure.sourcesList"),
      value: m.sources_list.heading
        ? t("draft.measure.sourcesListValue", {
            total: m.sources_list.total,
            heading: m.sources_list.heading,
          })
        : t("draft.measure.sourcesListNone"),
    },
    { label: t("draft.measure.internal"), value: formatNumber(m.internal_links.total) },
    ...(m.requested_links.length > 0
      ? [
          {
            label: t("draft.measure.requestedLinks"),
            value: (
              <span>
                {t("draft.measure.requestedLinksValue", {
                  present: requestedPresent,
                  total: m.requested_links.length,
                })}
                {requestedMissing.length > 0 && (
                  <>
                    <br />
                    {t("draft.measure.requestedMissing", {
                      urls: requestedMissing.map((l) => l.title || l.url).join(", "),
                    })}
                  </>
                )}
              </span>
            ),
          },
        ]
      : []),
    ...(m.planned_headings_missing.length > 0
      ? [
          {
            label: t("draft.measure.plannedMissing"),
            value: (
              <ContentScope as="span" lang={m.language}>
                {m.planned_headings_missing.join("; ")}
              </ContentScope>
            ),
          },
        ]
      : []),
    {
      label: t("draft.measure.images"),
      value: t("draft.measure.imagesValue", { count: m.images.total }),
    },
  ];

  const lookAt = m.unverified_links.length > 0 || m.images.missing_alt.length > 0;

  return (
    <section className={s.stack} aria-labelledby="measure-title">
      <div className={s.rowBetween}>
        <h3 id="measure-title" className={s.groupTitle}>
          {t("draft.measure.title")}
        </h3>
        {button}
      </div>
      <p className={s.muted}>{t("draft.measure.help")}</p>
      {outOfDate && <p className={s.warnText}>{t("draft.measure.outOfDate")}</p>}
      <KeyValue items={items} layout="stacked" />

      {lookAt && (
        <div className={s.lookAt}>
          <p className={s.label}>{t("draft.measure.lookAt")}</p>
          {m.unverified_links.length > 0 && (
            <div>
              <p className={s.checkTitle}>
                {t("draft.measure.unverified", { count: m.unverified_links.length })}
              </p>
              <p className={s.muted}>{t("draft.measure.unverifiedHelp")}</p>
              <ul className={s.urlList}>
                {m.unverified_links.map((l) => (
                  <li key={l.url}>
                    <Link to={l.url} external>
                      {l.url}
                    </Link>
                    <span className={s.muted}> {l.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {m.images.missing_alt.length > 0 && (
            <div>
              <p className={s.checkTitle}>
                {t("draft.measure.missingAlt", { count: m.images.missing_alt.length })}
              </p>
              <p className={s.muted}>{t("draft.measure.missingAltHelp")}</p>
              <Button
                size="sm"
                variant="quiet"
                onClick={() => {
                  const first = m.images.missing_alt[0];
                  draft.showImages(
                    first ? { imageId: first.image_id, slot: first.slot, src: first.src } : null,
                  );
                }}
              >
                {t("draft.measure.fixAlt")}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
