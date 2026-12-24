import { type MessageKey, t } from "../../i18n/t.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { DiffText } from "../../ui/DiffText.js";
import s from "./draft.module.css";
import { type DraftField, type DraftFields, differingFields, type LocalCopy } from "./localCopy.js";

const LABELS: Record<DraftField, MessageKey> = {
  html: "draft.editor.label",
  title: "draft.title.label",
  excerpt: "draft.details.excerpt",
  meta_title: "draft.details.metaTitle",
  meta_description: "draft.details.metaDescription",
  slug: "draft.details.slug",
  target_keyword: "draft.details.keyword",
  secondary_keywords: "draft.details.secondary",
  categories: "draft.details.categories",
  tags: "draft.details.tags",
  target_word_count: "draft.details.length",
};

export const fieldLabel = (f: DraftField) => t(LABELS[f]);

function asText(value: LocalCopy[DraftField]): string {
  if (value === undefined || value === null) return "";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** Every field in which two versions of the draft differ. The text comes first. */
export function FieldsDiff({
  before,
  after,
  lang,
  dir,
}: {
  before: LocalCopy | DraftFields;
  after: LocalCopy | DraftFields;
  lang: string;
  dir: "ltr" | "rtl";
}) {
  // A field that one side does not have is not a difference.
  const fields = differingFields(before, after);
  return (
    <div className={s.diff}>
      {fields.map((f) => (
        <section key={f}>
          <h3 className={s.h2}>{fieldLabel(f)}</h3>
          <ContentScope lang={lang} dir={dir} prose={f === "html"}>
            <DiffText
              format={f === "html" ? "html" : "text"}
              before={asText(before[f])}
              after={asText(after[f])}
            />
          </ContentScope>
        </section>
      ))}
      {fields.length === 0 && <p>{t("diff.noChanges")}</p>}
    </div>
  );
}
