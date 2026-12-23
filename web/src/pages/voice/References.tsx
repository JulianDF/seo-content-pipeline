import { MAX_REFERENCE_TEXT_CHARS, MAX_REFERENCE_TEXTS } from "@scp/shared/style-guide";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Pin, PinOff, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { ApiError, api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { formatNumber, hasMessage, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Checkbox } from "../../ui/Checkbox.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Field } from "../../ui/Field.js";
import { Link } from "../../ui/Link.js";
import { RadioGroup } from "../../ui/RadioGroup.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tag } from "../../ui/Tag.js";
import { Textarea } from "../../ui/Textarea.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { type ReferenceT, referenceResponseSchema, useReferences } from "./api.js";
import s from "./voice.module.css";

/** The sentence for a failed add or save: this page's wording for the codes the server names. */
function referenceError(err: unknown): string {
  if (err instanceof ApiError) {
    const key = `styleGuide.refs.error.${err.code}`;
    if (hasMessage(key)) return t(key);
    if (err.serverMessage && err.status < 500) return err.serverMessage;
  }
  return t("styleGuide.refs.addFailed");
}

type FormValues = {
  label: string;
  note: string;
  mode: "text" | "url";
  text: string;
  url: string;
  pinned: boolean;
};

function ReferenceDialog({
  existing,
  pinFull = false,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  /** The text being edited, or undefined when adding. */
  existing?: ReferenceT | undefined;
  /** No room for another pinned example. */
  pinFull?: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (v: FormValues) => void;
}) {
  const editing = existing !== undefined;
  const formId = useId();
  const [v, setV] = useState<FormValues>({
    label: existing?.label ?? "",
    note: existing?.note ?? "",
    mode: "text",
    text: existing?.text ?? "",
    url: "",
    pinned: !pinFull,
  });
  const [touched, setTouched] = useState(false);
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) =>
    setV((old) => ({ ...old, [key]: value }));

  const urlOk = /^https?:\/\/\S+$/i.test(v.url.trim());
  const errors = {
    label: v.label.trim() === "" ? t("styleGuide.refs.labelRequired") : undefined,
    text:
      (editing || v.mode === "text") && v.text.trim() === ""
        ? t("styleGuide.refs.textRequired")
        : undefined,
    url: !editing && v.mode === "url" && !urlOk ? t("styleGuide.refs.urlRequired") : undefined,
  };
  const invalid = Boolean(errors.label || errors.text || errors.url);

  function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!invalid) onSubmit(v);
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={editing ? t("styleGuide.refs.editTitle") : t("styleGuide.refs.addTitle")}
      description={editing ? undefined : t("styleGuide.refs.addDescription")}
      size="lg"
      dismissOnBackdrop={false}
      busy={busy}
      dirty={
        v.label !== (existing?.label ?? "") ||
        v.note !== (existing?.note ?? "") ||
        v.text !== (existing?.text ?? "") ||
        v.url !== ""
      }
      footer={
        <>
          <DialogCancel>{t("common.cancel")}</DialogCancel>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {editing ? t("styleGuide.refs.editSave") : t("styleGuide.refs.addConfirm")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className={s.form}>
        {error && <Banner tone="danger" title={error} />}
        <Field
          label={t("styleGuide.refs.label")}
          help={t("styleGuide.refs.labelHelp")}
          error={touched ? errors.label : undefined}
        >
          <TextInput
            value={v.label}
            maxLength={200}
            onChange={(e) => set("label", e.target.value)}
          />
        </Field>
        {!editing && (
          <RadioGroup
            name="reference-mode"
            legend={t("styleGuide.refs.how")}
            orientation="horizontal"
            value={v.mode}
            onChange={(m) => set("mode", m === "url" ? "url" : "text")}
            options={[
              { value: "text", label: t("styleGuide.refs.howText") },
              { value: "url", label: t("styleGuide.refs.howUrl") },
            ]}
          />
        )}
        {!editing && v.mode === "url" ? (
          <Field
            label={t("styleGuide.refs.url")}
            help={t("styleGuide.refs.urlHelp")}
            error={touched ? errors.url : undefined}
          >
            <TextInput
              type="url"
              inputMode="url"
              dir="ltr"
              value={v.url}
              maxLength={2000}
              onChange={(e) => set("url", e.target.value)}
            />
          </Field>
        ) : (
          <Field
            label={t("styleGuide.refs.text")}
            help={t("styleGuide.refs.textHelp", { max: formatNumber(MAX_REFERENCE_TEXT_CHARS) })}
            error={touched ? errors.text : undefined}
          >
            <Textarea
              value={v.text}
              minRows={8}
              maxLength={MAX_REFERENCE_TEXT_CHARS}
              onChange={(e) => set("text", e.target.value)}
            />
          </Field>
        )}
        <Field label={t("styleGuide.refs.note")} help={t("styleGuide.refs.noteHelp")} optional>
          <TextInput value={v.note} maxLength={500} onChange={(e) => set("note", e.target.value)} />
        </Field>
        {!editing && (
          <Checkbox
            checked={v.pinned}
            disabled={pinFull}
            onChange={(e) => set("pinned", e.target.checked)}
          >
            {t("styleGuide.refs.pinOnAdd")}
          </Checkbox>
        )}
      </form>
    </Dialog>
  );
}

