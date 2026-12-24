import {
  MAX_SEARCH_CAP_PER_ARTICLE,
  TARGET_WORDS_MAX,
  TARGET_WORDS_MIN,
} from "@scp/shared/articles";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { api } from "../../../api/client.js";
import { qk } from "../../../api/keys.js";
import { useUnsaved } from "../../../hooks/useUnsaved.js";
import { formatNumber, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Field } from "../../../ui/Field.js";
import { Link } from "../../../ui/Link.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { Switch } from "../../../ui/Switch.js";
import { TextInput } from "../../../ui/TextInput.js";
import { useToast } from "../../../ui/Toast.js";
import { parseLength } from "../../ideas/LengthField.js";
import {
  describeError,
  Group,
  MovedToStyleGuide,
  SectionLoading,
  SectionPage,
  useAction,
} from "../common.js";
import s from "../common.module.css";
import { setupStatusSchema, type WriterSettingValue } from "../schemas.js";
import { getWriterSettings, saveWriterSettings } from "../writer.js";

export default function Writing() {
  // Old links to the example posts and guidelines, which were part of this section.
  const { hash } = useLocation();
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending: savingWriter } = useAction();
  const writer = useQuery({
    queryKey: qk.settings.item("writer"),
    queryFn: ({ signal }) => getWriterSettings(signal),
  });
  const status = useQuery({
    queryKey: qk.settings.item("setup-status"),
    queryFn: ({ signal }) => api.get("/api/site/setup-status", setupStatusSchema, { signal }),
  });

  async function saveWriter(patch: Partial<WriterSettingValue>) {
    const res = await run(() => saveWriterSettings(patch), {
      title: t("settings.writing.saveFailed"),
    });
    if (res.ok) {
      toast.show({ tone: "success", title: t("settings.writing.saved") });
      qc.setQueryData(qk.settings.item("writer"), res.value);
      // The write window on the Ideas page opens with the default length.
      if (patch.default_words !== undefined)
        void qc.invalidateQueries({ queryKey: qk.ideas.all() });
    }
    return res.ok;
  }
  const setImages = (on: boolean) => saveWriter({ auto_generate_images: on });
  if (hash === "#examples" || hash === "#guidelines") {
    return <Navigate to={`/style-guide?tab=${hash.slice(1)}`} replace />;
  }

  const failed = writer.isError && !writer.data;
  return (
    <SectionPage title={t("settings.nav.writing")} lede={t("settings.writing.lede")}>
      {writer.isPending ? (
        <SectionLoading>
          <Skeleton lines={4} />
        </SectionLoading>
      ) : failed || !writer.data ? (
        <Banner
          tone="danger"
          title={t("settings.writing.loadFailed")}
          action={
            <Button
              size="sm"
              onClick={() => {
                void writer.refetch();
              }}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(writer.error)}
        </Banner>
      ) : (
        <>
          <Group id="writer" title={t("settings.writing.group")}>
            <div className={s.form}>
              <DefaultLength
                saved={writer.data.value.default_words}
                pending={savingWriter}
                onSave={(default_words) => saveWriter({ default_words })}
              />
              <Switch
                checked={writer.data.value.auto_generate_images}
                disabled={savingWriter}
                onChange={(e) => void setImages(e.target.checked)}
                description={t("settings.writing.images.help")}
              >
                {t("settings.writing.images")}
              </Switch>
              {writer.data.value.auto_generate_images &&
                status.data &&
                !status.data.image_generation_usable && (
                  <Banner tone="warning" title={t("settings.writing.images.unavailable")}>
                    {t("settings.writing.images.unavailable.body")}{" "}
                    <Link to="/settings/models">{t("settings.goto.models")}</Link>
                  </Banner>
                )}
            </div>
          </Group>
          <Group
            id="editor"
            title={t("settings.writing.editor.group")}
            description={t("settings.writing.editor.description")}
          >
            <div className={s.form}>
              <Switch
                checked={writer.data.value.editor_edits}
                disabled={savingWriter}
                onChange={(e) => void saveWriter({ editor_edits: e.target.checked })}
                description={t("settings.writing.editor.help")}
              >
                {t("settings.writing.editor.edits")}
              </Switch>
            </div>
          </Group>
          <Research value={writer.data.value} pending={savingWriter} onSave={saveWriter} />
          <MovedToStyleGuide />
        </>
      )}
    </SectionPage>
  );
}

