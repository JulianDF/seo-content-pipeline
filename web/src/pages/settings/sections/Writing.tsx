import {
  MAX_SEARCH_CAP_PER_ARTICLE,
  TARGET_WORDS_MAX,
  TARGET_WORDS_MIN,
} from "@scp/shared/articles";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../api/client.js";
import { qk } from "../../../api/keys.js";
import { formatNumber, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Field } from "../../../ui/Field.js";
import { Link } from "../../../ui/Link.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { Switch } from "../../../ui/Switch.js";
import { Textarea } from "../../../ui/Textarea.js";
import { TextInput } from "../../../ui/TextInput.js";
import { useToast } from "../../../ui/Toast.js";
import { parseLength } from "../../ideas/LengthField.js";
import { describeError, Group, SectionLoading, SectionPage, useAction } from "../common.js";
import s from "../common.module.css";
import {
  editorialGuidelinesSettingSchema,
  setupStatusSchema,
  type WriterSettingValue,
  writerSettingSchema,
} from "../schemas.js";
import { ExamplePosts } from "./ExamplePosts.js";

export default function Writing() {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending: savingWriter } = useAction();
  const writer = useQuery({
    queryKey: qk.settings.item("writer"),
    queryFn: ({ signal }) =>
      api.get("/api/settings/writer_settings", writerSettingSchema, { signal }),
  });
  const status = useQuery({
    queryKey: qk.settings.item("setup-status"),
    queryFn: ({ signal }) => api.get("/api/site/setup-status", setupStatusSchema, { signal }),
  });

  // Every field is always sent: the server replaces the whole value.
  async function saveWriter(patch: Partial<WriterSettingValue>) {
    if (!writer.data) return;
    const res = await run(
      () =>
        api.put(
          "/api/settings/writer_settings",
          { value: { ...writer.data.value, ...patch } },
          writerSettingSchema,
        ),
      { title: t("settings.writing.saveFailed") },
    );
    if (res.ok) {
      toast.show({ tone: "success", title: t("settings.writing.saved") });
      void qc.invalidateQueries({ queryKey: qk.settings.item("writer") });
      // The write window on the Ideas page opens with the default length.
      if (patch.default_words !== undefined)
        void qc.invalidateQueries({ queryKey: qk.ideas.all() });
    }
  }
  const setImages = (on: boolean) => saveWriter({ auto_generate_images: on });

  const failed = writer.isError;
  return (
    <SectionPage title={t("settings.nav.writing")} lede={t("settings.writing.lede")}>
      {writer.isPending ? (
        <SectionLoading>
          <Skeleton lines={4} />
        </SectionLoading>
      ) : failed ? (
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
                key={writer.data.value.default_words}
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
          <Research
            key={`${writer.data.value.searches_per_article}|${writer.data.value.seo_searches_per_article}|${writer.data.value.search_cap_per_article}`}
            value={writer.data.value}
            pending={savingWriter}
            onSave={saveWriter}
          />
          <Group
            id="examples"
            title={t("settings.writing.examples.group")}
            description={t("settings.writing.examples.description")}
          >
            <ExamplePosts
              selected={writer.data.value.exemplar_post_ids}
              disabled={savingWriter}
              onChange={(ids) => void saveWriter({ exemplar_post_ids: ids })}
            />
          </Group>
          <Guidelines />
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
  onSave: (words: number) => Promise<void>;
}) {
  const [text, setText] = useState(String(saved));
  const words = parseLength(text) ?? null;
  const dirty = text !== String(saved);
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
          onChange={(e) => setText(e.target.value.replaceAll(/\D/g, ""))}
        />
      </Field>
      <div className={s.actions}>
        <Button
          variant="primary"
          loading={pending}
          disabled={!dirty || words === null}
          onClick={() => {
            if (words !== null) void onSave(words);
          }}
        >
          {t("settings.writing.length.save")}
        </Button>
        <Button variant="quiet" disabled={!dirty || pending} onClick={() => setText(String(saved))}>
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
  onSave: (patch: Partial<WriterSettingValue>) => Promise<void>;
}) {
  const [searches, setSearches] = useState(String(value.searches_per_article));
  const [seo, setSeo] = useState(String(value.seo_searches_per_article));
  const [cap, setCap] = useState(String(value.search_cap_per_article));
  const allowed = (v: string) =>
    v.trim() !== "" && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= MAX_SEARCHES;
  const valid = allowed(searches);
  const seoValid = allowed(seo);
  const capN = Number(cap);
  const capValid =
    cap.trim() !== "" && Number.isInteger(capN) && capN >= 0 && capN <= MAX_SEARCH_CAP_PER_ARTICLE;
  const dirty =
    searches !== String(value.searches_per_article) ||
    seo !== String(value.seo_searches_per_article) ||
    cap !== String(value.search_cap_per_article);
  const revert = () => {
    setSearches(String(value.searches_per_article));
    setSeo(String(value.seo_searches_per_article));
    setCap(String(value.search_cap_per_article));
  };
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
            onChange={(e) => setSearches(e.target.value)}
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
            onChange={(e) => setSeo(e.target.value)}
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
            onChange={(e) => setCap(e.target.value)}
          />
        </Field>
        <div className={s.actions}>
          <Button
            variant="primary"
            loading={pending}
            disabled={!dirty || !valid || !seoValid || !capValid}
            onClick={() =>
              void onSave({
                searches_per_article: Number(searches),
                seo_searches_per_article: Number(seo),
                search_cap_per_article: capN,
              })
            }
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

/** The site's editorial guidelines: free text the writer and the editor both read. */
function Guidelines() {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const q = useQuery({
    queryKey: qk.settings.item("editorial-guidelines"),
    queryFn: ({ signal }) =>
      api.get("/api/settings/editorial_guidelines", editorialGuidelinesSettingSchema, { signal }),
  });
  return (
    <Group
      id="guidelines"
      title={t("settings.writing.guidelines.group")}
      description={t("settings.writing.guidelines.description")}
    >
      {q.isPending ? (
        <SectionLoading>
          <Skeleton lines={5} />
        </SectionLoading>
      ) : q.isError ? (
        <Banner
          tone="danger"
          title={t("settings.writing.loadFailed")}
          action={
            <Button size="sm" onClick={() => void q.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(q.error)}
        </Banner>
      ) : (
        <GuidelinesForm
          key={JSON.stringify(q.data.value)}
          saved={q.data.value.text}
          pending={pending}
          onSave={async (text) => {
            const res = await run(
              () =>
                api.put(
                  "/api/settings/editorial_guidelines",
                  { value: { text } },
                  editorialGuidelinesSettingSchema,
                ),
              { title: t("settings.writing.saveFailed") },
            );
            if (res.ok) {
              toast.show({ tone: "success", title: t("settings.writing.saved") });
              void qc.invalidateQueries({ queryKey: qk.settings.item("editorial-guidelines") });
            }
          }}
        />
      )}
    </Group>
  );
}

function GuidelinesForm({
  saved,
  pending,
  onSave,
}: {
  saved: string;
  pending: boolean;
  onSave: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(saved);
  const dirty = text.trim() !== saved.trim();
  return (
    <div className={s.form}>
      <Field
        label={t("settings.writing.guidelines.label")}
        help={t("settings.writing.guidelines.help")}
      >
        <Textarea
          value={text}
          minRows={10}
          maxLength={20000}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <div className={s.actions}>
        <Button
          variant="primary"
          loading={pending}
          disabled={!dirty}
          onClick={() => void onSave(text)}
        >
          {t("settings.writing.guidelines.save")}
        </Button>
        <Button variant="quiet" disabled={!dirty || pending} onClick={() => setText(saved)}>
          {t("settings.writing.guidelines.revert")}
        </Button>
      </div>
      <p className={s.muted}>
        <Link to="/style-guide">{t("settings.writing.guidelines.styleLink")}</Link>
        {" · "}
        <Link to="/playbook">{t("settings.writing.guidelines.playbookLink")}</Link>
      </p>
    </div>
  );
}
