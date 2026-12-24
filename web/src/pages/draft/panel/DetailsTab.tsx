import { TARGET_WORDS_MAX, TARGET_WORDS_MIN } from "@scp/shared/articles";
import { useEffect, useState } from "react";
import { formatNumber, t } from "../../../i18n/t.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { Field } from "../../../ui/Field.js";
import { KeyValue } from "../../../ui/KeyValue.js";
import { Link } from "../../../ui/Link.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { CharCount, Textarea } from "../../../ui/Textarea.js";
import { TextInput } from "../../../ui/TextInput.js";
import { useIdea, useWordPressConnection } from "../api.js";
import { useDraft } from "../context.js";
import { OutlineTab } from "./OutlineTab.js";
import s from "./panel.module.css";
import { TermsField } from "./TermsField.js";

const META_TITLE_MAX = 60;
const META_DESCRIPTION_MAX = 160;

/**
 * The details of the article: SEO fields, keywords, taxonomy and length target (all saved with
 * the text, PATCH /api/articles/:id), and the idea the article came from.
 */
export function DetailsTab() {
  const draft = useDraft();
  const { detail, fields, setFields, editable } = draft;
  const a = detail.article;
  const lang = a.language;
  const wp = useWordPressConnection();
  const idea = useIdea(a.idea_id);
  const plugins = wp.data?.connection?.seo_plugins;
  const plugin = plugins?.yoast
    ? "Yoast SEO"
    : plugins?.rank_math
      ? "Rank Math"
      : plugins?.aioseo
        ? "All in One SEO"
        : null;
  const attrs = a.attributes;
  // The length is typed as text; it reaches the fields only when it is a valid number.
  const [lengthText, setLengthText] = useState(
    fields.target_word_count === null ? "" : String(fields.target_word_count),
  );
  const [lengthBad, setLengthBad] = useState(false);
  useEffect(() => {
    // A restored local copy changes the field from outside.
    setLengthText((cur) =>
      Number(cur) === fields.target_word_count || (cur === "" && fields.target_word_count === null)
        ? cur
        : fields.target_word_count === null
          ? ""
          : String(fields.target_word_count),
    );
  }, [fields.target_word_count]);
  // The experiment tags are a map from experiment to the group this article is in.
  const groups =
    typeof attrs.experiment === "object" && attrs.experiment !== null
      ? Object.values(attrs.experiment).filter((v): v is string => typeof v === "string")
      : [];
  const experiment = groups.length > 0 ? groups.join(", ") : null;

  return (
    <div className={s.stack}>
      {detail.plan && (
        <details className={s.details}>
          <summary className={s.summary}>{t("draft.details.plan")}</summary>
          <OutlineTab />
        </details>
      )}
      <section className={s.stack} aria-labelledby="details-seo">
        <h3 id="details-seo" className={s.groupTitle}>
          {t("draft.details.seo")}
        </h3>
        <p className={s.muted}>
          {plugin
            ? t("draft.details.pluginFound", { plugin })
            : wp.data?.connection
              ? t("draft.details.pluginNone")
              : t("draft.details.pluginUnknown")}
        </p>
        <Field
          label={t("draft.details.metaTitle")}
          help={t("draft.details.metaTitleHelp")}
          aside={<CharCount count={[...fields.meta_title].length} max={META_TITLE_MAX} />}
        >
          <ContentScope lang={lang}>
            <TextInput
              value={fields.meta_title}
              readOnly={!editable}
              maxLength={300}
              placeholder={fields.title}
              onChange={(e) => setFields({ meta_title: e.target.value })}
            />
          </ContentScope>
        </Field>
        <Field
          label={t("draft.details.metaDescription")}
          help={t("draft.details.metaDescriptionHelp")}
          aside={
            <CharCount count={[...fields.meta_description].length} max={META_DESCRIPTION_MAX} />
          }
        >
          <ContentScope lang={lang}>
            <Textarea
              minRows={3}
              maxLength={500}
              readOnly={!editable}
              value={fields.meta_description}
              onChange={(e) => setFields({ meta_description: e.target.value })}
            />
          </ContentScope>
        </Field>
        <Field label={t("draft.details.slug")} help={t("draft.details.slugHelp")}>
          <TextInput
            mono
            value={fields.slug}
            readOnly={!editable}
            maxLength={200}
            onChange={(e) => setFields({ slug: e.target.value })}
          />
        </Field>
        <Field label={t("draft.details.excerpt")} help={t("draft.details.excerptHelp")}>
          <ContentScope lang={lang}>
            <Textarea
              minRows={2}
              maxLength={1000}
              readOnly={!editable}
              value={fields.excerpt}
              onChange={(e) => setFields({ excerpt: e.target.value })}
            />
          </ContentScope>
        </Field>
      </section>

      <section className={s.stack} aria-labelledby="details-brief">
        <h3 id="details-brief" className={s.groupTitle}>
          {t("draft.details.brief")}
        </h3>
        <p className={s.muted}>
          {t(
            editable
              ? "draft.details.savedNote"
              : draft.push.locked
                ? "draft.push.lockedNote"
                : "draft.details.lockedNote",
          )}
        </p>
        <Field label={t("draft.details.keyword")} help={t("draft.details.keywordHelp")}>
          <ContentScope lang={lang}>
            <TextInput
              value={fields.target_keyword}
              readOnly={!editable}
              maxLength={200}
              onChange={(e) => setFields({ target_keyword: e.target.value })}
            />
          </ContentScope>
        </Field>
        <TermsField
          label={t("draft.details.secondary")}
          help={t("draft.details.secondaryHelp")}
          values={fields.secondary_keywords}
          onChange={(secondary_keywords) => setFields({ secondary_keywords })}
          readOnly={!editable}
          lang={lang}
          maxCount={20}
          maxLength={200}
        />
        <Field
          label={t("draft.details.length")}
          help={t("draft.details.lengthHelp", {
            min: formatNumber(TARGET_WORDS_MIN),
            max: formatNumber(TARGET_WORDS_MAX),
          })}
          error={
            lengthBad
              ? t("ideas.length.invalid", {
                  min: formatNumber(TARGET_WORDS_MIN),
                  max: formatNumber(TARGET_WORDS_MAX),
                })
              : undefined
          }
        >
          <TextInput
            inputMode="numeric"
            value={lengthText}
            readOnly={!editable}
            maxLength={5}
            suffix={t("draft.details.lengthUnit")}
            onChange={(e) => {
              const raw = e.target.value.replaceAll(/\D/g, "");
              setLengthText(raw);
              if (raw === "") {
                setLengthBad(false);
                setFields({ target_word_count: null });
                return;
              }
              const n = Number(raw);
              const ok = n >= TARGET_WORDS_MIN && n <= TARGET_WORDS_MAX;
              setLengthBad(!ok);
              if (ok) setFields({ target_word_count: n });
            }}
          />
        </Field>
        {detail.plan && (
          <p className={s.muted}>
            {t("draft.details.planLength", { count: formatNumber(detail.plan.target_word_count) })}
          </p>
        )}
        <TermsField
          label={t("draft.details.categories")}
          help={t("draft.details.categoriesHelp")}
          values={fields.categories}
          onChange={(categories) => setFields({ categories })}
          readOnly={!editable}
          lang={lang}
          maxCount={20}
          maxLength={200}
        />
        <TermsField
          label={t("draft.details.tags")}
          help={t("draft.details.tagsHelp")}
          values={fields.tags}
          onChange={(tags) => setFields({ tags })}
          readOnly={!editable}
          lang={lang}
          maxCount={40}
          maxLength={200}
        />
        <KeyValue
          layout="stacked"
          items={[
            {
              label: t("draft.details.intent"),
              value: idea.data?.idea.intent || t("draft.details.none"),
            },
            {
              label: t("draft.details.kind"),
              value:
                a.kind === "refresh" ? t("draft.details.kindRefresh") : t("draft.details.kindNew"),
            },
            {
              label: t("draft.details.playbook"),
              value: a.playbook_version
                ? t("draft.details.playbookValue", { n: a.playbook_version.number })
                : t("draft.details.none"),
            },
            {
              label: t("draft.details.experiment"),
              value: experiment ?? t("draft.details.none"),
            },
          ]}
        />
      </section>

      <section className={s.stack} aria-labelledby="details-idea">
        <h3 id="details-idea" className={s.groupTitle}>
          {t("draft.details.idea")}
        </h3>
        {!a.idea_id ? (
          <p className={s.muted}>{t("draft.details.noIdea")}</p>
        ) : idea.isPending ? (
          <Skeleton lines={3} />
        ) : idea.isError ? (
          <p className={s.muted}>{t("draft.details.ideaFailed")}</p>
        ) : (
          <ContentScope lang={lang} className={s.stack}>
            <p className={s.checkTitle}>{idea.data.idea.title}</p>
            {idea.data.idea.angle && <p>{idea.data.idea.angle}</p>}
            {idea.data.idea.evidence.rationale && (
              <p className={s.why}>
                <span className={s.label}>{t("draft.details.why")}</span>{" "}
                {idea.data.idea.evidence.rationale}
              </p>
            )}
            {idea.data.idea.evidence.estimated && (
              <p className={s.warnText}>{t("draft.details.estimated")}</p>
            )}
            {idea.data.idea.evidence.terms.length > 0 && (
              <>
                <p className={s.label}>{t("draft.details.terms")}</p>
                <ul className={s.points}>
                  {idea.data.idea.evidence.terms.slice(0, 10).map((term) => (
                    <li key={term.term}>
                      {term.term}
                      {term.volume !== null && (
                        <span className={s.muted}>
                          {" "}
                          {t("draft.details.volume", { count: formatNumber(term.volume) })}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {idea.data.idea.evidence.questions.length > 0 && (
              <>
                <p className={s.label}>{t("draft.details.questions")}</p>
                <ul className={s.points}>
                  {idea.data.idea.evidence.questions.slice(0, 8).map((q) => (
                    <li key={q}>{q}</li>
                  ))}
                </ul>
              </>
            )}
            <Link to="/ideas">{t("draft.details.openIdeas")}</Link>
          </ContentScope>
        )}
      </section>
    </div>
  );
}
