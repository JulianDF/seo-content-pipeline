import { TITLE_MIN } from "@scp/shared/articles";
import { useQueryClient } from "@tanstack/react-query";
import type { EditorView } from "@tiptap/pm/view";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ApiError, api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { useAutosave } from "../../hooks/useAutosave.js";
import { useLeaveGuard } from "../../hooks/useLeaveGuard.js";
import { formatDateTime, formatNumber, formatRelative, t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog } from "../../ui/Dialog.js";
import { EditorLayout } from "../../ui/SidePanel.js";
import { useToast } from "../../ui/Toast.js";
import {
  type ArticleDetail,
  articleDetailSchema,
  patchResponseSchema,
  saveResponseSchema,
} from "./api.js";
import {
  DraftContext,
  type DraftContextValue,
  type ImageFocus,
  type RewriteInput,
  WHOLE,
} from "./context.js";
import s from "./draft.module.css";
import {
  ArticleEditor,
  type ArticleEditorHandle,
  type CaretContext,
} from "./editor/ArticleEditor.js";
import { bodyWordCount, parseHtml, sectionAt } from "./editor/html.js";
import { Toolbar } from "./editor/Toolbar.js";
import { FieldsDiff, fieldLabel } from "./FieldsDiff.js";
import {
  clashes,
  type DraftFields,
  differingFields,
  mergeMine,
  newCopyKey,
  readLocalCopies,
  removeLocalCopy,
  type StoredCopy,
  sameFields,
  sameList,
  writeLocalCopy,
} from "./localCopy.js";
import { DraftPanel } from "./panel/DraftPanel.js";
import { trackSave } from "./pendingSaves.js";
import { ArticleStateBanner, ArticleStateBody } from "./states.js";
import { StatusWord } from "./status.js";
import { TitleField } from "./TitleField.js";
import { TopBar } from "./TopBar.js";
import { usePush } from "./usePush.js";

export type MainTab = "review" | "rewrite" | "images" | "details";
/** The history is a view of the panel, opened from the top bar, not a tab. */
export type PanelTab = MainTab | "history";

type Conflict = { theirs: ArticleDetail };

export const EDITABLE = new Set<ArticleDetail["article"]["status"]>(["review", "failed"]);

function fieldsOf(d: ArticleDetail): DraftFields {
  return {
    html: d.current_version?.html ?? "",
    title: d.article.title,
    meta_title: d.article.meta_title,
    meta_description: d.article.meta_description,
    slug: d.article.slug,
    excerpt: d.article.excerpt,
    target_keyword: d.article.target_keyword,
    secondary_keywords: d.article.secondary_keywords,
    categories: d.article.categories,
    tags: d.article.tags,
    target_word_count: d.article.target_word_count,
  };
}

export type DraftSessionProps = {
  detail: ArticleDetail;
  initialCaret: CaretContext | null;
  /**
   * Loads the article again and starts a new session. `onLoaded` runs in between. Resolves false,
   * and leaves this session open, when it could not be loaded.
   */
  onReload: (caret: CaretContext | null, onLoaded?: () => void) => Promise<boolean>;
  /** Starts a new session from the article as it is loaded now. */
  onRestart: (caret: CaretContext | null) => void;
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  mainTab: MainTab;
  rewriteInput: RewriteInput;
  onRewriteInput: (patch: Partial<RewriteInput>) => void;
  panelOpen: boolean;
  onPanelOpenChange: (open: boolean) => void;
};

/**
 * One editing session over one loaded copy of the article: the editor, autosave, conflict
 * handling, the local copy and the side panel. Remounted (new key) when the server text is
 * loaded again, so autosave always starts from what the server has.
 */
