import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { useCurrentUser } from "../../auth/auth.js";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { useArticleExperimentTags, useExperiments } from "./api.js";
import s from "./ExperimentTags.module.css";

const tagResultSchema = z.object({ id: z.string() }).loose();

/** The group of one article in each custom experiment. Admins set it, everyone reads it. */
export function ExperimentTags({ articleId }: { articleId: string }) {
  const user = useCurrentUser();
  const experiments = useExperiments();
  const tags = useArticleExperimentTags(articleId);
  const custom = (experiments.data?.experiments ?? []).filter((e) => e.dimension === "custom");

  if (experiments.isPending || tags.isPending) return <Skeleton lines={2} />;
  if (experiments.isError || tags.isError) {
    return (
      <Banner tone="warning" title={t("published.tags.loadFailed")}>
        <Button
          size="sm"
          onClick={() => {
            void experiments.refetch();
            void tags.refetch();
          }}
        >
          {t("common.retry")}
        </Button>
      </Banner>
    );
  }
  if (custom.length === 0 && user.role !== "admin") return null;

  return (
    <section className={s.root} aria-labelledby="pub-tags">
      <h2 id="pub-tags" className={s.title}>
        {t("published.tags.title")}
      </h2>
      <p className={s.help}>
        {custom.length === 0 ? t("published.tags.noExperiments") : t("published.tags.help")}
      </p>
      {custom.length > 0 && user.role !== "admin" && (
        <p className={s.help}>{t("published.tags.readOnly")}</p>
      )}
      <ul className="list-reset">
        {custom.map((e) => (
          <li key={e.id}>
            <TagRow
              articleId={articleId}
              experimentId={e.id}
              name={e.name}
              current={tags.data[e.id] ?? null}
              canEdit={user.role === "admin"}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function TagRow({
  articleId,
  experimentId,
  name,
  current,
  canEdit,
}: {
  articleId: string;
  experimentId: string;
  name: string;
  current: string | null;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const showError = useApiErrorToast();
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? current ?? "";
  const save = useMutation({
    mutationFn: (next: string | null) =>
      api.patch(
        `/api/articles/${articleId}/experiment-tag`,
        { experiment_id: experimentId, value: next },
        tagResultSchema,
      ),
    onSuccess: (_r, next) => {
      setDraft(null);
      toast.show({
        tone: "success",
        title: next === null ? t("published.tags.removed") : t("published.tags.saved"),
      });
      void qc.invalidateQueries({ queryKey: qk.articles.experimentTags(articleId) });
      void qc.invalidateQueries({ queryKey: qk.experiments.all() });
    },
    onError: (err) => showError(err, { title: t("published.tags.failed") }),
  });

  if (!canEdit) {
    return (
      <p className={s.readRow}>
        <strong>{name}</strong>: {current ?? t("published.tags.none")}
      </p>
    );
  }
  const trimmed = value.trim();
  return (
    <form
      className={s.row}
      onSubmit={(e) => {
        e.preventDefault();
        if (trimmed !== "" && trimmed !== current) save.mutate(trimmed);
      }}
    >
      <Field label={t("published.tags.group", { name })} className={s.field}>
        <TextInput
          size="sm"
          value={value}
          maxLength={100}
          onChange={(e) => setDraft(e.target.value)}
        />
      </Field>
      <Button
        type="submit"
        size="sm"
        loading={save.isPending && save.variables !== null}
        disabled={trimmed === "" || trimmed === current}
      >
        {t("published.tags.save")}
      </Button>
      {current !== null && (
        <Button
          size="sm"
          variant="quiet"
          loading={save.isPending && save.variables === null}
          onClick={() => save.mutate(null)}
        >
          {t("published.tags.remove")}
        </Button>
      )}
    </form>
  );
}