/**
 * Texts added by hand as examples of voice. Anyone can read them; only an admin changes them.
 */
export function References({
  isAdmin,
  lang,
  pinFull,
}: {
  isAdmin: boolean;
  lang: string;
  pinFull: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const showError = useApiErrorToast();
  const refs = useReferences();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ReferenceT | null>(null);
  const [deleting, setDeleting] = useState<ReferenceT | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const refresh = () => void qc.invalidateQueries({ queryKey: qk.styleGuide.references() });

  const add = useMutation({
    mutationFn: (v: FormValues) =>
      api.post(
        "/api/voice/references",
        {
          label: v.label.trim(),
          note: v.note.trim(),
          pinned: v.pinned,
          ...(v.mode === "url" ? { url: v.url.trim() } : { text: v.text.trim() }),
        },
        referenceResponseSchema,
      ),
    onSuccess: () => {
      setAdding(false);
      setFormError(null);
      refresh();
      toast.show({ tone: "success", title: t("styleGuide.refs.added") });
    },
    onError: (err) => setFormError(referenceError(err)),
  });

  const save = useMutation({
    mutationFn: (v: { id: string; body: Record<string, unknown> }) =>
      api.patch(`/api/voice/references/${v.id}`, v.body, referenceResponseSchema),
    onSuccess: (_res, v) => {
      refresh();
      if (editing && editing.id === v.id && "label" in v.body) {
        setEditing(null);
        setFormError(null);
        toast.show({ tone: "success", title: t("styleGuide.refs.saved") });
      }
    },
    onError: (err, v) => {
      if (err instanceof ApiError && err.status === 404) refresh();
      if ("label" in v.body) setFormError(referenceError(err));
      else showError(err, { title: t("styleGuide.refs.pinFailed") });
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.send("DELETE", `/api/voice/references/${id}`),
    onSuccess: () => {
      refresh();
      toast.show({ tone: "success", title: t("styleGuide.refs.deleted") });
    },
  });

  const list = refs.data?.references ?? [];
  const full = list.length >= MAX_REFERENCE_TEXTS;

  return (
    <section className={s.section} aria-labelledby="refs-heading">
      <h2 id="refs-heading" className={s.heading}>
        {t("styleGuide.refs.textsHeading")}
      </h2>

      {refs.isPending ? (
        <Skeleton variant="text" lines={3} />
      ) : refs.isError ? (
        <Banner
          tone="danger"
          action={
            <Button size="sm" onClick={() => void refs.refetch()}>
              {t("styleGuide.retry")}
            </Button>
          }
        >
          {t("styleGuide.refs.loadFailed")}
        </Banner>
      ) : list.length === 0 ? (
        <EmptyState title={t("styleGuide.refs.empty.title")}>
          {isAdmin ? t("styleGuide.refs.empty.body") : null}
        </EmptyState>
      ) : (
        <>
          <p className={s.muted}>
            {t("styleGuide.refs.count", {
              count: list.length,
              max: MAX_REFERENCE_TEXTS,
            })}
          </p>
          <ul className={s.list}>
            {list.map((r) => (
              <li key={r.id} className={s.item}>
                <div className={s.main}>
                  <div className={s.head}>
                    <ContentScope lang={lang} as="span" className={s.refLabel}>
                      {r.label}
                    </ContentScope>
                    <Tag tone={r.pinned ? "accent" : "neutral"}>
                      {r.pinned ? t("styleGuide.refs.pinned") : t("styleGuide.refs.notPinned")}
                    </Tag>
                    <span className={s.muted}>
                      {t("styleGuide.refs.words", { count: formatNumber(r.word_count) })}
                    </span>
                  </div>
                  <p className={s.muted}>
                    {r.source_url ? (
                      <>
                        {t("styleGuide.refs.fetched")}{" "}
                        <Link to={r.source_url} external>
                          {r.source_url}
                        </Link>
                      </>
                    ) : (
                      t("styleGuide.refs.pasted")
                    )}
                  </p>
                  {r.note && (
                    <p>
                      <span className={s.label}>{t("styleGuide.refs.noteLabel")}</span> {r.note}
                    </p>
                  )}
                  <details className={s.details}>
                    <summary className={s.summary}>{t("styleGuide.refs.preview")}</summary>
                    <ContentScope lang={lang} as="pre" className={s.prompt}>
                      {r.text}
                    </ContentScope>
                  </details>
                </div>
                {isAdmin && (
                  <div className={s.actions}>
                    <Button
                      size="sm"
                      variant="quiet"
                      icon={r.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                      disabled={!r.pinned && pinFull}
                      aria-label={t(
                        r.pinned ? "styleGuide.refs.unpinLabel" : "styleGuide.refs.pinLabel",
                        {
                          label: r.label,
                        },
                      )}
                      loading={
                        save.isPending &&
                        save.variables?.id === r.id &&
                        !("label" in save.variables.body)
                      }
                      onClick={() => save.mutate({ id: r.id, body: { pinned: !r.pinned } })}
                    >
                      {r.pinned ? t("styleGuide.refs.unpin") : t("styleGuide.refs.pin")}
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      icon={<Pencil aria-hidden="true" />}
                      aria-label={t("styleGuide.refs.editLabel", { label: r.label })}
                      onClick={() => {
                        setFormError(null);
                        setEditing(r);
                      }}
                    >
                      {t("styleGuide.refs.edit")}
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      icon={<Trash2 aria-hidden="true" />}
                      aria-label={t("styleGuide.refs.deleteLabel", { label: r.label })}
                      onClick={() => setDeleting(r)}
                    >
                      {t("styleGuide.refs.delete")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {isAdmin && (
        <div>
          <Button
            icon={<Plus aria-hidden="true" />}
            disabled={full}
            onClick={() => {
              setFormError(null);
              setAdding(true);
            }}
          >
            {t("styleGuide.refs.add")}
          </Button>
          {full && <p className={s.muted}>{t("styleGuide.refs.error.too_many")}</p>}
        </div>
      )}

      {adding && (
        <ReferenceDialog
          pinFull={pinFull}
          busy={add.isPending}
          error={formError}
          onClose={() => setAdding(false)}
          onSubmit={(v) => {
            setFormError(null);
            add.mutate(v);
          }}
        />
      )}
      {editing && (
        <ReferenceDialog
          existing={editing}
          busy={save.isPending}
          error={formError}
          onClose={() => setEditing(null)}
          onSubmit={(v) => {
            setFormError(null);
            save.mutate({
              id: editing.id,
              body: { label: v.label.trim(), note: v.note.trim(), text: v.text.trim() },
            });
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
        title={t("styleGuide.refs.deleteTitle")}
        description={t("styleGuide.refs.deleteBody")}
        confirmLabel={t("styleGuide.refs.delete")}
        danger
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
          } catch (err) {
            showError(err, { title: t("styleGuide.refs.deleteFailed") });
            throw err;
          }
        }}
      >
        {deleting && (
          <ContentScope lang={lang} as="p" className={s.muted}>
            {deleting.label}
          </ContentScope>
        )}
      </ConfirmDialog>
    </section>
  );
}
