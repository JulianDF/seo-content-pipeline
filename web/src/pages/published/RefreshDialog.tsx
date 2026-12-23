import { refreshOptionsSchema, WRITER_NOTES_MAX } from "@scp/shared/articles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { useCurrentUser } from "../../auth/auth.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import s from "../ideas/Dialogs.module.css";
import { LengthField, parseLength } from "../ideas/LengthField.js";
import { NotesField } from "../ideas/NotesField.js";

const startedSchema = z.object({ id: z.string(), job_id: z.string() });

/** `path` is /api/articles/:id/refresh or /api/posts/:wpPostId/refresh. */
export function useRefreshOptions(path: string, enabled = true) {
  return useQuery({
    queryKey: qk.articles.refresh(path),
    enabled,
    staleTime: 0,
    queryFn: ({ signal }) => api.get(path, refreshOptionsSchema, { signal }),
  });
}

/** The one way to refresh a published post: length and notes, then writing starts. */
export function RefreshDialog({
  path,
  typed,
  onClose,
}: {
  path: string;
  /** Length and notes already typed elsewhere; they win over the server's. */
  typed?: { length: string; notes: string };
  onClose: () => void;
}) {
  const formId = useId();
  const sending = useRef(false);
  const lang = useSiteLanguage();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const isAdmin = useCurrentUser().role === "admin";
  const options = useRefreshOptions(path);
  const data = options.data;
  const [length, setLength] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [lengthBad, setLengthBad] = useState(false);
  const first = {
    length: typed?.length || String(data?.default_words ?? ""),
    notes: (typed?.notes || data?.notes) ?? "",
  };
  const lengthNow = length ?? first.length;
  const notesNow = notes ?? first.notes;
  const ready = data?.state === "ready";

  const start = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post(path, body, startedSchema),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.ideas.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
      onClose();
      navigate(`/drafts/${r.id}`);
    },
    onError: (err) => {
      // The answer may be that the post changed state; show that instead of the form.
      void options.refetch();
      showError(err, { title: t("refresh.failed") });
    },
    onSettled: () => {
      sending.current = false;
    },
  });

  // Dialog focuses nothing while the form is loading.
  const startRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ready) startRef.current?.focus();
  }, [ready]);

  function submit() {
    if (!data?.writer_ready || sending.current) return;
    const words = parseLength(lengthNow);
    if (words === undefined) {
      setLengthBad(true);
      return;
    }
    sending.current = true;
    start.mutate({ target_words: words, notes: notesNow.trim().slice(0, WRITER_NOTES_MAX) });
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      busy={start.isPending}
      dirty={ready && (lengthNow !== first.length || notesNow !== first.notes)}
      autoFocusField={false}
      dismissOnBackdrop={false}
      title={t("refresh.action")}
      description={ready ? t("refresh.description") : undefined}
      footer={
        <>
          <DialogCancel>{t(ready ? "common.cancel" : "common.close")}</DialogCancel>
          {ready && (
            <Button
              ref={startRef}
              type="submit"
              form={formId}
              variant="primary"
              loading={start.isPending}
              disabled={!data.writer_ready}
            >
              {t("ideas.start.submit")}
            </Button>
          )}
        </>
      }
    >
      {options.isError ? (
        <Banner
          tone="danger"
          title={t("refresh.loadFailed")}
          action={
            <Button size="sm" onClick={() => void options.refetch()}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : !data ? (
        <Skeleton lines={4} />
      ) : data.state === "open" ? (
        <Banner
          tone="info"
          title={t("refresh.open")}
          action={<Link to={`/drafts/${data.open_article_id}`}>{t("refresh.openIt")}</Link>}
        />
      ) : data.state === "not_pushed" ? (
        <Banner tone="info" title={t("refresh.notPushed")} />
      ) : data.state !== "ready" ? (
        <Banner
          tone="info"
          title={t(`refresh.${data.state}`)}
          action={<Link to="/settings/wordpress">{t("draft.push.openWordpress")}</Link>}
        />
      ) : (
        <form
          id={formId}
          className={s.form}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {!data.writer_ready && (
            <Banner
              tone="warning"
              title={t(isAdmin ? "refresh.noModel" : "refresh.noModel.editor")}
              action={
                isAdmin ? <Link to="/settings/models">{t("refresh.openModels")}</Link> : undefined
              }
            />
          )}
          <LengthField
            value={lengthNow}
            invalid={lengthBad}
            onChange={(v) => {
              setLength(v);
              setLengthBad(false);
            }}
          />
          <NotesField value={notesNow} lang={lang} onChange={setNotes} />
        </form>
      )}
    </Dialog>
  );
}
