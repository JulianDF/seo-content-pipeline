import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { useUnsaved } from "../../hooks/useUnsaved.js";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Textarea } from "../../ui/Textarea.js";
import { useToast } from "../../ui/Toast.js";
import { describeError, SectionLoading, useAction } from "../settings/common.js";
import s from "../settings/common.module.css";
import { editorialGuidelinesSettingSchema } from "../settings/schemas.js";
import v from "./voice.module.css";

/** The site's editorial guidelines: free text the writer and the editor both read. */
export function Guidelines() {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const q = useQuery({
    queryKey: qk.settings.item("editorial-guidelines"),
    queryFn: ({ signal }) =>
      api.get("/api/settings/editorial_guidelines", editorialGuidelinesSettingSchema, { signal }),
  });
  return (
    <section className={v.section} aria-labelledby="guidelines-heading">
      <h2 id="guidelines-heading" className={v.heading}>
        {t("styleGuide.guidelines.title")}
      </h2>
      <p className={v.muted}>{t("styleGuide.guidelines.description")}</p>
      {q.isPending ? (
        <SectionLoading>
          <Skeleton lines={5} />
        </SectionLoading>
      ) : q.isError && !q.data ? (
        <Banner
          tone="danger"
          title={t("styleGuide.guidelines.loadFailed")}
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
              { title: t("styleGuide.guidelines.saveFailed") },
            );
            if (res.ok) {
              qc.setQueryData(qk.settings.item("editorial-guidelines"), res.value);
              toast.show({ tone: "success", title: t("styleGuide.guidelines.saved") });
              void qc.invalidateQueries({ queryKey: qk.settings.item("editorial-guidelines") });
            }
            return res.ok;
          }}
        />
      )}
    </section>
  );
}

function GuidelinesForm({
  saved,
  pending,
  onSave,
}: {
  saved: string;
  pending: boolean;
  onSave: (text: string) => Promise<boolean>;
}) {
  // Null until something is typed, so the box follows what is stored.
  const [edit, setEdit] = useState<string | null>(null);
  const text = edit ?? saved;
  const dirty = text.trim() !== saved.trim();
  useUnsaved(dirty);
  return (
    <div className={s.form}>
      <Field label={t("styleGuide.guidelines.label")} help={t("styleGuide.guidelines.help")}>
        <Textarea
          value={text}
          minRows={10}
          maxLength={20000}
          readOnly={pending}
          onChange={(e) => setEdit(e.target.value)}
        />
      </Field>
      <div className={s.actions}>
        <Button
          variant="primary"
          loading={pending}
          disabled={!dirty}
          onClick={async () => {
            if (await onSave(text)) setEdit(null);
          }}
        >
          {t("styleGuide.guidelines.save")}
        </Button>
        <Button variant="quiet" disabled={!dirty || pending} onClick={() => setEdit(null)}>
          {t("styleGuide.guidelines.revert")}
        </Button>
      </div>
      <p className={s.muted}>
        <Link to="/playbook">{t("styleGuide.guidelines.playbookLink")}</Link>
      </p>
    </div>
  );
}
