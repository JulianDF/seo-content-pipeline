import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useCallback, useState } from "react";
import { useParams } from "react-router-dom";
import { ApiError } from "../../api/client.js";
import { errorMessage } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Button } from "../../ui/Button.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { useArticle } from "./api.js";
import { EMPTY_REWRITE_INPUT, type RewriteInput } from "./context.js";
import s from "./draft.module.css";
import type { CaretContext } from "./editor/ArticleEditor.js";
import { type LocalCopy, readLocalCopy } from "./localCopy.js";
import { DraftSession, type MainTab, type PanelTab } from "./Session.js";

function startsNarrow(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 64rem)").matches;
}

/** /drafts/:id. Loads the article and hands it to an editing session. */
export default function DraftPage() {
  const { id = "" } = useParams();
  const article = useArticle(id);
  const qc = useQueryClient();
  const [panelOpen, setPanelOpen] = useState(() => !startsNarrow());
  const [tab, setTab] = useState<PanelTab>("review");
  // Where "Back" from the history goes.
  const [mainTab, setMainTab] = useState<MainTab>("review");
  const changeTab = useCallback((next: PanelTab) => {
    setTab(next);
    if (next !== "history") setMainTab(next);
  }, []);
  // Typed rewrite input, kept above the session so a reload of the text does not drop it.
  const [rewrite, setRewrite] = useState({ id, input: EMPTY_REWRITE_INPUT });
  const rewriteInput = rewrite.id === id ? rewrite.input : EMPTY_REWRITE_INPUT;
  const setRewriteInput = useCallback(
    (patch: Partial<RewriteInput>) =>
      setRewrite((r) => ({
        id,
        input: { ...(r.id === id ? r.input : EMPTY_REWRITE_INPUT), ...patch },
      })),
    [id],
  );
  // A new session remounts the editor with the server's text (after a suggestion, a restore,
  // or "Take theirs"). The caret goes back to the same place in the same section.
  const [session, setSession] = useState(0);
  const [caret, setCaret] = useState<CaretContext | null>(null);
  // Read once: a local copy of edits that never reached the server.
  const [localCopy] = useState<LocalCopy | null>(() => readLocalCopy(id));

  const reload = useCallback(
    async (at: CaretContext | null) => {
      await qc.refetchQueries({ queryKey: qk.articles.detail(id), exact: true });
      void qc.invalidateQueries({ queryKey: qk.draft.versions(id) });
      setCaret(at);
      setSession((n) => n + 1);
    },
    [qc, id],
  );

  if (article.isPending) {
    return (
      <Page title={t("draft.loading")} layout="full" hideHeader>
        <div className={s.loading} aria-busy="true">
          <Skeleton variant="text" width="75" />
          <Skeleton variant="text" lines={8} />
        </div>
      </Page>
    );
  }
  if (article.isError) {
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
              <Button onClick={() => void article.refetch()}>{t("common.retry")}</Button>
            )
          }
        >
          {missing ? t("draft.notFound.body") : errorMessage(article.error)}
        </EmptyState>
      </Page>
    );
  }

  const detail = article.data;
  const offer =
    localCopy &&
    detail.current_version &&
    (localCopy.html !== detail.current_version.html || localCopy.title !== detail.article.title)
      ? localCopy
      : null;

  return (
    <DraftSession
      key={`${detail.article.id}:${detail.article.status}:${session}`}
      detail={detail}
      initialCaret={caret}
      localCopy={session === 0 ? offer : null}
      onReload={reload}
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
