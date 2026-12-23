import type { NotificationKind } from "@scp/shared/notifications";

/** Plain English copy for each notification kind. Used by the in-app list, email and webhooks. */

export type Rendered = { title: string; body: string; link: string };

type Input = {
  kind: string;
  subjectType: string | null;
  subjectId: string | null;
  payload: Record<string, unknown>;
  baseUrl: string;
};

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : fallback;
}

function plain(v: string, max = 300): string {
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

/** Title of the subject, when the payload carries one. */
export function subjectTitle(payload: Record<string, unknown>): string | undefined {
  const t = str(payload.title);
  return t === "" ? undefined : plain(t, 200);
}

export function render(input: Input): Rendered {
  const base = input.baseUrl.replace(/\/+$/, "");
  const p = input.payload;
  const title = plain(str(p.title, "Untitled"), 200);
  const articleLink =
    input.subjectType === "article" && input.subjectId
      ? `${base}/drafts/${input.subjectId}`
      : `${base}/drafts`;
  switch (input.kind as NotificationKind | string) {
    case "draft_ready":
      return {
        title: `Draft ready: ${title}`,
        body: `The draft "${title}" is ready for your review. Read it, edit it and approve it when you are happy.`,
        link: articleLink,
      };
    case "outline_ready":
      return {
        title: `Outline ready: ${title}`,
        body: `The outline for "${title}" is ready. Review it before the full draft is written.`,
        link: articleLink,
      };
    case "job_failed": {
      const type = str(p.job_type, "A background job");
      const error = plain(str(p.error, "No error message was recorded."));
      return {
        title: `Job failed: ${type}`,
        body: `${type} failed and will not be retried. Error: ${error}`,
        link:
          input.subjectType === "article"
            ? articleLink
            : typeof p.article_id === "string" && /^[0-9a-f-]{36}$/i.test(p.article_id)
              ? `${base}/drafts/${p.article_id}`
              : `${base}/`,
      };
    }
    // Raised by versions before 0016, when research applied its own changes. Stored rows remain.
    case "playbook_updated":
      return {
        title:
          typeof p.version === "number"
            ? `Playbook updated to version ${p.version}`
            : "Playbook updated",
        body: `${plain(str(p.summary, "Playbook research changed the rules."), 400)} You can compare versions or restore an earlier one on the Playbook page.`,
        link: `${base}/playbook?tab=versions`,
      };
    case "playbook_proposal_pending":
      return {
        title: "Playbook proposal waiting for a decision",
        body: `${p.reminder === true ? "A proposed playbook change has been waiting for more than a day." : "A proposed playbook change is waiting for your decision."} ${plain(str(p.summary), 200)}`.trim(),
        link: `${base}/playbook`,
      };
    case "source_suggestions_pending":
      return {
        title: "Suggested sources waiting for a decision",
        body: `The search for playbook sources has new suggestions: ${typeof p.count === "number" ? p.count : "some"}. Accept or reject each one on the Playbook page, Sources tab.`,
        link: `${base}/playbook?tab=sources`,
      };
    case "style_proposal_pending":
      return {
        title: "Style guide proposals waiting for a decision",
        body: "Changes to the style guide, learned from editors' edits, are waiting for your decision.",
        link: `${base}/style-guide`,
      };
    case "refresh_proposed":
      return {
        title: `Refresh proposed: ${title}`,
        body: `A refresh was proposed for "${title}". Open it to compare the changes and decide.`,
        link: input.subjectType === "idea" ? `${base}/ideas` : articleLink,
      };
    case "usage_limit_reached": {
      if (p.limit_kind === "tokens") {
        const used =
          typeof p.tokens_used === "number" ? p.tokens_used.toLocaleString("en-US") : "the limit";
        const limit =
          typeof p.limit_tokens === "number" ? p.limit_tokens.toLocaleString("en-US") : "the limit";
        return {
          title: "Monthly token limit reached",
          body: `Model use is ${used} tokens of the ${limit} token monthly limit. New model calls stop until next month or until you raise the limit.`,
          link: `${base}/settings/models`,
        };
      }
      const spent = typeof p.spent_usd === "number" ? `$${p.spent_usd.toFixed(2)}` : "the limit";
      const limit = typeof p.limit_usd === "number" ? `$${p.limit_usd.toFixed(2)}` : "the limit";
      return {
        title: "Monthly usage limit reached",
        body: `Model spending is ${spent} of the ${limit} monthly limit. New model calls stop until next month or until you raise the limit.`,
        link: `${base}/settings/models`,
      };
    }
    case "connection_error": {
      const name = str(p.connection, "A connection");
      const error = plain(str(p.error, "No error message was recorded."));
      return {
        title: `Connection problem: ${name}`,
        body: `The ${name} connection reported an error: ${error}`,
        link: `${base}/settings`,
      };
    }
    default:
      return {
        title: `Notification: ${input.kind}`,
        body: `An event of type ${input.kind} was recorded.`,
        link: `${base}/`,
      };
  }
}
