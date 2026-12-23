import { beforePushSchema, type BeforePush as OpenPoints } from "@scp/shared/wordpress";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArrowLeft,
  Download,
  History,
  MoreHorizontal,
  PanelRight,
  Send,
} from "lucide-react";
import { useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { useJob, useTrackedJob } from "../../api/jobs.js";
import { qk } from "../../api/keys.js";
import type { Autosave } from "../../hooks/useAutosave.js";
import { t } from "../../i18n/t.js";
import { AutosaveStatus } from "../../ui/AutosaveStatus.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { Dialog } from "../../ui/Dialog.js";
import { IconButton } from "../../ui/IconButton.js";
import { JobProgress } from "../../ui/JobProgress.js";
import { Link } from "../../ui/Link.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/Menu.js";
import { useToast } from "../../ui/Toast.js";
import { exportUrl, jobStartSchema, useWordPressConnection } from "./api.js";
import { BeforePush, hasOpenPoints } from "./BeforePush.js";
import { useDraft } from "./context.js";
import s from "./draft.module.css";

const PUSH_STEPS = [
  { name: "images", label: t("draft.push.stepImages") },
  { name: "post", label: t("draft.push.stepPost") },
  { name: "seo", label: t("draft.push.stepSeo") },
];

function download(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

export type TopBarProps = {
  autosave: Autosave;
  editable: boolean;
  unsaved: boolean;
  conflict: boolean;
  panelOpen: boolean;
  onPanelOpenChange: (open: boolean) => void;
  onShowReview: () => void;
  historyOpen: boolean;
  onToggleHistory: () => void;
};

/** Slim bar above the article: back, save state, export and archive, and the push action. */
export function TopBar({
  autosave,
  editable,
  unsaved,
  conflict,
  panelOpen,
  onPanelOpenChange,
  onShowReview,
  historyOpen,
  onToggleHistory,
}: TopBarProps) {
  const draft = useDraft();
  const { detail, fields, ensureSaved } = draft;
  const toast = useToast();
  const a = detail.article;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const showError = useApiErrorToast();
  const reasonId = useId();
  const wp = useWordPressConnection();
  const [pushJobId, setPushJobId] = useTrackedJob(`draft:${a.id}:push`);
  const pushJob = useJob(pushJobId);
  // The open points shown before the push. `points` is null when they could not be read.
  const [before, setBefore] = useState<{ points: OpenPoints | null } | null>(null);
  const [pushOpen, setPushOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);

  const openComments =
    detail.editorial_report?.blocking.filter((b) => b.status === "open").length ?? 0;
  const pushRunning =
    pushJob.data !== undefined &&
    (pushJob.data.status === "queued" || pushJob.data.status === "running");
  const latestPushRunning =
    detail.latest_job?.type === "wordpress.push" &&
    (detail.latest_job.status === "queued" || detail.latest_job.status === "running");

  const notConnected = wp.data !== undefined && wp.data.connection === null;
  let blocker: { text: string; link?: { to: string; label: string } } | null = null;
  if (a.status !== "review") blocker = null;
  else if (notConnected)
    blocker = {
      text: t("draft.push.notConnected"),
      link: { to: "/settings/wordpress", label: t("draft.push.openWordpress") },
    };
  else if (autosave.state === "saving" || autosave.state === "dirty")
    blocker = { text: t("draft.push.saving") };
  else if (unsaved) blocker = { text: t("draft.push.unsaved") };
  else if (fields.title.trim() === "") blocker = { text: t("draft.push.noTitle") };

  const push = useMutation({
    mutationFn: async () => {
      if (!(await ensureSaved())) throw new Error("unsaved");
      return api.post(
        `/api/articles/${a.id}/push`,
        { base_revision: draft.revision() },
        jobStartSchema,
      );
    },
    onSuccess: (res) => {
      setPushJobId(res.job_id);
      setPushOpen(true);
    },
    // Closed in every case: a message about a failed start must not sit behind the dialog.
    onSettled: () => setBefore(null),
    onError: (err) => {
      if (err instanceof Error && err.message === "unsaved") return;
      if (err instanceof ApiError && err.status === 409) {
        if (err.code === "stale_version") {
          // The article changed somewhere else since this editor loaded it.
          toast.show({ title: t("draft.push.changedElsewhere") });
          void draft.reload();
          return;
        }
        if (err.code === "no_content") {
          toast.show({ title: t("draft.push.noContent") });
          return;
        }
      }
      if (err instanceof ApiError && err.code === "not_connected") {
        void qc.invalidateQueries({ queryKey: qk.draft.wordpress() });
      }
      showError(err, { title: t("draft.push.failed") });
    },
  });

  // Push starts at once unless something about this article is open.
  const look = useMutation({
    mutationFn: () => api.get(`/api/articles/${a.id}/before-push`, beforePushSchema),
    onSuccess: (points) => {
      if (hasOpenPoints(points)) setBefore({ points });
      else push.mutate();
    },
    onError: () => setBefore({ points: null }),
  });

  const archive = useMutation({
    mutationFn: () => api.send("POST", `/api/articles/${a.id}/archive`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
      navigate("/drafts");
    },
    onError: (err) => showError(err, { title: t("draft.archive.failed") }),
  });

  const canArchive = a.status !== "archived" && a.status !== "queued" && a.status !== "working";
  const hasText = detail.current_version !== null;

  return (
    <div className={s.topBar}>
      <Link to="/drafts" variant="quiet" className={s.back}>
        <ArrowLeft aria-hidden="true" />
        <span>{t("draft.back")}</span>
      </Link>
      <span className={s.topStatus}>
        {editable &&
          (conflict ? (
            <span className={s.warnText}>{t("draft.conflict.notSaved")}</span>
          ) : (
            <AutosaveStatus autosave={autosave} />
          ))}
      </span>
      <span className={s.spacer} />
      <Menu>
        <MenuTrigger>
          <IconButton label={t("draft.more")} icon={<MoreHorizontal />} />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem
            icon={<Download />}
            disabled={!hasText}
            onSelect={() => download(exportUrl(a.id, "md"))}
          >
            {t("draft.export.md")}
          </MenuItem>
          <MenuItem
            icon={<Download />}
            disabled={!hasText}
            onSelect={() => download(exportUrl(a.id, "html"))}
          >
            {t("draft.export.html")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={<Archive />}
            danger
            disabled={!canArchive}
            onSelect={() => setArchiveOpen(true)}
          >
            {t("draft.archive.action")}
          </MenuItem>
        </MenuContent>
      </Menu>
      <IconButton
        label={t("draft.history.open")}
        icon={<History />}
        pressed={historyOpen}
        onClick={onToggleHistory}
      />
      <IconButton
        label={panelOpen ? t("common.hidePanel") : t("common.showPanel")}
        icon={<PanelRight />}
        aria-pressed={panelOpen}
        onClick={() => onPanelOpenChange(!panelOpen)}
      />
      {a.status === "review" &&
        (pushRunning || latestPushRunning ? (
          <Button variant="primary" loading onClick={() => setPushOpen(true)}>
            {t("draft.push.running")}
          </Button>
        ) : (
          <Button
            variant="primary"
            icon={<Send />}
            disabled={blocker !== null}
            aria-describedby={blocker || openComments > 0 ? reasonId : undefined}
            loading={look.isPending || push.isPending}
            onClick={() => look.mutate()}
          >
            {t("draft.push.action")}
          </Button>
        ))}
      {a.status === "review" && blocker && !pushRunning && (
        <span id={reasonId} className={s.pushReason}>
          {blocker.text} {blocker.link && <Link to={blocker.link.to}>{blocker.link.label}</Link>}
        </span>
      )}
      {a.status === "review" && !blocker && !pushRunning && openComments > 0 && (
        <span id={reasonId} className={s.pushReason}>
          {t("draft.push.openComments", { count: openComments })}{" "}
          <button type="button" className={s.inlineButton} onClick={onShowReview}>
            {t("draft.push.seeComments")}
          </button>
        </span>
      )}

      {before && (
        <BeforePush
          points={before.points}
          pushing={push.isPending}
          onPush={() => push.mutate()}
          onClose={() => setBefore(null)}
          onShowImages={() => {
            setBefore(null);
            draft.showImages(null);
          }}
        />
      )}

      <Dialog
        open={pushOpen}
        onOpenChange={setPushOpen}
        title={t("draft.push.dialogTitle")}
        description={t("draft.push.dialogBody")}
        footer={<Button onClick={() => setPushOpen(false)}>{t("common.close")}</Button>}
      >
        {pushJobId || detail.latest_job?.type === "wordpress.push" ? (
          <JobProgress
            jobId={pushJobId ?? detail.latest_job?.id ?? ""}
            title={t("draft.push.progressTitle")}
            steps={PUSH_STEPS}
            onSettled={() => {
              void qc.invalidateQueries({ queryKey: qk.articles.all() });
              void qc.invalidateQueries({ queryKey: qk.nav.counts() });
            }}
          />
        ) : null}
        {a.status === "pushed" && (
          <p className={s.linkRow}>
            {a.wp_url && (
              <Link to={a.wp_url} external>
                {t("draft.pushed.view")}
              </Link>
            )}
            {a.wp_edit_url && (
              <Link to={a.wp_edit_url} external>
                {t("draft.pushed.edit")}
              </Link>
            )}
          </p>
        )}
      </Dialog>

      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={t("draft.archive.title")}
        description={t("draft.archive.body")}
        confirmLabel={t("draft.archive.action")}
        onConfirm={() => archive.mutateAsync()}
      />
    </div>
  );
}
