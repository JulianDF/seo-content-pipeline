import {
  type Observation,
  type ObservationEventData,
  observationSchema,
} from "@scp/shared/learning";
import type { ProposedChange } from "@scp/shared/playbook";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { events, playbookChanges, playbookProposals, styleProposals } from "../../db/schema.js";

export const OBSERVE_JOB = "learning.observe";
export const COLLECT_JOB = "learning.collect";
export const PROPOSE_JOB = "learning.propose";
export const PERFORMANCE_JOB = "learning.performance";
export const HEALTH_JOB = "learning.health";

export const OBSERVATION_EVENT = "learning.observation";
export const PROPOSE_RUN_EVENT = "learning.propose_run";
export const PERFORMANCE_RUN_EVENT = "learning.performance_run";

/** Rolling window for counting evidence. */
export const WINDOW_DAYS = 90;
/**
 * An editorial pattern (a style guide proposal) or a rule the AI editor found missed (a playbook
 * proposal) needs at least this many different articles.
 */
export const MIN_ARTICLES = 3;
/** An idea-side pattern needs at least this many rejected ideas. */
export const MIN_IDEA_REJECTIONS = 5;
/** Below this share of changed words, with no comments or instructions, no model call is made. */
export const UNTOUCHED_SHARE = 0.02;
/** Below this many supporting cases a rationale says the number is small. */
export const SMALL_SAMPLE = 10;

export const DAY_MS = 24 * 3600 * 1000;

export function windowStart(now: Date, days = WINDOW_DAYS): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

export function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

const observationListSchema = z.array(observationSchema);

/** Reads an observation event's data. Malformed observations are dropped, not trusted. */
export function readObservationData(data: unknown): ObservationEventData {
  const d = asRecord(data);
  const parsed = observationListSchema.safeParse(d.observations);
  const outcome = d.outcome;
  return {
    outcome:
      outcome === "observed" ||
      outcome === "accepted_as_written" ||
      outcome === "archived_untouched" ||
      outcome === "skipped"
        ? outcome
        : "skipped",
    ...(typeof d.reason === "string" ? { reason: d.reason } : {}),
    ...(typeof d.attempts === "number" ? { attempts: d.attempts } : {}),
    article_status: typeof d.article_status === "string" ? d.article_status : "",
    baseline_version_id: typeof d.baseline_version_id === "string" ? d.baseline_version_id : null,
    final_version_id: typeof d.final_version_id === "string" ? d.final_version_id : null,
    stats: (d.stats as ObservationEventData["stats"]) ?? null,
    observations: parsed.success ? parsed.data : [],
    model_called: d.model_called === true,
    job_id: typeof d.job_id === "string" ? d.job_id : null,
  };
}

export type StoredObservation = {
  eventId: string;
  articleId: string;
  createdAt: Date;
  data: ObservationEventData;
};

