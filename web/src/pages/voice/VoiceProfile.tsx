import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { useUnsaved } from "../../hooks/useUnsaved.js";
import { formatRelative, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Field } from "../../ui/Field.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tag } from "../../ui/Tag.js";
import { Textarea } from "../../ui/Textarea.js";
import { useToast } from "../../ui/Toast.js";
import { describeError, SectionLoading, useAction } from "../settings/common.js";
import s from "../settings/common.module.css";
import { JobRunner } from "../settings/JobRunner.js";
import { jobStartedSchema, setupStatusSchema, voiceSchema } from "../settings/schemas.js";
import v from "./voice.module.css";

const SOURCE = {
  upload: "settings.doc.source.upload",
  manual: "settings.doc.source.manual",
  generated: "settings.doc.source.generated",
} as const;

export function VoiceProfile({ canEdit, language }: { canEdit: boolean; language: string }) {
  const voice = useQuery({
    queryKey: qk.settings.item("voice"),
    queryFn: ({ signal }) => api.get("/api/voice", voiceSchema, { signal }),
  });
  const status = useQuery({
    queryKey: qk.settings.item("setup-status"),
    queryFn: ({ signal }) => api.get("/api/site/setup-status", setupStatusSchema, { signal }),
  });
  const modelUsable = status.data?.text_model_usable ?? false;
  const profile = voice.data?.profile ?? null;

  return (
    <section className={v.section} aria-labelledby="voice-profile-heading">
      <h2 id="voice-profile-heading" className={v.heading}>
        {t("styleGuide.voice.title")}
      </h2>
      <p className={v.muted}>{t("styleGuide.voice.description")}</p>
      {voice.isPending ? (
        <SectionLoading>
          <Skeleton lines={4} />
        </SectionLoading>
      ) : voice.isError && !voice.data ? (
        <Banner
          tone="danger"
          title={t("styleGuide.voice.loadFailed")}
          action={
            <Button size="sm" onClick={() => void voice.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(voice.error)}
        </Banner>
      ) : (
        <VoiceEditor profile={profile} canEdit={canEdit} language={language} />
      )}
      {canEdit && (
        <JobRunner
          trackKey="settings:voice:distill"
          title={t("styleGuide.voice.learning")}
          invalidate={[qk.settings.all(), qk.styleGuide.all()]}
          steps={[{ name: "distill", label: t("styleGuide.voice.step.read") }]}
          disabled={!modelUsable}
          disabledReason={
            <>
              {t("styleGuide.voice.needsModel")}{" "}
              <Link to="/settings/models">{t("settings.goto.models")}</Link>
            </>
          }
          actions={[
            {
              id: "distill",
              label: t("styleGuide.voice.learn"),
              start: async () =>
                (await api.post("/api/voice/distill", {}, jobStartedSchema)).job_id,
            },
          ]}
        />
      )}
      {canEdit && <p className={s.muted}>{t("styleGuide.voice.learn.help")}</p>}
    </section>
  );
}

function VoiceEditor({
  profile,
  canEdit,
  language,
}: {
  profile: {
    title: string;
    source: keyof typeof SOURCE;
    content: string;
    updated_at: string;
  } | null;
  canEdit: boolean;
  language: string;
}) {
  // Null until something is typed, so the box follows what is stored.
  const [edit, setEdit] = useState<string | null>(null);
  const saved = profile?.content ?? "";
  const content = edit ?? saved;
  const { run, pending } = useAction();
  const toast = useToast();
  const qc = useQueryClient();
  const dirty = content !== saved;
  useUnsaved(canEdit && dirty);

  if (!profile && !canEdit) {
    return <p className={s.muted}>{t("styleGuide.voice.none")}</p>;
  }

  async function save() {
    const res = await run(
      () =>
        api.put(
          "/api/voice",
          { content, ...(profile ? { title: profile.title } : {}) },
          voiceSchema,
        ),
      { title: t("styleGuide.voice.saveFailed") },
    );
    if (res.ok) {
      qc.setQueryData(qk.settings.item("voice"), res.value);
      setEdit(null);
      toast.show({ tone: "success", title: t("styleGuide.voice.saved") });
      void qc.invalidateQueries({ queryKey: qk.settings.all() });
      void qc.invalidateQueries({ queryKey: qk.styleGuide.all() });
    }
  }

  return (
    <form
      className={s.formWide}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {profile ? (
        <p className={s.statusLine}>
          <Tag tone={profile.source === "generated" ? "info" : "neutral"}>
            {t(SOURCE[profile.source])}
          </Tag>
          <span className={s.muted}>
            {t("settings.doc.updated", { time: formatRelative(profile.updated_at) })}
          </span>
        </p>
      ) : (
        <p className={s.muted}>{t("styleGuide.voice.none")}</p>
      )}
      <Field
        label={t("styleGuide.voice.field")}
        help={canEdit ? t("styleGuide.voice.field.help") : undefined}
      >
        <ContentScope lang={language}>
          <Textarea
            minRows={8}
            maxRows={22}
            value={content}
            readOnly={!canEdit || pending}
            onChange={(e) => setEdit(e.target.value)}
          />
        </ContentScope>
      </Field>
      {canEdit && (
        <div className={s.actions}>
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            disabled={!dirty || content.trim() === ""}
          >
            {t("styleGuide.voice.save")}
          </Button>
          {dirty && <Button onClick={() => setEdit(null)}>{t("styleGuide.discard")}</Button>}
        </div>
      )}
    </form>
  );
}
