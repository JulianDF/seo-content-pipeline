import { useMutation, useQueryClient } from "@tanstack/react-query";
import { History, RotateCcw } from "lucide-react";
import { useState } from "react";
import { ApiError, api } from "../../../api/client.js";
import { useApiErrorToast } from "../../../api/errors.js";
import { qk } from "../../../api/keys.js";
import { useCurrentUser } from "../../../auth/auth.js";
import {
  formatDateTime,
  formatNumber,
  formatRelative,
  type MessageKey,
  t,
} from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ConfirmDialog } from "../../../ui/ConfirmDialog.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { DiffText } from "../../../ui/DiffText.js";
import { EmptyState } from "../../../ui/EmptyState.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { Tag } from "../../../ui/Tag.js";
import { useVersion, useVersions, type VersionItem, versionResultSchema } from "../api.js";
import { useDraft } from "../context.js";
import s from "./panel.module.css";

/** Every stored version, a diff of any one against the current text, and restore. */
export function HistoryTab() {
  const draft = useDraft();
  const { articleId, detail } = draft;
  const me = useCurrentUser();
  const versions = useVersions(articleId, true);
  const [selected, setSelected] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<VersionItem | null>(null);
  const version = useVersion(articleId, selected);
  const qc = useQueryClient();
  const showError = useApiErrorToast();

  const restore = useMutation({
    mutationFn: async (v: VersionItem) => {
      if (!(await draft.ensureSaved())) throw new Error("unsaved");
      return api.post(
        `/api/articles/${articleId}/versions/${v.number}/restore`,
        {},
        versionResultSchema,
      );
    },
    onSuccess: async () => {
      setSelected(null);
      void qc.invalidateQueries({ queryKey: qk.draft.versions(articleId) });
      await draft.reload();
    },
    onError: (err) => {
      if (err instanceof Error && err.message === "unsaved") return;
      if (err instanceof ApiError && err.code === "push_running") draft.push.noticed();
      showError(err, { title: t("draft.history.restoreFailed") });
    },
  });

  if (versions.isPending) return <Skeleton lines={6} />;
  if (versions.isError)
    return (
      <Banner
        tone="danger"
        title={t("draft.history.loadFailed")}
        action={
          <Button size="sm" onClick={() => void versions.refetch()}>
            {t("common.retry")}
          </Button>
        }
      />
    );
  const list = versions.data.versions;
  if (list.length === 0) return <EmptyState title={t("draft.history.none")} icon={<History />} />;

  const who = (v: VersionItem) => {
    const name = v.author_username ?? null;
    const mine = v.author !== null && v.author === me.id;
    const person = mine ? t("draft.history.youObject") : (name ?? t("draft.history.editorObject"));
    if (v.source.startsWith("ai_")) {
      return v.author ? t("draft.history.aiFor", { who: person }) : t("draft.history.ai");
    }
    if (!v.author) return t("draft.history.system");
    if (mine) return name ? t("draft.history.youNamed", { name }) : t("draft.history.you");
    return name ?? t("draft.history.editor");
  };
  const currentId = versions.data.current_version_id;

  return (
    <div className={s.stack}>
      <p className={s.muted}>{t("draft.history.help")}</p>
      {draft.dirty && <p className={s.warnText}>{t("draft.history.unsavedNote")}</p>}
      <ol className={s.versionList} aria-label={t("draft.history.listLabel")}>
        {list.map((v) => {
          const isCurrent = v.id === currentId;
          const isSelected = selected === v.number;
          return (
            <li key={v.id} className={s.version} data-selected={isSelected || undefined}>
              <button
                type="button"
                className={s.versionButton}
                aria-pressed={isSelected}
                onClick={() => setSelected(isSelected ? null : v.number)}
              >
                <span className={s.versionHead}>
                  <span className={s.checkTitle}>
                    {t("draft.history.version", { n: v.number })}
                  </span>
                  <Tag
                    tone={
                      v.source === "human_edit"
                        ? "info"
                        : v.source === "restore"
                          ? "neutral"
                          : "accent"
                    }
                  >
                    {v.source_label ?? t(`draft.history.source.${v.source}` as MessageKey)}
                  </Tag>
                  {isCurrent && <Tag tone="success">{t("draft.history.current")}</Tag>}
                </span>
                {v.note && (
                  <ContentScope as="span" lang={detail.article.language} className={s.versionNote}>
                    {v.note}
                  </ContentScope>
                )}
                <span className={s.muted}>
                  {who(v)} ·{" "}
                  <time dateTime={v.created_at} title={formatDateTime(v.created_at)}>
                    {formatRelative(v.created_at)}
                  </time>{" "}
                  · {t("draft.meta.words", { count: formatNumber(v.word_count) })}
                </span>
              </button>
              {isSelected && (
                <div className={s.stack}>
                  {version.isPending ? (
                    <Skeleton lines={4} />
                  ) : version.isError ? (
                    <Banner tone="danger" title={t("draft.history.loadFailed")} />
                  ) : (
                    <>
                      <p className={s.label}>{t("draft.history.diffLabel", { n: v.number })}</p>
                      <ContentScope
                        lang={detail.article.language}
                        dir={detail.article.direction}
                        className={s.diffBox}
                      >
                        <DiffText format="html" before={version.data.html} after={draft.html()} />
                      </ContentScope>
                    </>
                  )}
                  {draft.editable && !isCurrent && (
                    <Button
                      size="sm"
                      icon={<RotateCcw />}
                      loading={restore.isPending}
                      onClick={() => setConfirm(v)}
                    >
                      {t("draft.history.restore", { n: v.number })}
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t("draft.history.confirmTitle", { n: confirm?.number ?? 0 })}
        description={t("draft.history.confirmBody", { n: confirm?.number ?? 0 })}
        confirmLabel={t("draft.history.restoreShort")}
        onConfirm={() => (confirm ? restore.mutateAsync(confirm) : undefined)}
      />
    </div>
  );
}
