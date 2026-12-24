import { DOCUMENT_KINDS, type DocumentKind } from "@scp/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { formatRelative, t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { ConfirmDialog } from "../../../../ui/ConfirmDialog.js";
import { Dialog, DialogCancel } from "../../../../ui/Dialog.js";
import { EmptyState } from "../../../../ui/EmptyState.js";
import { Field } from "../../../../ui/Field.js";
import { FileDrop, type FileDropResult } from "../../../../ui/FileDrop.js";
import { List, ListItem } from "../../../../ui/List.js";
import { Select } from "../../../../ui/Select.js";
import { Skeleton } from "../../../../ui/Skeleton.js";
import { Tag } from "../../../../ui/Tag.js";
import { Textarea } from "../../../../ui/Textarea.js";
import { TextInput } from "../../../../ui/TextInput.js";
import { describeError, Group, SectionLoading, useAction } from "../../common.js";
import s from "../../common.module.css";
import { type DocumentMeta, documentFullSchema, documentListSchema } from "../../schemas.js";

const KIND_LABEL = {
  brand_brief: "settings.doc.kind.brand_brief",
  voice_profile: "settings.doc.kind.voice_profile",
  other: "settings.doc.kind.other",
} as const;
const SOURCE_LABEL = {
  upload: "settings.doc.source.upload",
  manual: "settings.doc.source.manual",
  generated: "settings.doc.source.generated",
} as const;

const ACCEPT = {
  mime: [
    "text/plain",
    "text/markdown",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt",
    ".md",
    ".docx",
    "",
  ],
  label: ".txt, .md or .docx",
};
const MAX_BYTES = 10 * 1024 * 1024;

type Editing = { mode: "new" } | { mode: "edit"; id: string } | null;

