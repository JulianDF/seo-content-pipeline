import type { ArticleStatus } from "@scp/shared";
import { type MessageKey, t } from "../../i18n/t.js";
import { robotFor } from "../../ui/robotSteps.js";
import { StatusDot } from "../../ui/StatusDot.js";
import type { Tone } from "../../ui/tone.js";

const TONE: Record<ArticleStatus, Tone> = {
  queued: "neutral",
  working: "accent",
  outline_review: "warning",
  review: "info",
  failed: "danger",
  pushed: "success",
  archived: "neutral",
};

export function statusLabel(status: ArticleStatus): string {
  return t(`draft.status.${status}` as MessageKey);
}

export function StatusWord({
  status,
  step = null,
}: {
  status: ArticleStatus;
  /** The current step of the writing job, which decides the robot. */
  step?: string | null;
}) {
  return (
    <StatusDot
      tone={TONE[status]}
      robot={status === "working" ? (robotFor("article.write", step) ?? "plain") : null}
      hollow={status === "queued" || status === "archived"}
    >
      {statusLabel(status)}
    </StatusDot>
  );
}
