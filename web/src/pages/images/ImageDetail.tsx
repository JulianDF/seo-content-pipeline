import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { api } from "../../api/client.js";
import { errorField } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { formatBytes, formatDate, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { Dialog } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Textarea } from "../../ui/Textarea.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { describeError, useAction } from "../settings/common.js";
import { JobRunner } from "../settings/JobRunner.js";
import { TagListField } from "../settings/TagListField.js";
import s from "./images.module.css";
import { imageDetailSchema, imageOneSchema, jobStartSchema } from "./schemas.js";

const inUseSchema = z.array(z.object({ id: z.string(), title: z.string() }));

export function ImageDetail({
  id,
  canDescribe,
  onClose,
}: {
  id: string | null;
  canDescribe: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={id !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t("images.detail.title")}
      size="lg"
      dismissOnBackdrop={false}
      footer={<Button onClick={onClose}>{t("common.close")}</Button>}
    >
      {id && <DetailBody key={id} id={id} canDescribe={canDescribe} onClose={onClose} />}
    </Dialog>
  );
}

function DetailBody({
  id,
  canDescribe,
  onClose,
}: {
  id: string;
  canDescribe: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const { run: runDelete } = useAction();
  const q = useQuery({
    queryKey: qk.images.detail(id),
    queryFn: ({ signal }) => api.get(`/api/images/${id}`, imageDetailSchema, { signal }),
  });
  const [description, setDescription] = useState<string | null>(null);
  const [alt, setAlt] = useState<string | null>(null);
  const [tags, setTags] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<{
    message: string;
    articles: { id: string; title: string }[];
  } | null>(null);

  if (q.isPending) return <Skeleton lines={6} />;
  if (q.isError) {
    return (
      <Banner
        tone="danger"
        title={t("images.detail.loadFailed")}
        action={
          <Button size="sm" onClick={() => void q.refetch()}>
            {t("common.retry")}
          </Button>
        }
      >
        {describeError(q.error)}
      </Banner>
    );
  }
  const { image, used_in } = q.data;
  const d = description ?? image.description;
  const a = alt ?? image.alt_text;
  const tg = tags ?? image.tags;
  const dirty = description !== null || alt !== null || tags !== null;
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.images.all() });

  async function save() {
    setError(null);
    const res = await run(
      () =>
        api.patch(
          `/api/images/${id}`,
          {
            ...(description !== null ? { description } : {}),
            ...(alt !== null ? { alt_text: alt } : {}),
            ...(tags !== null ? { tags } : {}),
          },
          imageOneSchema,
        ),
      { toast: false },
    );
    if (res.ok) {
      setDescription(null);
      setAlt(null);
      setTags(null);
      toast.show({ tone: "success", title: t("images.detail.saved") });
      refresh();
    } else {
      setError(describeError(res.error));
    }
  }

  async function remove() {
    const res = await runDelete(() => api.send("DELETE", `/api/images/${id}`), {
      toast: false,
    });
    if (!res.ok) {
      // 409 image_in_use carries the articles that still use the image.
      setDeleteError({
        message: describeError(res.error),
        articles: errorField(res.error, "articles", inUseSchema) ?? [],
      });
      throw res.error;
    }
    refresh();
    onClose();
  }

  return (
    <div className={s.detail}>
      <div className={s.previewWrap}>
        <img
          className={s.preview}
          src={image.url}
          alt={image.alt_text}
          width={image.width ?? undefined}
          height={image.height ?? undefined}
        />
        <p className={s.rowSub}>
          {[
            image.width && image.height ? `${image.width} x ${image.height}` : null,
            formatBytes(image.bytes),
            t(`images.origin.${image.origin}`),
            formatDate(image.created_at),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {image.prompt && (
          <p className={s.rowSub}>
            {t("images.detail.prompt")}: <span className={s.prompt}>{image.prompt}</span>
          </p>
        )}
        {image.source_url && (
          <p className={s.rowSub}>
            <Link to={image.source_url} external>
              {t("images.detail.source")}
            </Link>
          </p>
        )}
      </div>
      <form
        className={s.fields}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {image.needs_description && (
          <Banner tone="warning" title={t("images.detail.needs")}>
            {canDescribe ? t("images.detail.needs.vision") : t("images.detail.needs.manual")}
          </Banner>
        )}
        <Field label={t("images.detail.description")} help={t("images.detail.description.help")}>
          <Textarea
            minRows={3}
            maxRows={8}
            value={d}
            maxLength={1000}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <Field label={t("images.detail.alt")} help={t("images.detail.alt.help")}>
          <TextInput value={a} maxLength={300} onChange={(e) => setAlt(e.target.value)} />
        </Field>
        <TagListField
          label={t("images.detail.tags")}
          values={tg}
          max={30}
          onChange={setTags}
          emptyText={t("images.detail.tags.none")}
        />
        {error && (
          <Banner tone="danger" title={t("images.detail.saveFailed")} urgent>
            {error}
          </Banner>
        )}
        <div className={s.actions}>
          <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
            {t("images.detail.save")}
          </Button>
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>
            {t("images.detail.delete")}
          </Button>
        </div>
        {canDescribe ? (
          <JobRunner
            trackKey={`images:describe:${id}`}
            title={t("images.detail.describe.job")}
            invalidate={[qk.images.all()]}
            actions={[
              {
                id: "describe",
                label: t("images.detail.describe"),
                variant: "secondary",
                start: async () =>
                  (await api.post(`/api/images/${id}/recatalogue`, {}, jobStartSchema)).job.id,
              },
            ]}
          />
        ) : (
          <p className={s.rowSub}>
            {t("images.detail.describe.unavailable")}{" "}
            <Link to="/settings/models">{t("images.goto.models")}</Link>
          </p>
        )}
        <div className={s.stack}>
          <h3 className={s.sectionTitle}>{t("images.detail.usedIn")}</h3>
          {used_in.length === 0 ? (
            <p className={s.rowSub}>{t("images.detail.unused")}</p>
          ) : (
            <ul className={s.usedList}>
              {used_in.map((u) => (
                <li key={u.id}>
                  <Link to={`/drafts/${u.id}`}>{u.title || t("images.detail.untitled")}</Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </form>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={(o) => {
          setConfirmDelete(o);
          if (!o) setDeleteError(null);
        }}
        title={t("images.detail.delete.title")}
        description={
          used_in.length > 0
            ? t("images.detail.delete.inUse", { count: used_in.length })
            : t("images.detail.delete.body")
        }
        confirmLabel={t("images.detail.delete")}
        danger
        onConfirm={remove}
      >
        {used_in.length > 0 && !deleteError && (
          <ul className={s.usedList}>
            {used_in.map((u) => (
              <li key={u.id}>
                <Link to={`/drafts/${u.id}`}>{u.title || t("images.detail.untitled")}</Link>
              </li>
            ))}
          </ul>
        )}
        {deleteError && (
          <Banner tone="danger" title={deleteError.message} urgent>
            {deleteError.articles.length > 0 && (
              <ul className={s.usedList}>
                {deleteError.articles.map((a) => (
                  <li key={a.id}>
                    <Link to={`/drafts/${a.id}`}>{a.title || t("images.detail.untitled")}</Link>
                  </li>
                ))}
              </ul>
            )}
          </Banner>
        )}
      </ConfirmDialog>
    </div>
  );
}
