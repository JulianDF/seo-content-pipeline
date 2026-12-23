import { type SiteProfile, textDirection } from "@scp/shared/site-profile";
import { useMemo, useState } from "react";
import { issueFor } from "../../../../api/errors.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { languageOptions } from "../../../../i18n/languages.js";
import { t } from "../../../../i18n/t.js";
import { Button } from "../../../../ui/Button.js";
import { Field } from "../../../../ui/Field.js";
import { Switch } from "../../../../ui/Switch.js";
import { Textarea } from "../../../../ui/Textarea.js";
import { TextInput } from "../../../../ui/TextInput.js";
import { useToast } from "../../../../ui/Toast.js";
import s from "../../common.module.css";
import { useSaveProfile } from "../../profile.js";
import { TagListField } from "../../TagListField.js";

function validLanguage(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag.trim()).length === 1;
  } catch {
    return false;
  }
}

function validUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

type Errors = Partial<Record<"site_url" | "language" | "cta", string>>;

function validate(p: SiteProfile): Errors {
  const e: Errors = {};
  if (p.site_url !== "" && !validUrl(p.site_url)) e.site_url = t("settings.site.error.url");
  if (!validLanguage(p.language)) e.language = t("settings.site.error.language");
  if (p.cta && (p.cta.text.trim() === "") !== (p.cta.url.trim() === "")) {
    e.cta = t("settings.site.error.cta");
  } else if (p.cta && p.cta.url.trim() !== "" && !validUrl(p.cta.url)) {
    e.cta = t("settings.site.error.url");
  }
  return e;
}