export function Documents({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: qk.settings.item("documents"),
    queryFn: ({ signal }) => api.get("/api/site/documents", documentListSchema, { signal }),
  });
  const [editing, setEditing] = useState<Editing>(null);
  const [toDelete, setToDelete] = useState<DocumentMeta | null>(null);
  const [uploadKind, setUploadKind] = useState<DocumentKind>("brand_brief");
  const [uploadTitle, setUploadTitle] = useState("");
  const [results, setResults] = useState<FileDropResult[]>([]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.settings.item("documents") });
    void qc.invalidateQueries({ queryKey: qk.settings.item("setup-status") });
  };
  const { run: runDelete } = useAction();

  async function upload(files: File[]) {
    setResults(files.map((f) => ({ name: f.name, size: f.size, status: "uploading" })));
    for (const file of files) {
      try {
        await api.upload("/api/site/documents", file, documentFullSchema, {
          fields: {
            kind: uploadKind,
            ...(uploadTitle.trim() !== "" && files.length === 1
              ? { title: uploadTitle.trim() }
              : {}),
          },
        });
        setResults((r) => r.map((x) => (x.name === file.name ? { ...x, status: "done" } : x)));
      } catch (err) {
        setResults((r) =>
          r.map((x) =>
            x.name === file.name ? { ...x, status: "error", message: describeError(err) } : x,
          ),
        );
      }
    }
    setUploadTitle("");
    refresh();
  }

  const docs = (list.data?.documents ?? []).filter((d) => d.kind !== "voice_profile");

  return (
    <Group
      id="documents"
      title={t("settings.doc.title")}
      description={t("settings.doc.description")}
      actions={
        canEdit ? (
          <Button onClick={() => setEditing({ mode: "new" })}>{t("settings.doc.new")}</Button>
        ) : undefined
      }
    >
      {list.isPending ? (
        <SectionLoading>
          <Skeleton lines={3} />
        </SectionLoading>
      ) : list.isError ? (
        <Banner
          tone="danger"
          title={t("settings.doc.loadFailed")}
          action={
            <Button size="sm" onClick={() => void list.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(list.error)}
        </Banner>
      ) : docs.length === 0 ? (
        <EmptyState title={t("settings.doc.empty.title")} as="h4">
          {t("settings.doc.empty.body")}
        </EmptyState>
      ) : (
        <List aria-label={t("settings.doc.title")}>
          {docs.map((d) => (
            <ListItem
              key={d.id}
              title={d.title}
              onClick={() => setEditing({ mode: "edit", id: d.id })}
              description={
                <>
                  {t(KIND_LABEL[d.kind])} · {t(SOURCE_LABEL[d.source])} ·{" "}
                  {t("settings.doc.length", { count: d.length })}
                </>
              }
              meta={formatRelative(d.updated_at)}
              trailing={
                canEdit ? (
                  <Button size="sm" variant="quiet" onClick={() => setToDelete(d)}>
                    {t("settings.doc.delete")}
                  </Button>
                ) : undefined
              }
              leading={
                <Tag tone={d.kind === "brand_brief" ? "accent" : "neutral"}>
                  {t(KIND_LABEL[d.kind])}
                </Tag>
              }
            />
          ))}
        </List>
      )}

      {canEdit && (
        <div className={s.form}>
          <h4 className={s.groupTitle}>{t("settings.doc.upload.title")}</h4>
          <div className={s.twoCol}>
            <Field label={t("settings.doc.upload.kind")}>
              <Select
                value={uploadKind}
                onChange={(e) => setUploadKind(e.target.value as DocumentKind)}
              >
                {DOCUMENT_KINDS.filter((k) => k !== "voice_profile").map((k) => (
                  <option key={k} value={k}>
                    {t(KIND_LABEL[k])}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("settings.doc.upload.name")} optional>
              <TextInput
                value={uploadTitle}
                maxLength={200}
                onChange={(e) => setUploadTitle(e.target.value)}
              />
            </Field>
          </div>
          <FileDrop
            accept={ACCEPT}
            maxBytes={MAX_BYTES}
            multiple
            onFiles={(f) => void upload(f)}
            results={results}
          />
          <p className={s.muted}>{t("settings.doc.upload.note")}</p>
        </div>
      )}

      <DocumentDialog
        editing={editing}
        canEdit={canEdit}
        onClose={() => setEditing(null)}
        onSaved={refresh}
      />
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(o) => {
          if (!o) setToDelete(null);
        }}
        title={t("settings.doc.delete.title", { name: toDelete?.title ?? "" })}
        description={t("settings.doc.delete.body")}
        confirmLabel={t("settings.doc.delete")}
        danger
        onConfirm={async () => {
          if (!toDelete) return;
          const res = await runDelete(
            () => api.send("DELETE", `/api/site/documents/${toDelete.id}`),
            {
              title: t("settings.doc.deleteFailed"),
            },
          );
          if (!res.ok) throw res.error;
          refresh();
        }}
      />
    </Group>
  );
}

function DocumentDialog({
  editing,
  canEdit,
  onClose,
  onSaved,
}: {
  editing: Editing;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const id = editing?.mode === "edit" ? editing.id : null;
  const [dirty, setDirty] = useState(false);
  const detail = useQuery({
    queryKey: qk.settings.item("document", id),
    enabled: id !== null,
    queryFn: ({ signal }) => api.get(`/api/site/documents/${id}`, documentFullSchema, { signal }),
  });
  return (
    <Dialog
      open={editing !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={editing?.mode === "new" ? t("settings.doc.new") : t("settings.doc.edit")}
      size="lg"
      dirty={dirty}
      dismissOnBackdrop={false}
    >
      {editing?.mode === "edit" && detail.isPending ? (
        <SectionLoading>
          <Skeleton lines={5} />
        </SectionLoading>
      ) : editing?.mode === "edit" && detail.isError && !detail.data ? (
        <Banner tone="danger" title={t("settings.doc.loadFailed")}>
          {describeError(detail.error)}
        </Banner>
      ) : editing ? (
        <DocumentForm
          key={id ?? "new"}
          id={id}
          initial={detail.data?.document}
          canEdit={canEdit}
          onDirtyChange={setDirty}
          onClose={onClose}
          onSaved={() => {
            onSaved();
            if (id) void detail.refetch();
          }}
        />
      ) : null}
    </Dialog>
  );
}

function DocumentForm({
  id,
  initial,
  canEdit,
  onDirtyChange,
  onClose,
  onSaved,
}: {
  onDirtyChange: (dirty: boolean) => void;
  id: string | null;
  initial: (DocumentMeta & { content: string }) | undefined;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [kind, setKind] = useState<DocumentKind>(initial?.kind ?? "brand_brief");
  const [content, setContent] = useState(initial?.content ?? "");
  const { run, pending } = useAction();
  const [error, setError] = useState<string | null>(null);
  const bytes = new Blob([content]).size;
  const tooLarge = bytes > 500 * 1024;
  const valid = title.trim() !== "" && !tooLarge;
  const dirty =
    canEdit &&
    (title !== (initial?.title ?? "") ||
      kind !== (initial?.kind ?? "brand_brief") ||
      content !== (initial?.content ?? ""));
  useUnsaved(dirty);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  async function save() {
    setError(null);
    const body = { kind, title: title.trim(), content };
    const res = await run(
      () =>
        id
          ? api.put(`/api/site/documents/${id}`, body, documentFullSchema)
          : api.post("/api/site/documents", body, documentFullSchema),
      { toast: false },
    );
    if (res.ok) {
      onSaved();
      onClose();
    } else {
      setError(describeError(res.error));
    }
  }

  return (
    <form
      className={s.stack}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {initial && (
        <p className={s.muted}>
          {t(SOURCE_LABEL[initial.source])} ·{" "}
          {t("settings.doc.updated", { time: formatRelative(initial.updated_at) })}
          {canEdit && initial.source !== "manual" ? ` · ${t("settings.doc.editNote")}` : ""}
        </p>
      )}
      <fieldset className={s.plainFieldset} disabled={!canEdit || pending}>
        <div className={s.twoCol}>
          <Field label={t("settings.doc.field.title")}>
            <TextInput value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t("settings.doc.field.kind")}>
            <Select value={kind} onChange={(e) => setKind(e.target.value as DocumentKind)}>
              {DOCUMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(KIND_LABEL[k])}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          label={t("settings.doc.field.content")}
          error={tooLarge ? t("settings.doc.tooLarge") : undefined}
        >
          <Textarea
            minRows={10}
            maxRows={22}
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
        </Field>
      </fieldset>
      {error && (
        <Banner tone="danger" urgent>
          {error}
        </Banner>
      )}
      <div className={s.actions}>
        {canEdit && (
          <Button type="submit" variant="primary" loading={pending} disabled={!valid}>
            {t("settings.doc.save")}
          </Button>
        )}
        <DialogCancel disabled={pending}>
          {canEdit ? t("common.cancel") : t("common.close")}
        </DialogCancel>
      </div>
    </form>
  );
}
