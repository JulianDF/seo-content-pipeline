import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { qk } from "../../api/keys.js";
import { useUnsaved } from "../../hooks/useUnsaved.js";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Field } from "../../ui/Field.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Textarea } from "../../ui/Textarea.js";
import { useToast } from "../../ui/Toast.js";
import { describeError } from "../settings/common.js";
import s from "../settings/common.module.css";
import { useSaveProfile, useSiteProfile } from "../settings/profile.js";
import v from "./voice.module.css";

/** The voice notes of the site profile. Admins edit them; editors read them. */
export function VoiceNotes({ canEdit, language }: { canEdit: boolean; language: string }) {
  const profile = useSiteProfile();
  const { save, pending } = useSaveProfile();
  const toast = useToast();
  const qc = useQueryClient();
  // Null until something is typed, so the box follows what is stored.
  const [edit, setEdit] = useState<string | null>(null);
  const saved = profile.data?.profile.voice_notes ?? "";
  const dirty = edit !== null && edit !== saved;
  useUnsaved(canEdit && dirty);

  async function submit() {
    if (edit === null) return;
    const ok = await save({ voice_notes: edit }, t("styleGuide.voiceNotes.saveFailed"));
    if (!ok) return;
    setEdit(null);
    toast.show({ tone: "success", title: t("styleGuide.voiceNotes.saved") });
    void qc.invalidateQueries({ queryKey: qk.styleGuide.all() });
  }

  return (
    <section className={v.section} aria-labelledby="voice-notes-heading">
      <h2 id="voice-notes-heading" className={v.heading}>
        {t("styleGuide.voiceNotes.title")}
      </h2>
      <p className={v.muted}>{t("styleGuide.voiceNotes.description")}</p>
      {!profile.data ? (
        profile.isError ? (
          <Banner
            tone="danger"
            title={t("styleGuide.voiceNotes.loadFailed")}
            action={
              <Button size="sm" onClick={() => void profile.refetch()}>
                {t("common.retry")}
              </Button>
            }
          >
            {describeError(profile.error)}
          </Banner>
        ) : (
          <Skeleton lines={3} />
        )
      ) : !canEdit && saved === "" ? (
        <p className={v.muted}>{t("styleGuide.voiceNotes.none")}</p>
      ) : (
        <form
          className={s.formWide}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label={t("styleGuide.voiceNotes.title")}>
            <ContentScope lang={language}>
              <Textarea
                minRows={3}
                maxRows={8}
                maxLength={5000}
                value={edit ?? saved}
                readOnly={!canEdit || pending}
                onChange={(e) => setEdit(e.target.value)}
              />
            </ContentScope>
          </Field>
          {canEdit && (
            <div className={s.actions}>
              <Button type="submit" loading={pending} disabled={!dirty}>
                {t("styleGuide.voiceNotes.save")}
              </Button>
              {dirty && (
                <Button variant="quiet" disabled={pending} onClick={() => setEdit(null)}>
                  {t("styleGuide.discard")}
                </Button>
              )}
            </div>
          )}
        </form>
      )}
    </section>
  );
}
