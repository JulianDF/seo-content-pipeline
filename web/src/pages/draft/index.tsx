import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useCallback, useState } from "react";
import { useParams } from "react-router-dom";
import { ApiError } from "../../api/client.js";
import { errorMessage, useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Button } from "../../ui/Button.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { type ArticleDetail, useArticle } from "./api.js";
import { EMPTY_REWRITE_INPUT, type RewriteInput } from "./context.js";
import s from "./draft.module.css";
import type { CaretContext } from "./editor/ArticleEditor.js";
import { DraftSession, EDITABLE, type MainTab, type PanelTab } from "./Session.js";

function startsNarrow(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 64rem)").matches;
}

/** Statuses in one group share an editing session: going from failed to review keeps the editor. */
const sessionMode = (status: ArticleDetail["article"]["status"]) =>
  EDITABLE.has(status) ? "edit" : status;

/** /drafts/:id. Keyed by the article, so nothing of one draft is left when another one opens. */
export default function DraftPage() {
  const { id = "" } = useParams();
  return <Draft key={id} id={id} />;
}

/** Loads the article and hands it to an editing session. */
function Draft({ id }: { id: string }) {
  const article = useArticle(id);
  const { refetch } = article;
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const [panelOpen, setPanelOpen] = useState(() => !startsNarrow());
  const [tab, setTab] = useState<PanelTab>("review");
  // Where "Back" from the history goes.
  const [mainTab, setMainTab] = useState<MainTab>("review");
  const changeTab = useCallback((next: PanelTab) => {
    setTab(next);
    if (next !== "history") setMainTab(next);
  }, []);
  // Typed rewrite input, kept above the session so a reload of the text does not drop it.
  const [rewriteInput, setRewrite] = useState(EMPTY_REWRITE_INPUT);
  const setRewriteInput = useCallback(
    (patch: Partial<RewriteInput>) => setRewrite((r) => ({ ...r, ...patch })),
    [],
  );
  // A new session remounts the editor with the server's text (after a suggestion, a restore,
  // or "Take theirs"). The caret goes back to the same place in the same section.
  const [session, setSession] = useState(0);
  const [caret, setCaret] = useState<CaretContext | null>(null);

  const restart = useCallback((at: CaretContext | null) => {
    setCaret(at);
    setSession((n) => n + 1);
  }, []);
  const reload = useCallback(
    async (at: CaretContext | null, onLoaded?: () => void) => {
      const res = await refetch();
      if (res.isError) {
        // The open editor stays as it is; starting again from the cached text could lose edits.
        showError(res.error, { title: t("draft.reloadFailed") });
        return false;
      }
      void qc.invalidateQueries({ queryKey: qk.draft.versions(id) });
      onLoaded?.();
      restart(at);
      return true;
    },
    [refetch, qc, id, showError, restart],
  );

  // The editor starts only from text that was fetched after this page opened, never from the
  // cache. Once it is open, a background fetch (or a failed one) does not close it.
  const fresh = article.isSuccess && article.isFetchedAfterMount && article.fetchStatus === "idle";
  const [opened, setOpened] = useState(false);
  if (fresh && !opened) setOpened(true);

  if (article.data && (opened || fresh)) {
    const detail = article.data;
    return (
      <DraftSession
        key={`${sessionMode(detail.article.status)}:${session}`}
        detail={detail}
        initialCaret={caret}
        onReload={reload}
        onRestart={restart}
        tab={tab}
        onTabChange={changeTab}
        mainTab={mainTab}
        rewriteInput={rewriteInput}
        onRewriteInput={setRewriteInput}
        panelOpen={panelOpen}
        onPanelOpenChange={setPanelOpen}
      />
    );
  }
  const offline = article.fetchStatus === "paused";
  if (article.isError || offline) {
    const missing = article.error instanceof ApiError && article.error.status === 404;
    return (
      <Page title={t("draft.notFound.title")}>
        <EmptyState
          title={missing ? t("draft.notFound.title") : t("draft.loadFailed")}
          action={
            missing ? (
              <Link to="/drafts">
                <ArrowLeft aria-hidden="true" /> {t("draft.back")}
              </Link>
            ) : (
              <Button loading={article.isFetching} onClick={() => void refetch()}>
                {t("common.retry")}
              </Button>
            )
          }
        >
          {missing
            ? t("draft.notFound.body")
            : errorMessage(article.error ?? new ApiError(0, "network_error"))}
        </EmptyState>
      </Page>
    );
  }
  return (
    <Page title={t("draft.loading")} layout="full" hideHeader>
      <div className={s.loading} aria-busy="true">
        <Skeleton variant="text" width="75" />
        <Skeleton variant="text" lines={8} />
      </div>
    </Page>
  );
}
