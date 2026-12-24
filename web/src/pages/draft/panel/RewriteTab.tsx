import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Crosshair, MessageSquarePlus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { ApiError, api } from "../../../api/client.js";
import { useApiErrorToast } from "../../../api/errors.js";
import { jobViewSchema, useTrackedJob } from "../../../api/jobs.js";
import { qk } from "../../../api/keys.js";
import { useCurrentUser } from "../../../auth/auth.js";
import { formatRelative, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { DiffText } from "../../../ui/DiffText.js";
import { Field } from "../../../ui/Field.js";
import { JobProgress } from "../../../ui/JobProgress.js";
import { Robot } from "../../../ui/Robot.js";
import { Select } from "../../../ui/Select.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Textarea } from "../../../ui/Textarea.js";
import {
  acceptAllSchema,
  type CommentT,
  commentResponseSchema,
  type SuggestionT,
  versionResultSchema,
} from "../api.js";
import { useDraft, WHOLE } from "../context.js";
import { docSectionHtml, docSections, INTRO_KEY } from "../editor/html.js";
import { NotConfiguredBanner, useNotConfigured } from "../notConfigured.js";
import s from "./panel.module.css";

const REWRITE_JOB = "article.rewrite";

/** Plain text of an HTML fragment, for comparing sections. */
function textOf(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  return (doc.body.textContent ?? "").replaceAll(/\s+/g, " ").trim();
}

function useSectionOptions() {
  const draft = useDraft();
  // Sections of the text as it is in the editor now (falls back to the server's list).
  const view = draft.editor.current?.view();
  const list = view
    ? docSections(view.state.doc).map((x) => ({ key: x.key, heading: x.heading, level: x.level }))
    : draft.detail.sections;
  return list.map((x) => ({
    key: x.key,
    label: x.key === INTRO_KEY ? t("draft.rewrite.intro") : x.heading,
    level: x.level,
  }));
}

export function RewriteTab() {
  const draft = useDraft();
  const { detail, articleId } = draft;
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const me = useCurrentUser();
  const models = useNotConfigured();
  const sections = useSectionOptions();
  const headingOf = (key: string) =>
    sections.find((x) => x.key === key)?.label ??
    detail.sections.find((x) => x.key === key)?.heading ??
    key;

  // ---- start a rewrite ----
  // Typed input lives with the draft (see RewriteInput), not in this tab.
  const { rewriteInput: input, setRewriteInput: setInput } = draft;
  const { followCaret, instruction, quote: useQuote } = input;
  const target = input.target ?? draft.currentSection ?? WHOLE;
  useEffect(() => {
    if (followCaret && draft.currentSection) setInput({ target: draft.currentSection });
  }, [draft.currentSection, followCaret, setInput]);

  const [jobId, setJobId] = useTrackedJob(`draft:${articleId}:rewrite`);
  // A rewrite started elsewhere (another tab or person) shows here too.
  const running = useQuery({
    queryKey: qk.jobs.list({ subject_id: articleId, status: "running", draft: "rewrite" }),
    queryFn: ({ signal }) =>
      api.get("/api/jobs", z.object({ jobs: z.array(jobViewSchema) }), {
        query: { subject_type: "article", subject_id: articleId, limit: 20 },
        signal,
      }),
    select: (d) =>
      d.jobs.find(
        (j) => j.type === REWRITE_JOB && (j.status === "queued" || j.status === "running"),
      ) ?? null,
    refetchInterval: 15_000,
  });
  const activeJob = jobId ?? running.data?.id ?? null;

  const start = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      if (!(await draft.ensureSaved())) throw new Error("unsaved");
      return api.post(
        `/api/articles/${articleId}/rewrite`,
        body,
        z.object({ job_id: z.string() }).loose(),
      );
    },
    onSuccess: (res) => {
      models.clear();
      setJobId(res.job_id);
      setInput({ instruction: "", quote: null });
    },
    onError: (err) => {
      if (err instanceof Error && err.message === "unsaved") return;
      if (err instanceof ApiError && err.code === "rewrite_in_progress") {
        void running.refetch();
        return;
      }
      if (err instanceof ApiError && err.code === "section_missing") {
        showError(err, { title: t("draft.rewrite.sectionMissing") });
        return;
      }
      if (models.capture(err)) return;
      showError(err, { title: t("draft.rewrite.startFailed") });
    },
  });

  const submit = () => {
    const text = instruction.trim();
    if (text === "") return;
    if (target === WHOLE) start.mutate({ general_instruction: text });
    else
      start.mutate({
        targets: [
          { section_key: target, instruction: text, ...(useQuote ? { quote: useQuote } : {}) },
        ],
      });
  };

  // ---- suggestions ----
  const [refused, setRefused] = useState<Record<string, string>>({});
  const decided = () => {
    void qc.invalidateQueries({ queryKey: qk.articles.list({}) });
    void qc.invalidateQueries({ queryKey: qk.nav.counts() });
  };
  const accept = useMutation({
    mutationFn: async (sug: SuggestionT) => {
      if (!(await draft.ensureSaved())) throw new Error("unsaved");
      return api.post(
        `/api/articles/${articleId}/suggestions/${sug.id}/accept`,
        {},
        versionResultSchema,
      );
    },
    onSuccess: async () => {
      decided();
      await draft.reload();
    },
    onError: (err, sug) => {
      if (err instanceof Error && err.message === "unsaved") return;
      if (
        err instanceof ApiError &&
        (err.code === "section_changed" || err.code === "already_decided")
      ) {
        setRefused((r) => ({
          ...r,
          [sug.id]:
            err.code === "section_changed"
              ? t("draft.rewrite.sectionChanged")
              : t("draft.rewrite.alreadyDecided"),
        }));
        void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
        return;
      }
      if (err instanceof ApiError && err.code === "push_running") draft.push.noticed();
      showError(err, { title: t("draft.rewrite.acceptFailed") });
    },
  });
  const reject = useMutation({
    mutationFn: (sug: SuggestionT) =>
      api.send("POST", `/api/articles/${articleId}/suggestions/${sug.id}/reject`),
    onSuccess: () => {
      decided();
      void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
    },
    onError: (err) => {
      // Someone else decided it: show what is still open.
      if (err instanceof ApiError && err.code === "already_decided")
        void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
      showError(err, { title: t("draft.rewrite.rejectFailed") });
    },
  });
  const acceptAll = useMutation({
    mutationFn: async () => {
      if (!(await draft.ensureSaved())) throw new Error("unsaved");
      return api.post(`/api/articles/${articleId}/suggestions/accept-all`, {}, acceptAllSchema);
    },
    onSuccess: async (res) => {
      decided();
      if (res.conflicts.length > 0) {
        const map: Record<string, string> = {};
        for (const id of res.conflicts) map[id] = t("draft.rewrite.sectionChanged");
        setRefused(map);
      }
      await draft.reload();
    },
    onError: (err) => {
      if (err instanceof Error && err.message === "unsaved") return;
      if (err instanceof ApiError && err.code === "push_running") draft.push.noticed();
      showError(err, { title: t("draft.rewrite.acceptFailed") });
    },
  });

  // ---- comments ----
  const { commentBody, commentQuote, adding } = input;
  const commentSection = input.commentSection ?? INTRO_KEY;
  const addComment = useMutation({
    mutationFn: () =>
      api.post(
        `/api/articles/${articleId}/comments`,
        {
          section_key: commentSection,
          body: commentBody.trim(),
          ...(commentQuote ? { quote: commentQuote } : {}),
        },
        commentResponseSchema,
      ),
    onSuccess: () => {
      setInput({ commentBody: "", commentQuote: null, adding: false });
      void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "unknown_section") {
        showError(err, { title: t("draft.comments.unknownSection") });
        return;
      }
      showError(err, { title: t("draft.comments.addFailed") });
    },
  });
  const setStatus = useMutation({
    mutationFn: ({ c, status }: { c: CommentT; status: "open" | "dismissed" }) =>
      api.patch(`/api/articles/${articleId}/comments/${c.id}`, { status }, commentResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) }),
    onError: (err) => showError(err, { title: t("draft.comments.updateFailed") }),
  });
  const remove = useMutation({
    mutationFn: (c: CommentT) => api.send("DELETE", `/api/articles/${articleId}/comments/${c.id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) }),
    onError: (err) => showError(err, { title: t("draft.comments.deleteFailed") }),
  });

  const open = detail.comments.filter((c) => c.status === "open");
  const closed = detail.comments.filter((c) => c.status !== "open");
  const lang = detail.article.language;
  const dir = detail.article.direction;

  const currentHtmlFor = useMemo(
    () => (key: string) => {
      const v = draft.editor.current?.view();
      return v ? docSectionHtml(v.state.doc, key, null) : null;
    },
    [draft.editor],
  );

  return (
    <div className={s.stack}>
      <NotConfiguredBanner problem={models.problem} onDismiss={models.clear} />
      {/* Pending suggestions first: they wait on a decision. */}
      {detail.suggestions.length > 0 && (
        <section aria-labelledby="sug-title" className={s.stack}>
          <div className={s.rowBetween}>
            <h3 id="sug-title" className={s.groupTitle}>
              {t("draft.rewrite.pending", { count: detail.suggestions.length })}
            </h3>
            {detail.suggestions.length > 1 && draft.editable && (
              <Button
                size="sm"
                icon={<Check />}
                loading={acceptAll.isPending}
                onClick={() => acceptAll.mutate()}
              >
                {t("draft.rewrite.acceptAll")}
              </Button>
            )}
          </div>
          <ul className={s.checkList}>
            {detail.suggestions.map((sug) => {
              const current = currentHtmlFor(sug.section_key);
              const changed = current !== null && textOf(current) !== textOf(sug.original_html);
              const missing = current === null;
              return (
                <li key={sug.id} className={s.suggestion}>
                  <p className={s.checkTitle}>{headingOf(sug.section_key)}</p>
                  {sug.instruction && (
                    <p className={s.why}>
                      <span className={s.label}>{t("draft.rewrite.asked")}</span>{" "}
                      <ContentScope as="span" lang={lang} dir={dir}>
                        {sug.instruction}
                      </ContentScope>
                    </p>
                  )}
                  <p className={s.found}>{sug.summary}</p>
                  {(changed || missing) && (
                    <p className={s.warnText}>
                      {missing ? t("draft.rewrite.sectionGone") : t("draft.rewrite.changedSince")}
                    </p>
                  )}
                  <ContentScope lang={lang} dir={dir} className={s.diffBox}>
                    <DiffText
                      format="html"
                      before={current ?? sug.original_html}
                      after={sug.proposed_html}
                    />
                  </ContentScope>
                  {refused[sug.id] && (
                    <Banner
                      tone="warning"
                      title={refused[sug.id]}
                      action={
                        <Button
                          size="sm"
                          onClick={() =>
                            setInput({
                              followCaret: false,
                              target: sug.section_key,
                              instruction: sug.instruction || sug.summary,
                            })
                          }
                        >
                          {t("draft.rewrite.regenerate")}
                        </Button>
                      }
                    />
                  )}
                  <div className={s.actions}>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Check />}
                      disabled={!draft.editable}
                      loading={accept.isPending && accept.variables?.id === sug.id}
                      onClick={() => accept.mutate(sug)}
                    >
                      {t("draft.rewrite.accept")}
                    </Button>
                    <Button
                      size="sm"
                      icon={<X />}
                      disabled={draft.push.locked}
                      loading={reject.isPending && reject.variables?.id === sug.id}
                      onClick={() => reject.mutate(sug)}
                    >
                      {t("draft.rewrite.reject")}
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      icon={<Crosshair />}
                      onClick={() => draft.reveal(sug.section_key)}
                    >
                      {t("draft.review.show")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {activeJob && (
        <JobProgress
          jobId={activeJob}
          title={t("draft.rewrite.progress")}
          steps={[{ name: "Plan rewrite", label: t("draft.rewrite.stepPlan") }]}
          onSettled={(job) => {
            void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
            void running.refetch();
            if (job.status === "succeeded") setJobId(null);
          }}
        />
      )}

      {draft.editable ? (
        <form
          className={s.stack}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          aria-labelledby="rw-title"
        >
          <h3 id="rw-title" className={s.groupTitle}>
            {t("draft.rewrite.title")}
          </h3>
          <Field label={t("draft.rewrite.target")} help={t("draft.rewrite.targetHelp")}>
            <Select
              value={target}
              onChange={(e) => setInput({ followCaret: false, target: e.target.value })}
            >
              <option value={WHOLE}>{t("draft.rewrite.whole")}</option>
              {sections.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.level > 2 ? "\u00a0\u00a0".repeat(x.level - 2) : ""}
                  {x.label}
                </option>
              ))}
            </Select>
          </Field>
          {target !== WHOLE && (
            <div className={s.actions}>
              <Button
                size="sm"
                variant="quiet"
                onClick={() =>
                  setInput({
                    followCaret: true,
                    ...(draft.currentSection ? { target: draft.currentSection } : {}),
                  })
                }
                disabled={followCaret}
              >
                {t("draft.rewrite.followCaret")}
              </Button>
              <Button
                size="sm"
                variant="quiet"
                onClick={() => setInput({ quote: draft.selectedQuote() })}
              >
                {t("draft.rewrite.useSelection")}
              </Button>
            </div>
          )}
          {useQuote && (
            <p className={s.quote}>
              <span className={s.label}>{t("draft.rewrite.quote")}</span>{" "}
              <ContentScope as="span" lang={lang}>
                {useQuote}
              </ContentScope>{" "}
              <button
                type="button"
                className={s.inlineButton}
                onClick={() => setInput({ quote: null })}
              >
                {t("draft.rewrite.clearQuote")}
              </button>
            </p>
          )}
          <Field label={t("draft.rewrite.instruction")} help={t("draft.rewrite.instructionHelp")}>
            <Textarea
              minRows={3}
              maxLength={4000}
              value={instruction}
              onChange={(e) => setInput({ instruction: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </Field>
          <div className={s.actions}>
            <Button
              type="submit"
              variant="secondary"
              icon={<Robot as="writer" size="text" />}
              loading={start.isPending}
              disabled={instruction.trim() === "" || activeJob !== null}
            >
              {t("draft.rewrite.start")}
            </Button>
          </div>
          {activeJob && <p className={s.muted}>{t("draft.rewrite.oneAtATime")}</p>}
        </form>
      ) : (
        <p className={s.muted}>
          {t(draft.push.locked ? "draft.push.lockedNote" : "draft.rewrite.readOnly")}
        </p>
      )}

      <section aria-labelledby="comments-title" className={s.stack}>
        <div className={s.rowBetween}>
          <h3 id="comments-title" className={s.groupTitle}>
            {t("draft.comments.title", { count: open.length })}
          </h3>
          {detail.current_version && !adding && (
            <Button
              size="sm"
              icon={<MessageSquarePlus />}
              onClick={() => {
                setInput({
                  adding: true,
                  commentSection: draft.currentSection ?? sections[0]?.key ?? INTRO_KEY,
                  commentQuote: draft.selectedQuote(),
                });
              }}
            >
              {t("draft.comments.add")}
            </Button>
          )}
        </div>
        {adding && (
          <form
            className={s.stack}
            onSubmit={(e) => {
              e.preventDefault();
              if (commentBody.trim() !== "") addComment.mutate();
            }}
          >
            <Field label={t("draft.comments.section")}>
              <Select
                value={commentSection}
                onChange={(e) => setInput({ commentSection: e.target.value })}
              >
                {sections.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </Select>
            </Field>
            {commentQuote && (
              <p className={s.quote}>
                <span className={s.label}>{t("draft.rewrite.quote")}</span>{" "}
                <ContentScope as="span" lang={lang}>
                  {commentQuote}
                </ContentScope>
              </p>
            )}
            <Field label={t("draft.comments.body")}>
              <Textarea
                minRows={2}
                maxLength={4000}
                value={commentBody}
                onChange={(e) => setInput({ commentBody: e.target.value })}
                autoFocus
              />
            </Field>
            <div className={s.actions}>
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                loading={addComment.isPending}
                disabled={commentBody.trim() === ""}
              >
                {t("draft.comments.save")}
              </Button>
              <Button size="sm" variant="quiet" onClick={() => setInput({ adding: false })}>
                {t("common.cancel")}
              </Button>
            </div>
          </form>
        )}
        {open.length === 0 && !adding && <p className={s.muted}>{t("draft.comments.none")}</p>}
        <ul className={s.checkList}>
          {open.map((c) => (
            <CommentItem
              key={c.id}
              c={c}
              heading={headingOf(c.section_key)}
              mine={c.created_by === me.id || me.role === "admin"}
              onShow={() => draft.reveal(c.section_key, c.quote ?? undefined)}
              onToggle={() => setStatus.mutate({ c, status: "dismissed" })}
              onDelete={() => remove.mutate(c)}
              lang={lang}
            />
          ))}
        </ul>
        {open.length > 0 && draft.editable && (
          <Button
            size="sm"
            icon={<Robot as="writer" size="text" />}
            disabled={activeJob !== null}
            loading={start.isPending}
            onClick={() => start.mutate({ comment_ids: open.map((c) => c.id) })}
          >
            {open.length === 1
              ? t("draft.comments.rewriteAllOne")
              : t("draft.comments.rewriteAll", { count: open.length })}
          </Button>
        )}
        {closed.length > 0 && (
          <details className={s.details}>
            <summary className={s.summary}>
              {t("draft.comments.closed", { count: closed.length })}
            </summary>
            <ul className={s.checkList}>
              {closed.map((c) => (
                <CommentItem
                  key={c.id}
                  c={c}
                  heading={headingOf(c.section_key)}
                  mine={c.created_by === me.id || me.role === "admin"}
                  onShow={() => draft.reveal(c.section_key, c.quote ?? undefined)}
                  onToggle={() => setStatus.mutate({ c, status: "open" })}
                  onDelete={() => remove.mutate(c)}
                  lang={lang}
                />
              ))}
            </ul>
          </details>
        )}
      </section>
    </div>
  );
}

function CommentItem({
  c,
  heading,
  mine,
  onShow,
  onToggle,
  onDelete,
  lang,
}: {
  c: CommentT;
  heading: string;
  mine: boolean;
  onShow: () => void;
  onToggle: () => void;
  onDelete: () => void;
  lang: string;
}) {
  return (
    <li className={s.check}>
      <div className={s.rowBetween}>
        <span className={s.checkTitle}>{heading}</span>
        <StatusDot
          tone={c.status === "open" ? "warning" : c.status === "applied" ? "success" : "neutral"}
          hollow={c.status === "dismissed"}
        >
          {c.status === "open"
            ? t("draft.comments.open")
            : c.status === "applied"
              ? t("draft.comments.applied")
              : t("draft.comments.resolved")}
        </StatusDot>
      </div>
      {c.quote && (
        <ContentScope as="p" lang={lang} className={s.quote}>
          {c.quote}
        </ContentScope>
      )}
      <p className={s.found}>{c.body}</p>
      <p className={s.muted}>{formatRelative(c.created_at)}</p>
      <div className={s.actions}>
        <Button size="sm" variant="quiet" icon={<Crosshair />} onClick={onShow}>
          {t("draft.review.show")}
        </Button>
        <Button size="sm" variant="quiet" onClick={onToggle}>
          {c.status === "open" ? t("draft.comments.resolve") : t("draft.comments.reopen")}
        </Button>
        {mine && (
          <Button size="sm" variant="quiet" onClick={onDelete}>
            {t("draft.comments.delete")}
          </Button>
        )}
      </div>
    </li>
  );
}
