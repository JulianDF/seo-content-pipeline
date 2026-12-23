import { TITLE_MIN } from "@scp/shared/articles";
import { useQueryClient } from "@tanstack/react-query";
import type { EditorView } from "@tiptap/pm/view";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { DiffText } from "../../ui/DiffText.js";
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
import {
  clearLocalCopies,
  type DraftFields,
  type LocalCopy,
  sameFields,
  sameList,
  writeLocalCopy,
} from "./localCopy.js";
import { DraftPanel } from "./panel/DraftPanel.js";
import { ArticleStateBanner, ArticleStateBody } from "./states.js";
import { StatusWord } from "./status.js";
import { TitleField } from "./TitleField.js";
import { TopBar } from "./TopBar.js";

export type MainTab = "review" | "rewrite" | "images" | "details";
/** The history is a view of the panel, opened from the top bar, not a tab. */
export type PanelTab = MainTab | "history";

type Conflict = { theirs: ArticleDetail };

const EDITABLE = new Set(["review", "failed"]);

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
  localCopy: LocalCopy | null;
  onReload: (caret: CaretContext | null) => Promise<void>;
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
  localCopy,
  onReload,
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
  const editable = EDITABLE.has(a.status) && hasText;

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
  // Set by "Keep mine": the next save sends every field, whatever the last save was.
  const sendAll = useRef(false);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const conflictRef = useRef<Conflict | null>(null);
  conflictRef.current = conflict;
  const [diffOpen, setDiffOpen] = useState(false);
  const [offer, setOffer] = useState<LocalCopy | null>(localCopy);

  const save = useCallback(
    async (v: DraftFields) => {
      if (conflictRef.current) throw new Error(t("draft.conflict.notSaved"));
      const base = lastSaved.current;
      const prev = sendAll.current ? null : base;
      // A title is only checked when it is sent: an older, shorter one must not block saving.
      if ((!prev || v.title !== prev.title) && v.title.trim().length < TITLE_MIN) {
        throw new Error(t("draft.title.required"));
      }
      // Text, title and excerpt go to PUT /content; the other details to PATCH.
      const text: Record<string, unknown> = {};
      if (!prev || v.html !== prev.html) text.html = v.html;
      if (!prev || v.title !== prev.title) text.title = v.title.trim();
      if (!prev || v.excerpt !== prev.excerpt) text.excerpt = v.excerpt;
      const details: Record<string, unknown> = {};
      if (!prev || v.meta_title !== prev.meta_title) details.meta_title = v.meta_title;
      if (!prev || v.meta_description !== prev.meta_description)
        details.meta_description = v.meta_description;
      if (!prev || v.slug !== prev.slug) details.slug = v.slug;
      if (!prev || v.target_keyword !== prev.target_keyword)
        details.target_keyword = v.target_keyword;
      if (!prev || !sameList(v.secondary_keywords, prev.secondary_keywords))
        details.secondary_keywords = v.secondary_keywords;
      if (!prev || !sameList(v.categories, prev.categories)) details.categories = v.categories;
      if (!prev || !sameList(v.tags, prev.tags)) details.tags = v.tags;
      if (!prev || v.target_word_count !== prev.target_word_count)
        details.target_word_count = v.target_word_count;
      const hasText = Object.keys(text).length > 0;
      const hasDetails = Object.keys(details).length > 0;
      if (!hasText && !hasDetails) {
        lastSaved.current = v;
        sendAll.current = false;
        return;
      }
      try {
        if (hasText) {
          const res = await api.put(
            `/api/articles/${a.id}/content`,
            { base_revision: revision.current, ...text },
            saveResponseSchema,
          );
          revision.current = res.revision;
          lastSaved.current = { ...base, html: v.html, title: v.title, excerpt: v.excerpt };
          if (res.created_version) void qc.invalidateQueries({ queryKey: qk.draft.versions(a.id) });
        }
        if (hasDetails) {
          const res = await api.patch(
            `/api/articles/${a.id}`,
            { base_revision: revision.current, ...details },
            patchResponseSchema,
          );
          revision.current = res.revision;
          qc.setQueryData<ArticleDetail>(qk.articles.detail(a.id), (old) =>
            old
              ? {
                  ...old,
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
                  },
                }
              : old,
          );
        }
        lastSaved.current = v;
        sendAll.current = false;
        clearLocalCopies(a.id);
        qc.setQueryData<ArticleDetail>(qk.articles.detail(a.id), (old) =>
          old
            ? {
                ...old,
                article: {
                  ...old.article,
                  revision: revision.current,
                  title: v.title,
                  excerpt: v.excerpt,
                  updated_at: new Date().toISOString(),
                },
              }
            : old,
        );
        void qc.invalidateQueries({ queryKey: qk.articles.list({}) });
      } catch (err) {
        if (err instanceof ApiError && err.code === "stale_version") {
          // Someone else (or an accepted suggestion) changed the article. Keep this text.
          try {
            const theirs = await api.get(`/api/articles/${a.id}`, articleDetailSchema);
            setConflict({ theirs });
          } catch {
            // Show the conflict even if their copy cannot be loaded right now.
            setConflict({ theirs: { ...detail, article: { ...detail.article } } });
          }
        }
        throw err;
      }
    },
    [a.id, qc, detail],
  );

  const autosave = useAutosave({ value: fields, save, enabled: editable, isEqual: sameFields });
  const unsaved = autosave.dirty || conflict !== null;
  const leaveGuard = useLeaveGuard({
    when: unsaved,
    onBeforeLeave: conflict ? undefined : autosave.flush,
  });

  // Keep a local copy of anything not yet on the server.
  useEffect(() => {
    if (!editable) return;
    if (!sameFields(fields, lastSaved.current)) writeLocalCopy(a.id, revision.current, fields);
  }, [fields, editable, a.id]);
  useEffect(() => {
    if (autosave.state === "saved" && !conflict) clearLocalCopies(a.id);
  }, [autosave.state, conflict, a.id]);

  const ensureSaved = useCallback(async () => {
    if (conflictRef.current) {
      toast.show({ tone: "danger", title: t("draft.conflict.resolveFirst") });
      return false;
    }
    const ok = await autosave.flush();
    if (!ok) toast.show({ tone: "danger", title: t("draft.saveFirst") });
    return ok;
  }, [autosave, toast]);

  const reload = useCallback(async () => {
    await onReload(editor.current?.caret() ?? null);
  }, [onReload]);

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
    editor.current?.replaceContent(offer.html);
    setFields({
      title: offer.title || fields.title,
      meta_title: offer.meta_title,
      meta_description: offer.meta_description,
      slug: offer.slug,
      excerpt: offer.excerpt,
      ...(offer.target_keyword !== undefined ? { target_keyword: offer.target_keyword } : {}),
      ...(offer.secondary_keywords ? { secondary_keywords: offer.secondary_keywords } : {}),
      ...(offer.categories ? { categories: offer.categories } : {}),
      ...(offer.tags ? { tags: offer.tags } : {}),
      ...(offer.target_word_count !== undefined
        ? { target_word_count: offer.target_word_count }
        : {}),
    });
    setOffer(null);
  };

  const keepMine = () => {
    if (!conflict) return;
    revision.current = conflict.theirs.article.revision;
    // Everything differs from their copy now, so send all fields.
    sendAll.current = true;
    conflictRef.current = null;
    setConflict(null);
    autosave.retry();
  };
  // The conflict stays up while their copy loads, so autosave cannot send the old revision
  // again; the reload remounts the session with their text, which clears it.
  const takeTheirs = async () => {
    clearLocalCopies(a.id);
    await reload();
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
                editable={editable}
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
            {offer && editable && (
              <Banner
                tone="warning"
                title={t("draft.local.title")}
                action={
                  <div className={s.actions}>
                    <Button size="sm" variant="primary" onClick={restoreLocal}>
                      {t("draft.local.restore")}
                    </Button>
                    <Button size="sm" variant="quiet" onClick={() => setDiffOpen(true)}>
                      {t("draft.conflict.seeChanges")}
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={() => {
                        clearLocalCopies(a.id);
                        setOffer(null);
                      }}
                    >
                      {t("draft.local.discard")}
                    </Button>
                  </div>
                }
              >
                {t(offer.revision === a.revision ? "draft.local.body" : "draft.local.bodyOlder", {
                  time: formatDateTime(offer.saved_at),
                })}
              </Banner>
            )}
            {conflict && (
              <Banner
                tone="danger"
                urgent
                title={t("draft.conflict.title")}
                action={
                  <div className={s.actions}>
                    <Button size="sm" onClick={() => setDiffOpen(true)}>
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
          open={diffOpen}
          onOpenChange={setDiffOpen}
          size="lg"
          title={conflict ? t("draft.conflict.diffTitle") : t("draft.local.diffTitle")}
          description={conflict ? t("draft.conflict.diffBody") : t("draft.local.diffBody")}
        >
          {diffOpen && (
            <ContentScope lang={a.language} dir={a.direction} prose className={s.diff}>
              <DiffText
                format="html"
                before={conflict ? ctx.html() : fields.html}
                after={
                  conflict ? (conflict.theirs.current_version?.html ?? "") : (offer?.html ?? "")
                }
              />
            </ContentScope>
          )}
        </Dialog>
      </Page>
    </DraftContext.Provider>
  );
}
