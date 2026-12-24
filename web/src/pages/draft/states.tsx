import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { formatDateTime, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { JobProgress } from "../../ui/JobProgress.js";
import { Link } from "../../ui/Link.js";
import { Robot } from "../../ui/Robot.js";
import { robotFor } from "../../ui/robotSteps.js";
import { RefreshDialog, useRefreshOptions } from "../published/RefreshDialog.js";
import { useDraft } from "./context.js";
import s from "./draft.module.css";
import { RetryConfirm } from "./RetryConfirm.js";
import { hasEdits, useRetryArticle } from "./useRetry.js";

export const WRITER_STEPS = [
  { name: "Write", label: t("draft.write.write") },
  { name: "SEO", label: t("draft.write.seo") },
  { name: "Images", label: t("draft.write.images") },
  { name: "Edit", label: t("draft.write.editor") },
];

/** Messages above the title for failed, pushed and archived articles. */
export function ArticleStateBanner() {
  const { detail, ensureSaved } = useDraft();
  const a = detail.article;
  const qc = useQueryClient();
  const showError = useApiErrorToast();

  const retry = useRetryArticle();
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const startRetry = async (replaceEdits: boolean) => {
    // Saved first, so that edits made a moment ago are in the history before they are replaced.
    setSaving(true);
    const saved = await ensureSaved();
    setSaving(false);
    if (!saved) return;
    try {
      await retry.mutateAsync({ id: a.id, replaceEdits });
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
    } catch (err) {
      if (hasEdits(err)) setConfirming(true);
      else
        showError(err, {
          title: t("draft.failed.retryFailed"),
          retry: () => void startRetry(replaceEdits),
        });
    }
  };
  const retrying = saving || retry.isPending;
  const confirmRetry = (
    <RetryConfirm
      open={confirming}
      onOpenChange={setConfirming}
      onConfirm={() => startRetry(true)}
    />
  );
  // Keep the text as it is and go on to review and push, without running the writer again.
  const carryOn = useMutation({
    mutationFn: async () => {
      if (!(await ensureSaved())) throw new Error("unsaved");
      return api.send("POST", `/api/articles/${a.id}/continue`);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
    },
    onError: (err) => {
      if (err instanceof Error && err.message === "unsaved") return;
      showError(err, { title: t("draft.failed.continueFailed") });
    },
  });
  // A pushed article: whether its post can be refreshed yet.
  const refreshPath = `/api/articles/${a.id}/refresh`;
  const refresh = useRefreshOptions(refreshPath, a.status === "pushed").data;
  const [refreshing, setRefreshing] = useState(false);
  const unarchive = useMutation({
    mutationFn: () => api.send("POST", `/api/articles/${a.id}/unarchive`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
    },
    onError: (err) => showError(err, { title: t("draft.archived.restoreFailed") }),
  });

  if (a.status === "outline_review") {
    return (
      <>
        <Banner
          tone="warning"
          title={t("draft.paused.title")}
          className={s.stateBanner}
          action={
            <Button
              size="sm"
              variant="primary"
              loading={retrying}
              onClick={() => void startRetry(false)}
            >
              {t("draft.paused.retry")}
            </Button>
          }
        >
          {t("draft.paused.body")}
        </Banner>
        {confirmRetry}
      </>
    );
  }
  if (a.status === "failed") {
    const reason =
      detail.editorial_report?.error ?? detail.latest_job?.error ?? t("draft.failed.noReason");
    return (
      <>
        <Banner
          tone="danger"
          title={t("draft.failed.title")}
          className={s.stateBanner}
          action={
            <div className={s.actions}>
              <Button
                size="sm"
                variant="primary"
                loading={retrying}
                disabled={carryOn.isPending}
                onClick={() => void startRetry(false)}
              >
                {t("draft.failed.retry")}
              </Button>
              {detail.current_version && (
                <Button
                  size="sm"
                  loading={carryOn.isPending}
                  disabled={retrying}
                  onClick={() => carryOn.mutate()}
                >
                  {t("draft.failed.continue")}
                </Button>
              )}
            </div>
          }
        >
          <p>{reason}</p>
          <p>{detail.current_version ? t("draft.failed.hasText") : t("draft.failed.noText")}</p>
        </Banner>
        {confirmRetry}
      </>
    );
  }
  if (a.status === "pushed") {
    const waiting = refresh?.state === "post_not_synced" || refresh?.state === "post_not_published";
    // A pushed refresh points at a post that was live before, so that says nothing about it.
    const live = a.kind !== "refresh" && (refresh?.state === "ready" || refresh?.state === "open");
    return (
      <>
        <Banner
          tone="success"
          title={t(live ? "draft.pushed.liveTitle" : "draft.pushed.title")}
          className={s.stateBanner}
          action={
            refresh?.state === "ready" ? (
              <Button
                size="sm"
                icon={<RefreshCw aria-hidden="true" />}
                onClick={() => setRefreshing(true)}
              >
                {t("refresh.action")}
              </Button>
            ) : undefined
          }
        >
          <p>
            {a.pushed_at
              ? t(live ? "draft.pushed.liveBodyAt" : "draft.pushed.bodyAt", {
                  time: formatDateTime(a.pushed_at),
                })
              : t(live ? "draft.pushed.liveBody" : "draft.pushed.body")}
          </p>
          {waiting && (
            <p>
              {t("refresh.next")}{" "}
              <Link to="/settings/wordpress">{t("draft.push.openWordpress")}</Link>
            </p>
          )}
          {refresh?.state === "open" && (
            <p>
              {t("refresh.open")}{" "}
              <Link to={`/drafts/${refresh.open_article_id}`}>{t("refresh.openIt")}</Link>
            </p>
          )}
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
        </Banner>
        {refreshing && <RefreshDialog path={refreshPath} onClose={() => setRefreshing(false)} />}
      </>
    );
  }
  if (a.status === "archived") {
    return (
      <Banner
        tone="info"
        title={t("draft.archived.title")}
        className={s.stateBanner}
        action={
          <Button size="sm" loading={unarchive.isPending} onClick={() => unarchive.mutate()}>
            {t("draft.archived.restore")}
          </Button>
        }
      >
        {t("draft.archived.body")}
      </Banner>
    );
  }
  return null;
}

/** The reading column below the title: progress while writing, or the text. */
export function ArticleStateBody({ children }: { children: ReactNode }) {
  const { detail } = useDraft();
  const qc = useQueryClient();
  const a = detail.article;
  const job = detail.latest_job;

  if (a.status === "queued" || a.status === "working") {
    return (
      <div className={s.stateBody}>
        <div className={s.atWork}>
          <Robot
            as={robotFor("article.write", job?.current_step) ?? "writer"}
            state={a.status === "working" ? "working" : "waiting"}
            size="lg"
          />
          <p className={s.lede}>{t("draft.write.lede")}</p>
        </div>
        {job ? (
          <JobProgress
            jobId={job.id}
            title={t("draft.write.title")}
            steps={WRITER_STEPS}
            onSettled={() => {
              void qc.invalidateQueries({ queryKey: qk.articles.all() });
              void qc.invalidateQueries({ queryKey: qk.nav.counts() });
            }}
          />
        ) : (
          <Banner tone="info" title={t("draft.write.noJob")} />
        )}
        {children}
      </div>
    );
  }
  if (!detail.current_version) {
    return a.status === "failed" ? null : <p className={s.lede}>{t("draft.noText")}</p>;
  }
  return <>{children}</>;
}