/** Observation events since `since`, newest first. */
export async function listObservationEvents(
  db: Db,
  siteId: string,
  opts: { since?: Date; articleIds?: string[]; limit?: number } = {},
): Promise<StoredObservation[]> {
  const rows = await db
    .select()
    .from(events)
    .where(
      and(
        eq(events.siteId, siteId),
        eq(events.type, OBSERVATION_EVENT),
        eq(events.subjectType, "article"),
        opts.since ? gte(events.createdAt, opts.since) : undefined,
        opts.articleIds ? inArray(events.subjectId, opts.articleIds) : undefined,
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(opts.limit ?? 5000);
  return rows
    .filter((r) => r.subjectId !== null)
    .map((r) => ({
      eventId: r.id,
      articleId: r.subjectId as string,
      createdAt: r.createdAt,
      data: readObservationData(r.data),
    }));
}

/** "1 article", "3 articles". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export type { Observation };

// ---- Changes a person rejected ----

export type RejectedChange = {
  key: string;
  action: string;
  at: Date;
  /** The supporting count the rejected change carried (see `supportOf`). */
  support: number;
  /** The rule's title in the rejected change, "" when it had none. */
  title: string;
};

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * How many cases back a change, for comparing a new proposal with one that was rejected:
 * supporting articles (editorial), rejected ideas (ideas), articles where the editor found the
 * rule missed (rule health), articles analysed (performance) or sources
 * cited (research). Zero when the evidence does not say.
 */
export function supportOf(evidence: unknown): number {
  const e = asRecord(evidence);
  const counts = asRecord(e.counts);
  switch (e.kind) {
    case "editorial":
      return num(counts.supporting_articles);
    case "ideas":
      return num(counts.rejections);
    case "rule_health":
      // Evidence stored before the rule assessment counted accepted set-asides.
      return num(counts.missed ?? counts.accepted);
    case "performance":
      return num(e.analysis_articles);
    case "research":
      return Array.isArray(e.citations) ? e.citations.length : 0;
    default:
      return 0;
  }
}

/** The rule key a proposed change targets. */
export function changeKeyOf(c: ProposedChange): string {
  return c.action === "add" ? c.rule.key : c.key;
}

/**
 * Changes a person declined in the last 90 days (not the ones declined only because the rule
 * had changed meanwhile), newest first.
 */
export async function listRejectedChanges(
  db: Db,
  siteId: string,
  now: Date,
): Promise<RejectedChange[]> {
  const since = windowStart(now);
  const rows = await db
    .select({
      action: playbookChanges.action,
      before: playbookChanges.before,
      after: playbookChanges.after,
      evidence: playbookChanges.evidence,
      proposalId: playbookChanges.proposalId,
      createdAt: playbookChanges.createdAt,
      decidedAt: playbookProposals.decidedAt,
    })
    .from(playbookChanges)
    .innerJoin(playbookProposals, eq(playbookProposals.id, playbookChanges.proposalId))
    .where(and(eq(playbookChanges.siteId, siteId), eq(playbookChanges.status, "declined")));
  const proposalIds = [...new Set(rows.map((r) => r.proposalId))];
  const decided = new Map<string, Date>();
  if (proposalIds.length > 0) {
    const ev = await db
      .select({ subjectId: events.subjectId, createdAt: events.createdAt })
      .from(events)
      .where(
        and(
          eq(events.siteId, siteId),
          eq(events.type, "playbook.proposal_decided"),
          inArray(events.subjectId, proposalIds),
        ),
      );
    for (const e of ev) {
      if (!e.subjectId) continue;
      const seen = decided.get(e.subjectId);
      if (!seen || e.createdAt > seen) decided.set(e.subjectId, e.createdAt);
    }
  }
  const out: RejectedChange[] = [];
  for (const r of rows) {
    const evidence = asRecord(r.evidence);
    // Conflicts and research changes replaced by a later run are not a person's rejection.
    if (evidence.conflict !== undefined || evidence.superseded !== undefined) continue;
    const key =
      (asRecord(r.after).key as string | undefined) ??
      (asRecord(r.before).key as string | undefined);
    if (!key) continue;
    const at = r.decidedAt ?? decided.get(r.proposalId) ?? r.createdAt;
    if (at < since) continue;
    const title =
      (asRecord(r.after).title as string | undefined) ??
      (asRecord(r.before).title as string | undefined) ??
      "";
    out.push({ key, action: r.action, at, support: supportOf(evidence), title });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/**
 * Why a proposed change should not come back yet, or null. A change whose rule key and action
 * were rejected in the last 90 days is skipped, unless its support has at least doubled since
 * the rejection (a more recent rejection is the one compared with).
 */
export function rejectionBlock(
  key: string,
  action: string,
  evidence: unknown,
  rejected: readonly RejectedChange[],
): string | null {
  const last = rejected.find((r) => r.key === key && r.action === action);
  if (!last) return null;
  const now = supportOf(evidence);
  if (last.support > 0 && now >= 2 * last.support) return null;
  const when = last.at.toISOString().slice(0, 10);
  return `a person rejected the same ${action} of rule "${key}" on ${when} (supported by ${last.support}, now ${now}; it comes back only when the support has doubled)`;
}

// ---- Style proposals and idea notes a person declined or deleted ----

export const IDEA_NOTE_DELETED_EVENT = "learning.idea_note_deleted";

export type DeclinedStyle = {
  action: string;
  noteId: string | null;
  /** The proposed text, or the note's text for a retire. */
  text: string;
  at: Date;
  support: number;
};

/** Style proposals a person declined in the last 90 days, newest first. */
export async function listDeclinedStyleProposals(
  db: Db,
  siteId: string,
  now: Date,
): Promise<DeclinedStyle[]> {
  const rows = await db
    .select()
    .from(styleProposals)
    .where(
      and(
        eq(styleProposals.siteId, siteId),
        eq(styleProposals.status, "declined"),
        gte(styleProposals.decidedAt, windowStart(now)),
      ),
    )
    .orderBy(desc(styleProposals.decidedAt));
  return rows.map((r) => ({
    action: r.action,
    noteId: r.noteId,
    text: r.after ?? r.before ?? "",
    at: r.decidedAt ?? r.createdAt,
    support: supportOf(r.evidence),
  }));
}

export type DeletedNote = { text: string; at: Date; support: number };

/** Idea guidance notes a person deleted in the last 90 days, newest first. */
export async function listDeletedIdeaNotes(
  db: Db,
  siteId: string,
  now: Date,
): Promise<DeletedNote[]> {
  const rows = await db
    .select({ data: events.data, createdAt: events.createdAt })
    .from(events)
    .where(
      and(
        eq(events.siteId, siteId),
        eq(events.type, IDEA_NOTE_DELETED_EVENT),
        gte(events.createdAt, windowStart(now)),
      ),
    )
    .orderBy(desc(events.createdAt));
  return rows.map((r) => {
    const d = asRecord(r.data);
    return {
      text: typeof d.text === "string" ? d.text : "",
      at: r.createdAt,
      support: num(d.rejections),
    };
  });
}

/** Why a style proposal or idea note should not come back yet, or null. */
export function doubledSupportBlock(
  what: string,
  support: number,
  last: { at: Date; support: number } | undefined,
): string | null {
  if (!last) return null;
  if (last.support > 0 && support >= 2 * last.support) return null;
  const when = last.at.toISOString().slice(0, 10);
  return `a person ${what} on ${when} (supported by ${last.support}, now ${support}; it comes back only when the support has doubled)`;
}