/** The length an article starts with when its idea sets none. */
function DefaultLength({
  saved,
  pending,
  onSave,
}: {
  saved: number;
  pending: boolean;
  onSave: (words: number) => Promise<boolean>;
}) {
  // Null until something is typed, so the box follows what is stored.
  const [edit, setEdit] = useState<string | null>(null);
  const text = edit ?? String(saved);
  const words = parseLength(text) ?? null;
  const dirty = text !== String(saved);
  useUnsaved(dirty);
  return (
    <>
      <Field
        label={t("settings.writing.length.label")}
        help={t("settings.writing.length.help")}
        error={
          words === null
            ? t("settings.writing.length.error", {
                min: formatNumber(TARGET_WORDS_MIN),
                max: formatNumber(TARGET_WORDS_MAX),
              })
            : undefined
        }
      >
        <TextInput
          inputMode="numeric"
          maxLength={5}
          suffix={t("ideas.length.unit")}
          value={text}
          onChange={(e) => setEdit(e.target.value.replaceAll(/\D/g, ""))}
        />
      </Field>
      <div className={s.actions}>
        <Button
          variant="primary"
          loading={pending}
          disabled={!dirty || words === null}
          onClick={async () => {
            if (words !== null && (await onSave(words))) setEdit(null);
          }}
        >
          {t("settings.writing.length.save")}
        </Button>
        <Button variant="quiet" disabled={!dirty || pending} onClick={() => setEdit(null)}>
          {t("settings.writing.research.revert")}
        </Button>
      </div>
    </>
  );
}

const MAX_SEARCHES = 20;

/** The web searches of the writer and the SEO specialist, and the most one article may use. Saved together. */
function Research({
  value,
  pending,
  onSave,
}: {
  value: WriterSettingValue;
  pending: boolean;
  onSave: (patch: Partial<WriterSettingValue>) => Promise<boolean>;
}) {
  const stored = {
    searches: String(value.searches_per_article),
    seo: String(value.seo_searches_per_article),
    cap: String(value.search_cap_per_article),
  };
  // Only what was typed here is held, so the rest follows what is stored.
  const [edits, setEdits] = useState<Partial<typeof stored>>({});
  const { searches, seo, cap } = { ...stored, ...edits };
  const edit = (patch: Partial<typeof stored>) => setEdits((cur) => ({ ...cur, ...patch }));
  const allowed = (v: string) =>
    v.trim() !== "" && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= MAX_SEARCHES;
  const valid = allowed(searches);
  const seoValid = allowed(seo);
  const capN = Number(cap);
  const capValid =
    cap.trim() !== "" && Number.isInteger(capN) && capN >= 0 && capN <= MAX_SEARCH_CAP_PER_ARTICLE;
  // Compared as numbers, so that "05" saved as 5 does not stay unsaved.
  const differs = (text: string, saved: number) => text.trim() === "" || Number(text) !== saved;
  const dirty =
    differs(searches, value.searches_per_article) ||
    differs(seo, value.seo_searches_per_article) ||
    differs(cap, value.search_cap_per_article);
  useUnsaved(dirty);
  const revert = () => setEdits({});
  return (
    <Group
      id="research"
      title={t("settings.writing.research.group")}
      description={t("settings.writing.research.description")}
    >
      <div className={s.form}>
        <Field
          label={t("settings.writing.searches.label")}
          help={t("settings.writing.searches.help")}
          error={valid ? undefined : t("settings.writing.searches.error")}
        >
          <TextInput
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_SEARCHES}
            step={1}
            value={searches}
            onChange={(e) => edit({ searches: e.target.value })}
          />
        </Field>
        <Field
          label={t("settings.writing.seoSearches.label")}
          help={t("settings.writing.seoSearches.help")}
          error={seoValid ? undefined : t("settings.writing.searches.error")}
        >
          <TextInput
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_SEARCHES}
            step={1}
            value={seo}
            onChange={(e) => edit({ seo: e.target.value })}
          />
        </Field>
        <Field
          label={t("settings.writing.cap.label")}
          help={t("settings.writing.cap.help")}
          error={
            capValid
              ? undefined
              : t("settings.writing.cap.error", { max: MAX_SEARCH_CAP_PER_ARTICLE })
          }
        >
          <TextInput
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_SEARCH_CAP_PER_ARTICLE}
            step={1}
            value={cap}
            onChange={(e) => edit({ cap: e.target.value })}
          />
        </Field>
        <div className={s.actions}>
          <Button
            variant="primary"
            loading={pending}
            disabled={!dirty || !valid || !seoValid || !capValid}
            onClick={async () => {
              const ok = await onSave({
                searches_per_article: Number(searches),
                seo_searches_per_article: Number(seo),
                search_cap_per_article: capN,
              });
              if (ok) setEdits({});
            }}
          >
            {t("settings.writing.research.save")}
          </Button>
          <Button variant="quiet" disabled={!dirty || pending} onClick={revert}>
            {t("settings.writing.research.revert")}
          </Button>
        </div>
      </div>
    </Group>
  );
}