export function DraftSession({
  detail,
  initialCaret,
  onReload,
  onRestart,
  tab,
  onTabChange,
  mainTab,
  rewriteInput,
  onRewriteInput,
  panelOpen,
  onPanelOpenChange,
}: DraftSessionProps) {
  const a = detail.article;
  const qc = useQueryClient();
  const toast = useToast();
  const editor = useRef<ArticleEditorHandle>(null);
  const metaId = useId();
  const hasText = detail.current_version !== null;
  const push = usePush(detail);
  const { noticed: noticePush } = push;
  const canEdit = EDITABLE.has(a.status) && hasText;
  const editable = canEdit && !push.locked;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const initial = useMemo(() => fieldsOf(detail), [detail]);
  // The session keeps its own copy of the fields; later refetches of the article do not touch it.
  const [fields, setFieldsState] = useState<DraftFields>(initial);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const setFields = useCallback((patch: Partial<DraftFields>) => {
    setFieldsState((f) => ({ ...f, ...patch }));
  }, []);

  const revision = useRef(a.revision);
  const lastSaved = useRef<DraftFields>(initial);
  // Set by "Keep mine": the text is stored as a version of its own, so theirs stays in the history.
  const newVersion = useRef(false);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const conflictRef = useRef<Conflict | null>(null);
  conflictRef.current = conflict;
  const [diffOpen, setDiffOpen] = useState<"conflict" | "local" | null>(null);

  // This session's own local copy, and the copies that earlier sessions left behind.
  const [copyKey] = useState(() => newCopyKey(a.id));
  const [offers, setOffers] = useState<StoredCopy[]>(() =>
    readLocalCopies(a.id).filter((c) => differingFields(c, initial).length > 0),
  );
  const offer = offers[0] ?? null;
  const answered = (copy: StoredCopy) => {
    removeLocalCopy(copy.key);
    setOffers((list) => list.filter((c) => c.key !== copy.key));
  };

  /** Keeps the cached article equal to what was just saved. */
  const updateCache = useCallback(
    (change: (old: ArticleDetail) => ArticleDetail) => {
      const queryKey = qk.articles.detail(a.id);
      if (mounted.current) {
        qc.setQueryData<ArticleDetail>(queryKey, (old) => (old ? change(old) : old));
        // A fetch that started before the save would put the old text back.
        if (qc.isFetching({ queryKey, exact: true }) === 0) return;
      }
      void qc.invalidateQueries({ queryKey, exact: true });
    },
    [a.id, qc],
  );

  const loadTheirs = useCallback(
    () => api.get(`/api/articles/${a.id}`, articleDetailSchema),
    [a.id],
  );

  /** Puts what was changed here on top of their version, and carries on from their revision. */
  const adopt = useCallback(
    (theirs: ArticleDetail) => {
      const mine = fieldsRef.current;
      const base = lastSaved.current;
      const current = fieldsOf(theirs);
      // What only they changed stays theirs.
      if (mine.html === base.html && current.html !== mine.html && editor.current) {
        editor.current.replaceContent(current.html);
        current.html = editor.current.html();
      }
      const merged = mergeMine(mine, base, current);
      revision.current = theirs.article.revision;
      lastSaved.current = current;
      // The side panel reads the article from the cache.
      updateCache(() => theirs);
      // Set by hand: a save may finish after the session has closed, when nothing renders.
      fieldsRef.current = merged;
      // Rendered at once, so autosave sees the merged fields.
      flushSync(() => setFields(merged));
      return merged;
    },
    [setFields, updateCache],
  );

  const send = useCallback(
    async function attempt(v: DraftFields): Promise<void> {
      // A closed session no longer renders: autosave may hold fields from before a merge.
      if (!mounted.current) v = fieldsRef.current;
      if (conflictRef.current) throw new Error(t("draft.conflict.notSaved"));
      const prev = lastSaved.current;
      // A title is only checked when it is sent: an older, shorter one must not block saving.
      if (v.title !== prev.title && v.title.trim().length < TITLE_MIN) {
        throw new Error(t("draft.title.required"));
      }
      // Text, title and excerpt go to PUT /content; the other details to PATCH.
      const text: { html?: string; title?: string; excerpt?: string } = {};
      if (v.html !== prev.html) text.html = v.html;
      if (v.title !== prev.title) text.title = v.title.trim();
      if (v.excerpt !== prev.excerpt) text.excerpt = v.excerpt;
      const details: Record<string, unknown> = {};
      if (v.meta_title !== prev.meta_title) details.meta_title = v.meta_title;
      if (v.meta_description !== prev.meta_description)
        details.meta_description = v.meta_description;
      if (v.slug !== prev.slug) details.slug = v.slug;
      if (v.target_keyword !== prev.target_keyword) details.target_keyword = v.target_keyword;
      if (!sameList(v.secondary_keywords, prev.secondary_keywords))
        details.secondary_keywords = v.secondary_keywords;
      if (!sameList(v.categories, prev.categories)) details.categories = v.categories;
      if (!sameList(v.tags, prev.tags)) details.tags = v.tags;
      if (v.target_word_count !== prev.target_word_count)
        details.target_word_count = v.target_word_count;
      try {
        if (Object.keys(text).length > 0) {
          const force = newVersion.current && text.html !== undefined;
          const res = await api.put(
            `/api/articles/${a.id}/content`,
            {
              base_revision: revision.current,
              ...text,
              ...(force ? { force_new_version: true } : {}),
            },
            saveResponseSchema,
          );
          revision.current = res.revision;
          lastSaved.current = { ...prev, html: v.html, title: v.title, excerpt: v.excerpt };
          if (force) newVersion.current = false;
          if (res.created_version) void qc.invalidateQueries({ queryKey: qk.draft.versions(a.id) });
          const { html, ...rest } = text;
          updateCache((old) => ({
            ...old,
            article: {
              ...old.article,
              ...rest,
              revision: res.revision,
              updated_at: new Date().toISOString(),
            },
            current_version:
              old.current_version && html !== undefined
                ? {
                    ...old.current_version,
                    html,
                    id: res.current_version_id ?? old.current_version.id,
                    number: res.version_number ?? old.current_version.number,
                  }
                : old.current_version,
          }));
        }
        if (Object.keys(details).length > 0) {
          const res = await api.patch(
            `/api/articles/${a.id}`,
            { base_revision: revision.current, ...details },
            patchResponseSchema,
          );
          const before = revision.current;
          revision.current = res.revision;
          // No measurement reads tags or categories, so changing only them outdates none.
          const unmeasured = Object.keys(details).every((k) => k === "tags" || k === "categories");
          updateCache((old) => ({
            ...old,
            measurements:
              unmeasured && old.measurements?.revision === before
                ? { ...old.measurements, revision: res.revision }
                : old.measurements,
            article: {
              ...old.article,
              revision: res.revision,
              target_keyword: res.article.target_keyword,
              secondary_keywords: res.article.secondary_keywords,
              slug: res.article.slug,
              meta_title: res.article.meta_title,
              meta_description: res.article.meta_description,
              categories: res.article.categories,
              tags: res.article.tags,
              target_word_count: res.article.target_word_count,
              updated_at: new Date().toISOString(),
            },
          }));
        }
        lastSaved.current = v;
        // Text typed while this was on its way is not saved yet: its copy stays.
        if (sameFields(fieldsRef.current, v)) removeLocalCopy(copyKey);
        else writeLocalCopy(copyKey, revision.current, fieldsRef.current);
        void qc.invalidateQueries({ queryKey: qk.articles.list({}) });
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === "stale_version") {
            // Someone else (or an accepted suggestion) changed the article. If theirs cannot be
            // loaded, autosave shows that error and tries again.
            const theirs = await loadTheirs();
            if (!clashes(fieldsRef.current, lastSaved.current, fieldsOf(theirs))) {
              return attempt(adopt(theirs));
            }
            // Set at once: nothing more may be sent before the person has chosen.
            conflictRef.current = { theirs };
            setConflict(conflictRef.current);
          } else if (err.code === "push_running") {
            // Not saved. The local copy stays, and the save runs again after the push.
            noticePush();
          } else if (err.code === "not_editable" || err.code === "job_running") {
            // The article moved on somewhere else: show the state it is in now.
            void qc.invalidateQueries({ queryKey: qk.articles.detail(a.id), exact: true });
          }
        }
        throw err;
      }
    },
    [a.id, qc, copyKey, updateCache, loadTheirs, adopt, noticePush],
  );
  const save = useCallback((v: DraftFields) => trackSave(a.id, send(v)), [a.id, send]);

  const autosave = useAutosave({
    value: fields,
    save,
    enabled: canEdit,
    hold: push.hold,
    isEqual: sameFields,
  });
  const unsaved = autosave.dirty || conflict !== null;
  const leaveGuard = useLeaveGuard({
    when: unsaved,
    onBeforeLeave: conflict ? undefined : autosave.flush,
  });

  // Keep a local copy of anything not yet on the server.
  useEffect(() => {
    if (!canEdit) return;
    if (sameFields(fields, lastSaved.current)) removeLocalCopy(copyKey);
    else writeLocalCopy(copyKey, revision.current, fields);
  }, [fields, canEdit, copyKey]);

  // The status changed between two in which the editor stays open (failed to review). If the text
  // changed with it and nothing is unsaved here, show the new text. Unsaved edits stay; saving
  // them reports the conflict.
  const statusAtStart = useRef(a.status);
  useEffect(() => {
    if (a.status === statusAtStart.current || unsaved || a.revision <= revision.current) return;
    onRestart(editor.current?.caret() ?? null);
  }, [a.status, a.revision, unsaved, onRestart]);

  const ensureSaved = useCallback(async () => {
    if (conflictRef.current) {
      toast.show({ tone: "danger", title: t("draft.conflict.resolveFirst") });
      return false;
    }
    const ok = await autosave.flush();
    if (!ok) toast.show({ tone: "danger", title: t("draft.saveFirst") });
    return ok;
  }, [autosave, toast]);

  const reload = useCallback(() => onReload(editor.current?.caret() ?? null), [onReload]);

  // Toolbar and section tracking.
  const [view, setView] = useState<EditorView | null>(null);
  const [tick, setTick] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const sourcesHeading =
    typeof a.attributes.sources_heading === "string" ? a.attributes.sources_heading : null;
  const [words, setWords] = useState(() =>
    bodyWordCount(parseHtml(initial.html), sourcesHeading, a.language),
  );
  const onTransaction = useCallback((v: EditorView) => {
    setView(v);
    setTick((n) => n + 1);
  }, []);

  const [imageFocus, setImageFocus] = useState<ImageFocus | null>(null);
  const overlay = () => window.matchMedia("(max-width: 64rem)").matches;

  const ctx: DraftContextValue = {
    detail,
    articleId: a.id,
    revision: () => revision.current,
    editable,
    push,
    dirty: autosave.dirty,
    editor,
    fields,
    setFields,
    ensureSaved,
    reload,
    caret: () => editor.current?.caret() ?? null,
    currentSection: section,
    reveal: (key, quote) => {
      const found = editor.current?.reveal(key, quote);
      if (!found) toast.show({ title: t("draft.reveal.missing") });
      else if (overlay()) onPanelOpenChange(false);
    },
    openRewrite: (prefill) => {
      onRewriteInput({
        followCaret: false,
        target: prefill.sectionKey ?? WHOLE,
        quote: null,
        ...(prefill.instruction ? { instruction: prefill.instruction } : {}),
      });
      onTabChange("rewrite");
      onPanelOpenChange(true);
    },
    rewriteInput,
    setRewriteInput: onRewriteInput,
    imageFocus,
    showImages: (target) => {
      setImageFocus(target ? { ...target, nonce: Date.now() } : null);
      onTabChange("images");
      onPanelOpenChange(true);
    },
    html: () => editor.current?.html() ?? fieldsRef.current.html,
    selectedQuote: () => {
      const v = editor.current?.view();
      if (!v || v.state.selection.empty) return null;
      const { from, to } = v.state.selection;
      const a1 = sectionAt(v.state.doc, from)?.key;
      const a2 = sectionAt(v.state.doc, to)?.key;
      if (a1 !== a2) return null;
      const text = v.state.doc.textBetween(from, to, " ").trim();
      return text === "" ? null : text.slice(0, 2000);
    },
    closePanelIfOverlay: () => {
      if (overlay()) onPanelOpenChange(false);
    },
  };

  const restoreLocal = () => {
    if (!offer) return;
    const { key: _key, revision: _revision, saved_at: _savedAt, ...copy } = offer;
    if (offer.html !== fieldsRef.current.html && editor.current) {
      editor.current.replaceContent(offer.html);
      copy.html = editor.current.html();
    }
    const restored = { ...copy, title: offer.title || fields.title };
    setFields(restored);
    // The old copy goes only once this session holds the same changes.
    if (writeLocalCopy(copyKey, revision.current, { ...fieldsRef.current, ...restored })) {
      answered(offer);
    } else setOffers((list) => list.slice(1));
  };

  const keepMine = () => {
    if (!conflict) return;
    newVersion.current = true;
    conflictRef.current = null;
    setConflict(null);
    adopt(conflict.theirs);
    autosave.retry();
  };
  // The conflict stays up while their copy loads, so autosave cannot send the old revision
  // again; the reload remounts the session with their text, which clears it.
  const takeTheirs = async () => {
    await onReload(editor.current?.caret() ?? null, () => removeLocalCopy(copyKey));
  };

  const lastSavedAt = autosave.lastSavedAt ?? new Date(a.updated_at);
  const lengthNote = detail.plan?.length_note ?? null;
  const measuredRevision = detail.measurements?.revision;

  return (
    <DraftContext.Provider value={ctx}>
      <Page
        title={t("draft.pageTitle", { title: fields.title || t("draft.untitled") })}
        layout="full"
        hideHeader
      >
        {leaveGuard}
        <EditorLayout
          panelLabel={t("draft.panel.label")}
          panelOpen={panelOpen}
          onPanelOpenChange={onPanelOpenChange}
          className={s.layout}
          toolbar={
            <div className={s.bars}>
              <TopBar
                autosave={autosave}
                canEdit={canEdit}
                unsaved={unsaved}
                conflict={conflict !== null}
                panelOpen={panelOpen}
                onPanelOpenChange={onPanelOpenChange}
                historyOpen={panelOpen && tab === "history"}
                onToggleHistory={() => {
                  if (panelOpen && tab === "history") onTabChange(mainTab);
                  else {
                    onTabChange("history");
                    onPanelOpenChange(true);
                  }
                }}
                onShowReview={() => {
                  onTabChange("review");
                  onPanelOpenChange(true);
                }}
              />
              {editable && (
                <div className={s.formatBar}>
                  <Toolbar
                    view={view}
                    tick={tick}
                    linkOpen={linkOpen}
                    onLinkOpenChange={setLinkOpen}
                  />
                </div>
              )}
            </div>
          }
          panel={<DraftPanel tab={tab} mainTab={mainTab} onTabChange={onTabChange} />}
        >
          <div className={s.column}>
            <ArticleStateBanner />
            {push.locked && canEdit && (
              <Banner
                tone="info"
                title={t("draft.push.lockedTitle")}
                action={
                  push.jobId && (
                    <Button size="sm" onClick={() => push.setDialogOpen(true)}>
                      {t("draft.push.seeProgress")}
                    </Button>
                  )
                }
              >
                <p>{t("draft.push.lockedBody")}</p>
                {push.hold && autosave.dirty && <p>{t("draft.push.lockedUnsaved")}</p>}
              </Banner>
            )}
            {push.failure && (
              <Banner
                tone="danger"
                title={t("draft.push.didNotFinish")}
                onDismiss={push.dismissFailure}
              >
                {push.failure.reason ?? t("draft.push.noReason")}
              </Banner>
            )}
            {offer && (editable || a.status === "pushed" || a.status === "archived") && (
              <Banner
                tone="warning"
                title={t("draft.local.title")}
                action={
                  <div className={s.actions}>
                    {editable && (
                      <Button size="sm" variant="primary" onClick={restoreLocal}>
                        {t("draft.local.restore")}
                      </Button>
                    )}
                    <Button size="sm" variant="quiet" onClick={() => setDiffOpen("local")}>
                      {t("draft.local.see")}
                    </Button>
                    <Button size="sm" variant="quiet" onClick={() => answered(offer)}>
                      {t("draft.local.discard")}
                    </Button>
                  </div>
                }
              >
                <p>
                  {t(
                    !editable
                      ? "draft.local.bodyReadOnly"
                      : offer.revision === a.revision
                        ? "draft.local.body"
                        : "draft.local.bodyOlder",
                    { time: formatDateTime(offer.saved_at) },
                  )}
                </p>
                <p>
                  {t("draft.local.fields", {
                    fields: differingFields(offer, initial).map(fieldLabel).join(", "),
                  })}
                </p>
              </Banner>
            )}
            {conflict && (
              <Banner
                tone="danger"
                urgent
                title={t("draft.conflict.title")}
                action={
                  <div className={s.actions}>
                    <Button size="sm" onClick={() => setDiffOpen("conflict")}>
                      {t("draft.conflict.seeChanges")}
                    </Button>
                    <Button size="sm" variant="primary" onClick={keepMine}>
                      {t("draft.conflict.keepMine")}
                    </Button>
                    <Button size="sm" variant="quiet" onClick={() => void takeTheirs()}>
                      {t("draft.conflict.takeTheirs")}
                    </Button>
                  </div>
                }
              >
                {t("draft.conflict.body")}
              </Banner>
            )}

            <ContentScope lang={a.language} dir={a.direction} className={s.titleScope}>
              <TitleField
                value={fields.title}
                readOnly={!editable}
                onChange={(title) => setFields({ title })}
                onEnter={() => editor.current?.focus()}
              />
            </ContentScope>
            <p className={s.meta} id={metaId}>
              <StatusWord status={a.status} step={detail.latest_job?.current_step ?? null} />
              <span>
                {t("draft.meta.words", { count: formatNumber(words) })}
                {detail.plan &&
                  ` · ${t("draft.meta.lengthTarget", { count: formatNumber(detail.plan.target_word_count) })}`}
              </span>
              {a.target_keyword && (
                <span>
                  {t("draft.meta.keyword")}{" "}
                  <ContentScope as="span" lang={a.language} className={s.keyword}>
                    {a.target_keyword}
                  </ContentScope>
                </span>
              )}
              {hasText && (
                <span>
                  {autosave.lastSavedAt
                    ? t("draft.meta.saved", { time: formatRelative(lastSavedAt) })
                    : t("draft.meta.updated", { time: formatRelative(a.updated_at) })}
                </span>
              )}
              {typeof measuredRevision === "number" && measuredRevision !== revision.current && (
                <span className={s.stale}>{t("draft.meta.measuresStale")}</span>
              )}
            </p>

            {lengthNote && (
              <p className={s.lengthNote}>
                {t("draft.meta.lengthNote")}{" "}
                <ContentScope as="span" lang={a.language}>
                  {lengthNote}
                </ContentScope>
              </p>
            )}

            <ArticleStateBody>
              {hasText && (
                <ContentScope lang={a.language} dir={a.direction} prose className={s.prose}>
                  <ArticleEditor
                    ref={editor}
                    html={initial.html}
                    editable={editable}
                    label={t("draft.editor.label")}
                    placeholder={t("draft.editor.placeholder")}
                    initialCaret={initialCaret}
                    describedBy={metaId}
                    onChange={(html, doc) => {
                      setFields({ html });
                      setWords(bodyWordCount(doc, sourcesHeading, a.language));
                    }}
                    onSectionChange={setSection}
                    onTransaction={onTransaction}
                    onLinkShortcut={() => setLinkOpen(true)}
                  />
                </ContentScope>
              )}
            </ArticleStateBody>
          </div>
        </EditorLayout>

        <Dialog
          open={diffOpen !== null}
          onOpenChange={(open) => !open && setDiffOpen(null)}
          size="lg"
          title={t(diffOpen === "conflict" ? "draft.conflict.diffTitle" : "draft.local.diffTitle")}
          description={t(
            diffOpen === "conflict" ? "draft.conflict.diffBody" : "draft.local.diffBody",
          )}
        >
          {diffOpen === "conflict" && conflict && (
            <FieldsDiff
              before={{ ...fields, html: ctx.html() }}
              after={fieldsOf(conflict.theirs)}
              lang={a.language}
              dir={a.direction}
            />
          )}
          {diffOpen === "local" && offer && (
            <FieldsDiff before={fields} after={offer} lang={a.language} dir={a.direction} />
          )}
        </Dialog>
      </Page>
    </DraftContext.Provider>
  );
}
