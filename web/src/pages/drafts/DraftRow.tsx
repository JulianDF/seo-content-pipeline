import { MoreHorizontal } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { formatDuration, formatNumber, formatRelative, hasMessage, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { IconButton } from "../../ui/IconButton.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/Menu.js";
import { robotFor } from "../../ui/robotSteps.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { Tag } from "../../ui/Tag.js";
import type { Tone } from "../../ui/tone.js";
import s from "./DraftRow.module.css";
import type { DraftRow as Draft } from "./data.js";

const TONE: Record<Draft["status"], { tone: Tone; hollow?: boolean }> = {
  review: { tone: "accent" },
  outline_review: { tone: "info" },
  queued: { tone: "neutral", hollow: true },
  working: { tone: "accent" },
  failed: { tone: "danger" },
  pushed: { tone: "success" },
  archived: { tone: "neutral", hollow: true },
};

/** What the current step does, in words. A step without its own words is shown by its name. */
function stepText(step: string): string {
  const key = `drafts.row.step.${step}`;
  return hasMessage(key) ? t(key) : t("drafts.row.step", { step });
}

export type DraftRowProps = {
  draft: Draft;
  lang: string;
  /** Current time, ticking once a second while something is running. */
  now: number;
  onArchive: () => void;
  onUnarchive: () => void;
  onRetry: () => void;
  onCancel: () => void;
  retrying: boolean;
};

/** One draft: title, status, what needs doing, and a row menu. The whole row opens the draft. */
export function DraftRow({
  draft,
  lang,
  now,
  onArchive,
  onUnarchive,
  onRetry,
  onCancel,
  retrying,
}: DraftRowProps) {
  const navigate = useNavigate();
  const job = draft.latest_job;
  const running = draft.status === "queued" || draft.status === "working";
  const status = TONE[draft.status];
  // Elapsed since the writer picked the job up, or since it was queued while it waits.
  const began = job ? (job.started_at ?? job.created_at) : null;
  const elapsed = began ? formatDuration((now - new Date(began).getTime()) / 1000) : null;

  return (
    <li className={s.row} data-status={draft.status}>
      <div className={s.main}>
        <h3 className={s.heading}>
          <Link to={`/drafts/${draft.id}`} className={s.link}>
            <ContentScope as="span" lang={lang} className={s.title}>
              {draft.title}
            </ContentScope>
          </Link>
        </h3>

        <div className={s.meta}>
          <StatusDot
            tone={status.tone}
            hollow={status.hollow}
            robot={
              draft.status === "working"
                ? (robotFor("article.write", job?.current_step) ?? "plain")
                : null
            }
          >
            {t(`drafts.status.${draft.status}`)}
          </StatusDot>
          {draft.kind === "refresh" && <Tag tone="info">{t("drafts.row.kindRefresh")}</Tag>}
          <span className={s.item}>
            <span className={s.label}>{t("drafts.row.keyword")}</span>
            {draft.target_keyword ? (
              <ContentScope as="span" lang={lang} className={s.keyword}>
                {draft.target_keyword}
              </ContentScope>
            ) : (
              <span className={s.muted}>{t("drafts.row.noKeyword")}</span>
            )}
          </span>
          <span className={s.num}>
            {draft.word_count === null
              ? t("drafts.row.wordsNone")
              : t("drafts.row.words", { count: formatNumber(draft.word_count) })}
          </span>
          <span className={s.muted}>
            {t("drafts.row.updated", { when: formatRelative(draft.updated_at, now) })}
            {draft.last_edited_by && ` ${t("drafts.row.editedBy", { name: draft.last_edited_by })}`}
          </span>
          {draft.pushed_at && (
            <span className={s.muted}>
              {t("drafts.row.pushed", { when: formatRelative(draft.pushed_at, now) })}
            </span>
          )}
          {draft.playbook_version && (
            <span className={s.quiet}>
              {t("drafts.row.playbook", { n: draft.playbook_version.number })}
            </span>
          )}
        </div>

        {draft.status === "review" && (
          <p className={s.state}>
            <span>
              {draft.editor_verdict === "approve"
                ? t("drafts.row.editorApprove")
                : draft.editor_verdict === "revised"
                  ? t("drafts.row.editorRevised")
                  : draft.editor_verdict === "needs_person"
                    ? draft.open_comments > 0
                      ? draft.open_comments === 1
                        ? t("drafts.row.editorNeedsPersonOne")
                        : t("drafts.row.editorNeedsPerson", { count: draft.open_comments })
                      : t("drafts.row.editorNeedsPersonNone")
                    : t("drafts.row.editorNone")}
            </span>
            {draft.pending_suggestions > 0 && (
              <span>
                {draft.pending_suggestions === 1
                  ? t("drafts.row.suggestion")
                  : t("drafts.row.suggestions", { count: draft.pending_suggestions })}
              </span>
            )}
          </p>
        )}
        {draft.status === "outline_review" && (
          <p className={s.state}>
            <span>{t("drafts.row.outlineWaiting")}</span>
          </p>
        )}
        {draft.status === "working" && job && (
          <p className={s.state} aria-live="off">
            {job.current_step && <span>{stepText(job.current_step)}</span>}
            <span className={s.num}>{t("drafts.row.elapsed", { time: elapsed ?? "" })}</span>
          </p>
        )}
        {draft.status === "queued" && (
          <p className={s.state}>
            <span>{t("drafts.row.waiting")}</span>
            {job && (
              <span className={s.num}>{t("drafts.row.elapsed", { time: elapsed ?? "" })}</span>
            )}
          </p>
        )}
        {draft.status === "failed" && (
          <p className={s.state}>
            <span className={s.bad}>{t("drafts.row.failedWhy")}</span>
            {job?.error && <span className={s.error}>{job.error}</span>}
          </p>
        )}
      </div>

      <div className={s.actions}>
        {draft.status === "failed" && (
          <Button size="sm" variant="secondary" loading={retrying} onClick={onRetry}>
            {t("drafts.row.retry")}
          </Button>
        )}
        <Menu>
          <MenuTrigger>
            <IconButton
              size="sm"
              label={t("drafts.row.actions", { title: draft.title })}
              icon={<MoreHorizontal aria-hidden="true" />}
            />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem onSelect={() => navigate(`/drafts/${draft.id}`)}>
              {t("drafts.action.open")}
            </MenuItem>
            {draft.status === "failed" && (
              <MenuItem onSelect={onRetry}>{t("drafts.action.retry")}</MenuItem>
            )}
            {running && job && <MenuItem onSelect={onCancel}>{t("drafts.action.cancel")}</MenuItem>}
            {!running && <MenuSeparator />}
            {draft.status === "archived" ? (
              <MenuItem onSelect={onUnarchive}>{t("drafts.action.unarchive")}</MenuItem>
            ) : (
              !running && <MenuItem onSelect={onArchive}>{t("drafts.action.archive")}</MenuItem>
            )}
          </MenuContent>
        </Menu>
      </div>
    </li>
  );
}