/** The site profile. Admins edit and save; editors see it read-only. */
export function ProfileForm({ initial, canEdit }: { initial: SiteProfile; canEdit: boolean }) {
  // Only what was typed here is held, so a value saved elsewhere is never shown or sent stale.
  const [edits, setEdits] = useState<Partial<SiteProfile>>({});
  const draft: SiteProfile = { ...initial, ...edits };
  const [showErrors, setShowErrors] = useState(false);
  const { save, pending, error: saveError } = useSaveProfile();
  const toast = useToast();
  const languages = useMemo(languageOptions, []);
  const changed = (Object.keys(edits) as (keyof SiteProfile)[]).filter(
    (key) => JSON.stringify(edits[key]) !== JSON.stringify(initial[key]),
  );
  const dirty = changed.length > 0;
  useUnsaved(canEdit && dirty);
  const errors = validate(draft);
  // What the browser checks, then what the server named after a failed save.
  const server: Errors = {
    ...(issueFor(saveError, "site_url") ? { site_url: issueFor(saveError, "site_url") } : {}),
    ...(issueFor(saveError, "language") ? { language: issueFor(saveError, "language") } : {}),
    ...(issueFor(saveError, "cta") ? { cta: issueFor(saveError, "cta") } : {}),
  };
  const shown: Errors = { ...server, ...(showErrors ? errors : {}) };
  const direction = validLanguage(draft.language) ? textDirection(draft.language) : "ltr";

  const set = <K extends keyof SiteProfile>(key: K, value: SiteProfile[K]) =>
    setEdits((e) => ({ ...e, [key]: value }));

  async function submit() {
    if (Object.keys(errors).length > 0) {
      setShowErrors(true);
      return;
    }
    const cta =
      draft.cta && draft.cta.text.trim() !== "" && draft.cta.url.trim() !== ""
        ? { text: draft.cta.text.trim(), url: draft.cta.url.trim() }
        : null;
    const next: SiteProfile = { ...draft, language: draft.language.trim(), cta };
    const ok = await save(
      Object.fromEntries(changed.map((key) => [key, next[key]])),
      t("settings.site.saveFailed"),
    );
    if (ok) {
      setEdits({});
      setShowErrors(false);
      toast.show({ tone: "success", title: t("settings.site.saved") });
    }
  }

  return (
    <form
      className={s.formWide}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset className={s.plainFieldset} disabled={!canEdit || pending}>
        <Field label={t("settings.site.name")} help={t("settings.site.name.help")}>
          <TextInput
            value={draft.site_name}
            maxLength={200}
            onChange={(e) => set("site_name", e.target.value)}
          />
        </Field>
        <Field
          label={t("settings.site.url")}
          help={t("settings.site.url.help")}
          error={shown.site_url}
          optional
        >
          <TextInput
            type="url"
            inputMode="url"
            value={draft.site_url}
            placeholder="https://example.com"
            onChange={(e) => set("site_url", e.target.value)}
          />
        </Field>
        <Field
          label={t("settings.site.language")}
          help={
            <>
              {t("settings.site.language.help")}{" "}
              {direction === "rtl"
                ? t("settings.site.direction.rtl")
                : t("settings.site.direction.ltr")}
            </>
          }
          error={shown.language}
        >
          <TextInput
            list="settings-language-options"
            value={draft.language}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => set("language", e.target.value)}
          />
        </Field>
        <datalist id="settings-language-options">
          {languages.map((l) => (
            <option key={l.code} value={l.code}>
              {l.rtl ? t("settings.site.language.rtl", { name: l.name }) : l.name}
            </option>
          ))}
        </datalist>
        <Field label={t("settings.site.audience")} help={t("settings.site.audience.help")}>
          <Textarea
            minRows={3}
            maxRows={8}
            maxLength={2000}
            value={draft.audience}
            onChange={(e) => set("audience", e.target.value)}
          />
        </Field>
        <TagListField
          label={t("settings.site.cover")}
          help={t("settings.site.cover.help")}
          values={draft.topics_to_cover}
          onChange={(v) => set("topics_to_cover", v)}
          readOnly={!canEdit}
          emptyText={t("settings.site.none")}
        />
        <TagListField
          label={t("settings.site.avoid")}
          help={t("settings.site.avoid.help")}
          values={draft.topics_to_avoid}
          onChange={(v) => set("topics_to_avoid", v)}
          readOnly={!canEdit}
          emptyText={t("settings.site.none")}
        />
        <TagListField
          label={t("settings.site.seed")}
          help={t("settings.site.seed.help")}
          values={draft.seed_topics}
          onChange={(v) => set("seed_topics", v)}
          readOnly={!canEdit}
          emptyText={t("settings.site.none")}
        />
        <Field label={t("settings.site.imageStyle")} help={t("settings.site.imageStyle.help")}>
          <Textarea
            minRows={2}
            maxRows={6}
            maxLength={1000}
            value={draft.image_style}
            onChange={(e) => set("image_style", e.target.value)}
          />
        </Field>
        <Switch
          checked={draft.label_generated_images}
          onChange={(e) => set("label_generated_images", e.target.checked)}
          description={t("settings.site.labelImages.help")}
        >
          {t("settings.site.labelImages")}
        </Switch>
        <div className={s.stack}>
          <Field
            label={t("settings.site.ctaText")}
            help={t("settings.site.cta.help")}
            error={shown.cta}
            optional
          >
            <TextInput
              value={draft.cta?.text ?? ""}
              maxLength={300}
              onChange={(e) => set("cta", { text: e.target.value, url: draft.cta?.url ?? "" })}
            />
          </Field>
          <Field label={t("settings.site.ctaUrl")} optional>
            <TextInput
              type="url"
              inputMode="url"
              value={draft.cta?.url ?? ""}
              placeholder="https://example.com/guides"
              onChange={(e) => set("cta", { text: draft.cta?.text ?? "", url: e.target.value })}
            />
          </Field>
        </div>
      </fieldset>
      {canEdit ? (
        <div className={s.actions}>
          <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
            {t("settings.site.save")}
          </Button>
          {dirty && (
            <Button onClick={() => setEdits({})} disabled={pending}>
              {t("settings.site.discard")}
            </Button>
          )}
          {dirty && <span className={s.muted}>{t("settings.unsaved")}</span>}
        </div>
      ) : (
        <p className={s.muted}>{t("settings.readOnly")}</p>
      )}
    </form>
  );
}
