import type { IdeaView } from "@scp/shared/ideas";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { formatDate, hasMessage, type MessageKey, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Checkbox } from "../../ui/Checkbox.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Link } from "../../ui/Link.js";
import { Tag } from "../../ui/Tag.js";
import { IdeaDetail } from "./IdeaDetail.js";
import s from "./IdeaRow.module.css";
import { evidenceFacts, refreshPost } from "./why.js";

export type IdeaRowProps = {
  idea: IdeaView;
  lang: string;
  expanded: boolean;
  onToggle: () => void;
  selectable: boolean;
  selected: boolean;
  onSelect: (selected: boolean) => void;
  /** True while this idea is being accepted. */
  writing: boolean;
  onWrite: () => void;
  onEdit: () => void;
  onReject: () => void;
  onReopen: () => void;
  reopening: boolean;
};

function intentLabel(intent: string): string {
  const key = `ideas.intent.${intent}`;
  return hasMessage(key) ? t(key) : intent;
}

export function reasonLabel(reason: string): string {
  const key = `ideas.reason.${reason}`;
  return hasMessage(key) ? t(key as MessageKey) : reason;
}

/** One idea: title, kind, keyword, intent, cluster and the evidence in one line. Expands. */
export function IdeaRow({
  idea,
  lang,
  expanded,
  onToggle,
  selectable,
  selected,
  onSelect,
  writing,
  onWrite,
  onEdit,
  onReject,
  onReopen,
  reopening,
}: IdeaRowProps) {
  const detailId = useId();
  const facts = evidenceFacts(idea);
  const post = idea.kind === "refresh" ? refreshPost(idea) : null;
  const cluster = idea.evidence.cluster?.name;
  const rationale = idea.evidence.rationale.trim();

  return (
    <li
      className={s.row}
      data-selected={selected || undefined}
      data-expanded={expanded || undefined}
    >
      <div className={s.select}>
        {selectable && (
          <Checkbox checked={selected} onChange={(e) => onSelect(e.target.checked)}>
            <span className="visually-hidden">{t("ideas.row.select", { title: idea.title })}</span>
          </Checkbox>
        )}
      </div>

      <div className={s.main}>
        <div className={s.headline}>
          <h2 className={s.heading}>
            <button
              type="button"
              className={s.toggle}
              aria-expanded={expanded}
              aria-controls={detailId}
              onClick={onToggle}
            >
              <ChevronRight className={s.chevron} aria-hidden="true" />
              <ContentScope as="span" lang={lang} className={s.title}>
                {idea.title}
              </ContentScope>
            </button>
          </h2>
          {/* Ideas added by hand have no ranking score. */}
          {idea.score > 0 && (
            <span
              className={s.score}
              title={t("ideas.row.scoreLabel", { score: Math.round(idea.score * 100) })}
            >
              {t("ideas.row.score", { score: Math.round(idea.score * 100) })}
            </span>
          )}
        </div>

        <div className={s.meta}>
          <Tag tone={idea.kind === "refresh" ? "info" : "neutral"}>
            {t(idea.kind === "refresh" ? "ideas.kind.refresh" : "ideas.kind.new")}
          </Tag>
          {idea.kind === "refresh" && (
            <span className={s.item}>
              <span className={s.label}>{t("ideas.kind.refreshOf")}</span>
              {post ? (
                <Link to={post.url} external>
                  <ContentScope as="span" lang={lang}>
                    {post.title}
                  </ContentScope>
                </Link>
              ) : (
                <span>{t("ideas.kind.refreshUnknown")}</span>
              )}
            </span>
          )}
          <span className={s.item}>
            <span className={s.label}>{t("ideas.row.keyword")}</span>
            {idea.target_keyword ? (
              <ContentScope as="span" lang={lang} className={s.keyword}>
                {idea.target_keyword}
              </ContentScope>
            ) : (
              <span className={s.muted}>{t("ideas.row.noKeyword")}</span>
            )}
          </span>
          {idea.intent && (
            <span className={s.item}>
              <span className={s.label}>{t("ideas.row.intent")}</span>
              <span>{intentLabel(idea.intent)}</span>
            </span>
          )}
          {cluster && (
            <span className={s.item}>
              <span className={s.label}>{t("ideas.row.cluster")}</span>
              <ContentScope as="span" lang={lang}>
                {cluster}
              </ContentScope>
            </span>
          )}
          {idea.evidence.estimated && (
            <span title={t("ideas.row.estimateHelp")}>
              <Tag tone="warning">{t("ideas.row.estimate")}</Tag>
            </span>
          )}
        </div>

        <p className={s.why}>
          {rationale ? (
            <ContentScope as="span" lang={lang} className={s.rationale}>
              {rationale}
            </ContentScope>
          ) : (
            facts.length === 0 && <span className={s.muted}>{t("ideas.row.noWhy")}</span>
          )}
          {facts.length > 0 && (
            <span className={s.facts}>
              {facts.map((f) => (
                <span key={f} className={s.fact}>
                  {f}
                </span>
              ))}
            </span>
          )}
        </p>

        {idea.status === "rejected" && (
          <p className={s.decision}>
            <strong>
              {t("ideas.row.rejectedFor", { reason: reasonLabel(idea.reject_reason ?? "") })}
            </strong>
            {idea.decided_at && (
              <span>
                {" "}
                · {t("ideas.row.decidedOn", { date: formatDate(idea.decided_at) })}
                {idea.decided_by && ` ${t("ideas.row.decidedBy", { name: idea.decided_by })}`}
              </span>
            )}
            {idea.reject_note && (
              <span className={s.note}>
                {t("ideas.row.rejectedNote")}: {idea.reject_note}
              </span>
            )}
          </p>
        )}
        {idea.status === "accepted" && idea.decided_at && (
          <p className={s.decision}>
            {t("ideas.row.acceptedOn", { date: formatDate(idea.decided_at) })}
            {idea.decided_by && ` ${t("ideas.row.decidedBy", { name: idea.decided_by })}`}
          </p>
        )}

        <div id={detailId} hidden={!expanded} className={s.detail}>
          {expanded && <IdeaDetail idea={idea} lang={lang} />}
        </div>
      </div>

      <div className={s.actions}>
        {idea.status === "open" && (
          <>
            <Button size="sm" loading={writing} onClick={onWrite}>
              {t("ideas.row.write")}
            </Button>
            <Button size="sm" variant="quiet" disabled={writing} onClick={onEdit}>
              {t("ideas.row.edit")}
            </Button>
            <Button size="sm" variant="quiet" disabled={writing} onClick={onReject}>
              {t("ideas.row.reject")}
            </Button>
          </>
        )}
        {idea.status === "accepted" && idea.article_id && (
          <Link to={`/drafts/${idea.article_id}`}>{t("ideas.row.openDraft")}</Link>
        )}
        {idea.status === "rejected" && (
          <Button size="sm" loading={reopening} onClick={onReopen}>
            {t("ideas.row.reopen")}
          </Button>
        )}
      </div>
    </li>
  );
}
