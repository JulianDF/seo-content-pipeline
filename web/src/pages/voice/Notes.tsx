import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { ApiError, api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { useUnsaved } from "../../hooks/useUnsaved.js";
import { formatDate, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { DiffText } from "../../ui/DiffText.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Field } from "../../ui/Field.js";
import { Tag } from "../../ui/Tag.js";
import { Textarea } from "../../ui/Textarea.js";
import { useToast } from "../../ui/Toast.js";
import { readEvidence } from "../playbook/lib.js";
import {
  decideResponseSchema,
  noteResponseSchema,
  type StyleNoteT,
  type StyleProposalT,
} from "./api.js";
import s from "./voice.module.css";

const NOTE_MAX = 600;

/** Evidence the learning run stored with a proposal: counts and a few example edits. */
function ProposalEvidence({ proposal, lang }: { proposal: StyleProposalT; lang: string }) {
  const view = readEvidence(proposal.evidence);
  if (view.kind !== "editorial") return null;
  const examples = view.examples.filter((e) => e.before || e.after).slice(0, 3);
  return (
    <div className={s.block}>
      {view.supporting !== null && (
        <p className={s.muted}>
          {view.observed !== null
            ? t("styleGuide.proposals.evidence", {
                supporting: view.supporting,
                observed: view.observed,
              })
            : t("styleGuide.proposals.evidenceOnly", { supporting: view.supporting })}
        </p>
      )}
      {examples.length > 0 && (
        <>
          <p className={s.label}>{t("styleGuide.proposals.examples")}</p>
          <ul className={s.proposalList}>
            {examples.map((e, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: read-only list of stored examples
              <li key={i} className={s.pair}>
                <div>
                  <p className={s.label}>{t("styleGuide.proposals.before")}</p>
                  <ContentScope lang={lang} as="p" className={s.snippet}>
                    {e.before}
                  </ContentScope>
                </div>
                <div>
                  <p className={s.label}>{t("styleGuide.proposals.after")}</p>
                  <ContentScope lang={lang} as="p" className={s.snippet}>
                    {e.after}
                  </ContentScope>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function NoteTextDialog({
  title,
  description,
  initial,
  confirmLabel,
  busy,
  onClose,
  onSubmit,
}: {
  title: string;
  description: string;
  initial: string;
  confirmLabel: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (text: string) => void;
}) {
  const formId = useId();
  const [text, setText] = useState(initial);
  const [touched, setTouched] = useState(false);
  const bad = text.trim() === "";
  function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!bad) onSubmit(text.trim());
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={title}
      description={description}
      size="md"
      dismissOnBackdrop={false}
      busy={busy}
      dirty={text !== initial}
      footer={
        <>
          <DialogCancel>{t("common.cancel")}</DialogCancel>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <Field
          label={t("styleGuide.notes.text")}
          help={t("styleGuide.notes.addHelp")}
          error={touched && bad ? t("styleGuide.notes.errorRequired") : undefined}
        >
          <Textarea
            value={text}
            minRows={3}
            maxLength={NOTE_MAX}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}

function Proposal({
  proposal,
  isAdmin,
  lang,
}: {
  proposal: StyleProposalT;
  isAdmin: boolean;
  lang: string;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const showError = useApiErrorToast();
  const [editing, setEditing] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");

  const decide = useMutation({
    mutationFn: (body: { approve: boolean; text?: string; reason?: string }) =>
      api.post(`/api/style-guide/proposals/${proposal.id}/decide`, body, decideResponseSchema),
    onSuccess: (_res, body) => {
      void qc.invalidateQueries({ queryKey: qk.styleGuide.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
      toast.show({
        tone: "success",
        title: body.approve
          ? t(
              proposal.action === "retire"
                ? "styleGuide.proposals.retiredDone"
                : "styleGuide.proposals.approved",
            )
          : t("styleGuide.proposals.declinedDone"),
      });
      setEditing(false);
      setDeclining(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: qk.styleGuide.all() });
        const message =
          err.code === "note_gone"
            ? t("styleGuide.proposals.noteGone")
            : t("styleGuide.proposals.alreadyDecided");
        toast.show({
          tone: "danger",
          title: t("styleGuide.proposals.decideFailed"),
          description: message,
        });
        setEditing(false);
        setDeclining(false);
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        void qc.invalidateQueries({ queryKey: qk.styleGuide.all() });
        toast.show({ tone: "danger", title: t("styleGuide.proposals.notFound") });
        return;
      }
      showError(err, { title: t("styleGuide.proposals.decideFailed") });
    },
  });

  const proposed = proposal.after ?? "";
  return (
    <li className={s.proposal}>
      <div className={s.head}>
        <Tag
          tone={
            proposal.action === "retire" ? "danger" : proposal.action === "add" ? "success" : "info"
          }
        >
          {t(`styleGuide.proposals.action.${proposal.action}`)}
        </Tag>
        <span className={s.muted}>
          {t("styleGuide.proposals.proposed", { date: formatDate(proposal.created_at) })}
        </span>
      </div>

      {proposal.action === "add" && (
        <div className={s.block}>
          <p className={s.label}>{t("styleGuide.proposals.proposedNote")}</p>
          <ContentScope lang={lang} as="p" className={s.text}>
            {proposed}
          </ContentScope>
        </div>
      )}
      {proposal.action === "modify" && (
        <div className={s.block}>
          <p className={s.label}>{t("styleGuide.proposals.proposedNote")}</p>
          <ContentScope lang={lang} className={s.text}>
            <DiffText before={proposal.before ?? ""} after={proposed} />
          </ContentScope>
        </div>
      )}
      {proposal.action === "retire" && (
        <div className={s.block}>
          <p className={s.label}>{t("styleGuide.proposals.retiring")}</p>
          <ContentScope lang={lang} as="p" className={s.text}>
            {proposal.before ?? ""}
          </ContentScope>
        </div>
      )}

      <div className={s.block}>
        <p className={s.label}>{t("styleGuide.proposals.why")}</p>
        <p>{proposal.rationale || t("styleGuide.proposals.noWhy")}</p>
      </div>
      <ProposalEvidence proposal={proposal} lang={lang} />

      {isAdmin && (
        <div className={s.actions}>
          <Button
            variant="primary"
            size="sm"
            icon={<Check aria-hidden="true" />}
            loading={decide.isPending && decide.variables?.approve === true}
            onClick={() => decide.mutate({ approve: true })}
          >
            {proposal.action === "retire"
              ? t("styleGuide.proposals.approveRetire")
              : t("styleGuide.proposals.approve")}
          </Button>
          {proposal.action !== "retire" && (
            <Button size="sm" icon={<Pencil aria-hidden="true" />} onClick={() => setEditing(true)}>
              {t("styleGuide.proposals.editFirst")}
            </Button>
          )}
          <Button
            size="sm"
            variant="quiet"
            icon={<X aria-hidden="true" />}
            onClick={() => setDeclining(true)}
          >
            {t("styleGuide.proposals.decline")}
          </Button>
        </div>
      )}

      {editing && (
        <NoteTextDialog
          title={t("styleGuide.edit.title")}
          description={t("styleGuide.edit.description")}
          initial={proposed}
          confirmLabel={t("styleGuide.proposals.approve")}
          busy={decide.isPending}
          onClose={() => setEditing(false)}
          onSubmit={(text) => decide.mutate({ approve: true, text })}
        />
      )}
      <ConfirmDialog
        open={declining}
        onOpenChange={setDeclining}
        title={t("styleGuide.decline.title")}
        description={t("styleGuide.decline.description")}
        confirmLabel={t("styleGuide.decline.confirm")}
        onConfirm={async () => {
          const trimmed = reason.trim();
          await decide.mutateAsync({ approve: false, ...(trimmed ? { reason: trimmed } : {}) });
          setReason("");
        }}
      >
        <Field label={t("styleGuide.decline.reason")} optional>
          <Textarea
            value={reason}
            minRows={2}
            maxLength={2000}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </ConfirmDialog>
    </li>
  );
}

export function Notes({
  notes,
  isAdmin,
  lang,
}: {
  notes: StyleNoteT[];
  isAdmin: boolean;
  lang: string;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const showError = useApiErrorToast();
  const formId = useId();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<StyleNoteT | null>(null);
  const [retiring, setRetiring] = useState<StyleNoteT | null>(null);
  useUnsaved(isAdmin && draft.trim() !== "");

  const refresh = () => void qc.invalidateQueries({ queryKey: qk.styleGuide.all() });

  const add = useMutation({
    mutationFn: (text: string) => api.post("/api/style-guide/notes", { text }, noteResponseSchema),
    onSuccess: () => {
      setDraft("");
      refresh();
      toast.show({ tone: "success", title: t("styleGuide.notes.added") });
    },
    onError: (err) => showError(err, { title: t("styleGuide.notes.addFailed") }),
  });
  const save = useMutation({
    mutationFn: (v: { id: string; text: string }) =>
      api.patch(`/api/style-guide/notes/${v.id}`, { text: v.text }, noteResponseSchema),
    onSuccess: () => {
      setEditing(null);
      refresh();
      toast.show({ tone: "success", title: t("styleGuide.notes.saved") });
    },
    onError: (err) => showError(err, { title: t("styleGuide.notes.editFailed") }),
  });
  const retire = useMutation({
    mutationFn: (id: string) => api.send("DELETE", `/api/style-guide/notes/${id}`),
    onSuccess: refresh,
  });

  return (
    <section className={s.section} aria-labelledby="notes-heading">
      <h2 id="notes-heading" className={s.heading}>
        {t("styleGuide.notes.heading")}
      </h2>
      <p className={s.muted}>{t("styleGuide.notes.count", { count: notes.length })}</p>

      {notes.length === 0 ? (
        <EmptyState title={t("styleGuide.notes.empty.title")}>
          {isAdmin ? t("styleGuide.notes.empty.body") : null}
        </EmptyState>
      ) : (
        <ul className={s.list}>
          {notes.map((n) => (
            <li key={n.id} className={s.item}>
              <div className={s.main}>
                <ContentScope lang={lang} as="p" className={s.text}>
                  {n.text}
                </ContentScope>
                <div className={s.head}>
                  <Tag>{t(`styleGuide.notes.origin.${n.origin}`)}</Tag>
                  <span className={s.muted}>
                    {t("styleGuide.notes.updated", { date: formatDate(n.updated_at) })}
                  </span>
                </div>
              </div>
              {isAdmin && (
                <div className={s.actions}>
                  <Button
                    size="sm"
                    variant="quiet"
                    icon={<Pencil aria-hidden="true" />}
                    aria-label={t("styleGuide.notes.editLabel", { text: n.text })}
                    onClick={() => setEditing(n)}
                  >
                    {t("styleGuide.notes.edit")}
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    icon={<Trash2 aria-hidden="true" />}
                    aria-label={t("styleGuide.notes.retireLabel", { text: n.text })}
                    onClick={() => setRetiring(n)}
                  >
                    {t("styleGuide.notes.retire")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {isAdmin && (
        <form
          id={formId}
          className={s.addForm}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const text = draft.trim();
            if (text) add.mutate(text);
          }}
        >
          <Field label={t("styleGuide.notes.addLabel")} help={t("styleGuide.notes.addHelp")}>
            <Textarea
              value={draft}
              minRows={2}
              maxLength={NOTE_MAX}
              onChange={(e) => setDraft(e.target.value)}
            />
          </Field>
          <div>
            <Button
              type="submit"
              icon={<Plus aria-hidden="true" />}
              loading={add.isPending}
              disabled={draft.trim() === ""}
            >
              {t("styleGuide.notes.addButton")}
            </Button>
          </div>
        </form>
      )}

      {editing && (
        <NoteTextDialog
          title={t("styleGuide.notes.editTitle")}
          description={t("styleGuide.notes.addHelp")}
          initial={editing.text}
          confirmLabel={t("styleGuide.notes.editSave")}
          busy={save.isPending}
          onClose={() => setEditing(null)}
          onSubmit={(text) => save.mutate({ id: editing.id, text })}
        />
      )}
      <ConfirmDialog
        open={retiring !== null}
        onOpenChange={(o) => {
          if (!o) setRetiring(null);
        }}
        title={t("styleGuide.notes.retireTitle")}
        description={t("styleGuide.notes.retireBody")}
        confirmLabel={t("styleGuide.notes.retire")}
        danger
        onConfirm={async () => {
          if (!retiring) return;
          try {
            await retire.mutateAsync(retiring.id);
          } catch (err) {
            showError(err, { title: t("styleGuide.notes.retireFailed") });
            throw err;
          }
        }}
      >
        {retiring && (
          <ContentScope lang={lang} as="p" className={s.muted}>
            {retiring.text}
          </ContentScope>
        )}
      </ConfirmDialog>
    </section>
  );
}

export function Proposals({
  proposals,
  isAdmin,
  lang,
}: {
  proposals: StyleProposalT[];
  isAdmin: boolean;
  lang: string;
}) {
  return (
    <section className={s.section} aria-labelledby="proposals-heading">
      <h2 id="proposals-heading" className={s.heading}>
        {t("styleGuide.proposals.heading")}
      </h2>
      <p className={s.muted}>{t("styleGuide.proposals.count", { count: proposals.length })}</p>
      <ul className={s.proposalList}>
        {proposals.map((p) => (
          <Proposal key={p.id} proposal={p} isAdmin={isAdmin} lang={lang} />
        ))}
      </ul>
    </section>
  );
}
