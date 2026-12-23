import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { ApiError, api } from "../../api/client.js";
import { errorField, useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { formatDateTime, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { JobProgress } from "../../ui/JobProgress.js";
import { Link } from "../../ui/Link.js";
import { Robot } from "../../ui/Robot.js";
import { robotFor } from "../../ui/robotSteps.js";
import { refreshStartSchema } from "./api.js";
import { useDraft } from "./context.js";
import s from "./draft.module.css";

export const WRITER_STEPS = [
  { name: "Write", label: t("draft.write.write") },
  { name: "SEO", label: t("draft.write.seo") },
  { name: "Images", label: t("draft.write.images") },
  { name: "Edit", label: t("draft.write.editor") },
];

/** Messages above the title for failed, pushed and archived articles. */
export function ArticleStateBanner() {
  const { detail } = useDraft();
  const a = detail.article;
  const qc = useQueryClient();
  const showError = useApiErrorToast();

  const retry = useMutation({
    mutationFn: () => api.send("POST", `/api/articles/${a.id}/retry`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
    },
    onError: (err) =>
      showError(err, { title: t("draft.failed.retryFailed"), retry: () => retry.mutate() }),
  });
  const navigate = useNavigate();
  // What the server said when a refresh could not be created, shown under the pushed banner.
  const [refreshProblem, setRefreshProblem] = useState<{
    text: string;
    openId?: string;
    settings?: boolean;
  } | null>(null);
  const refresh = useMutation({
    mutationFn: () => api.post(`/api/articles/${a.id}/refresh`, {}, refreshStartSchema),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
      navigate(`/drafts/${res.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        if (err.code === "refresh_open") {
          const openId = errorField(err, "article_id", z.string());
          setRefreshProblem({ text: t("draft.refresh.open"), ...(openId ? { openId } : {}) });
          return;
        }
        if (err.code === "post_not_synced") {
          setRefreshProblem({
            text: err.serverMessage ?? t("draft.refresh.notSynced"),
            settings: true,
          });
          return;
        }
        if (err.code === "not_pushed") {
          setRefreshProblem({ text: t("draft.refresh.notPushed") });
          void qc.invalidateQueries({ queryKey: qk.articles.detail(a.id) });
          return;
        }
      }
      showError(err, { title: t("draft.refresh.failed") });
    },
  });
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
      <Banner
        tone="warning"
        title={t("draft.paused.title")}
        className={s.stateBanner}
        action={
          <Button
            size="sm"
            variant="primary"
            loading={retry.isPending}
            onClick={() => retry.mutate()}
          >
            {t("draft.paused.retry")}
          </Button>
        }
      >
        {t("draft.paused.body")}
      </Banner>
    );
  }
  if (a.status === "failed") {
    const reason =
      detail.editorial_report?.error ?? detail.latest_job?.error ?? t("draft.failed.noReason");
    return (
      <Banner
        tone="danger"
        title={t("draft.failed.title")}
        className={s.stateBanner}
        action={
          <Button
            size="sm"
            variant="primary"
            loading={retry.isPending}
            onClick={() => retry.mutate()}
          >
            {t("draft.failed.retry")}
          </Button>
        }
      >
        <p>{reason}</p>
        <p>{detail.current_version ? t("draft.failed.hasText") : t("draft.failed.noText")}</p>
      </Banner>
    );
  }
  if (a.status === "pushed") {
    return (
      <Banner
        tone="success"
        title={t("draft.pushed.title")}
        className={s.stateBanner}
        action={
          <Button
            size="sm"
            icon={<RefreshCw aria-hidden="true" />}
            loading={refresh.isPending}
            onClick={() => {
              setRefreshProblem(null);
              refresh.mutate();
            }}
          >
            {t("draft.refresh.create")}
          </Button>
        }
      >
        <p>
          {a.pushed_at
            ? t("draft.pushed.bodyAt", { time: formatDateTime(a.pushed_at) })
            : t("draft.pushed.body")}
        </p>
        {refreshProblem && (
          <p className={s.warnText} role="status">
            {refreshProblem.text}{" "}
            {refreshProblem.openId && (
              <Link to={`/drafts/${refreshProblem.openId}`}>{t("draft.refresh.openIt")}</Link>
            )}
            {refreshProblem.settings && <Link to="/settings">{t("draft.push.openSettings")}</Link>}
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
