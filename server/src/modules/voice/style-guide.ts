import type { StyleProposalAction } from "@scp/shared";
import type { StyleNote, StyleProposal } from "@scp/shared/style-guide";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { styleNotes, styleProposals } from "../../db/schema.js";
import { recordEvent } from "../../lib/events.js";
import { renderVoiceRequirements } from "./attributes.js";
import { getVoiceAttributes, getVoiceGuidance } from "./guidance.js";

/**
 * The style guide: the voice profile (with its attributes, the site owner's voice notes and the
 * brand brief) plus short style notes. The learning loop proposes changes to the notes from
 * editors' edits; an admin approves each one. Nothing here is a rule written in code.
 */

type NoteRow = typeof styleNotes.$inferSelect;
type ProposalRow = typeof styleProposals.$inferSelect;

function noteView(r: NoteRow): StyleNote {
  return {
    id: r.id,
    text: r.text,
    origin: r.origin,
    status: r.status,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

function proposalView(r: ProposalRow): StyleProposal {
  return {
    id: r.id,
    action: r.action,
    note_id: r.noteId,
    before: r.before,
    after: r.after,
    rationale: r.rationale,
    evidence:
      r.evidence && typeof r.evidence === "object" && !Array.isArray(r.evidence)
        ? (r.evidence as Record<string, unknown>)
        : {},
    status: r.status,
    decision_reason: r.decisionReason,
    job_id: r.jobId,
    created_at: r.createdAt.toISOString(),
    decided_at: r.decidedAt?.toISOString() ?? null,
    decided_by: r.decidedBy,
  };
}

export async function listStyleNotes(
  db: Db,
  siteId: string,
  opts: { includeRetired?: boolean } = {},
): Promise<StyleNote[]> {
  const rows = await db
    .select()
    .from(styleNotes)
    .where(
      opts.includeRetired
        ? eq(styleNotes.siteId, siteId)
        : and(eq(styleNotes.siteId, siteId), eq(styleNotes.status, "active")),
    )
    .orderBy(asc(styleNotes.createdAt));
  return rows.map(noteView);
}

export async function addStyleNote(
  db: Db,
  siteId: string,
  text: string,
  origin: "learned" | "manual",
): Promise<StyleNote> {
  const [row] = await db.insert(styleNotes).values({ siteId, text, origin }).returning();
  if (!row) throw new Error("Inserting a style note returned no row.");
  return noteView(row);
}

export async function updateStyleNote(
  db: Db,
  siteId: string,
  id: string,
  text: string,
): Promise<StyleNote | null> {
  const [row] = await db
    .update(styleNotes)
    .set({ text, updatedAt: new Date() })
    .where(
      and(eq(styleNotes.siteId, siteId), eq(styleNotes.id, id), eq(styleNotes.status, "active")),
    )
    .returning();
  return row ? noteView(row) : null;
}

export async function retireStyleNote(
  db: Db,
  siteId: string,
  id: string,
): Promise<StyleNote | null> {
  const [row] = await db
    .update(styleNotes)
    .set({ status: "retired", updatedAt: new Date() })
    .where(
      and(eq(styleNotes.siteId, siteId), eq(styleNotes.id, id), eq(styleNotes.status, "active")),
    )
    .returning();
  return row ? noteView(row) : null;
}

export async function listStyleProposals(
  db: Db,
  siteId: string,
  status?: "pending" | "approved" | "declined",
): Promise<StyleProposal[]> {
  const rows = await db
    .select()
    .from(styleProposals)
    .where(
      status
        ? and(eq(styleProposals.siteId, siteId), eq(styleProposals.status, status))
        : eq(styleProposals.siteId, siteId),
    )
    .orderBy(desc(styleProposals.createdAt));
  return rows.map(proposalView);
}

export async function countPendingStyleProposals(db: Db, siteId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(styleProposals)
    .where(and(eq(styleProposals.siteId, siteId), eq(styleProposals.status, "pending")));
  return row?.n ?? 0;
}

export type NewStyleProposal = {
  action: StyleProposalAction;
  noteId: string | null;
  before: string | null;
  after: string | null;
  rationale: string;
  evidence: Record<string, unknown>;
  jobId: string | null;
};

export async function createStyleProposal(
  db: Db,
  siteId: string,
  p: NewStyleProposal,
): Promise<StyleProposal> {
  const [row] = await db
    .insert(styleProposals)
    .values({
      siteId,
      action: p.action,
      noteId: p.noteId,
      before: p.before,
      after: p.after,
      rationale: p.rationale,
      evidence: p.evidence,
      jobId: p.jobId,
    })
    .returning();
  if (!row) throw new Error("Inserting a style proposal returned no row.");
  await recordEvent(db, {
    siteId,
    type: "style_guide.proposed",
    subjectType: "style_proposal",
    subjectId: row.id,
    data: { action: p.action, job_id: p.jobId },
  });
  return proposalView(row);
}

export class StyleDecisionError extends Error {
  constructor(
    readonly code: "not_found" | "already_decided" | "note_gone",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Approves or declines a proposal. Approving applies it to the notes in the same transaction.
 * `text` replaces the proposed text of an add or modify.
 */
export async function decideStyleProposal(
  db: Db,
  siteId: string,
  id: string,
  d: { approve: boolean; text?: string; reason?: string; userId: string | null },
): Promise<StyleProposal> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(styleProposals)
      .where(and(eq(styleProposals.siteId, siteId), eq(styleProposals.id, id)))
      .for("update")
      .limit(1);
    if (!row) throw new StyleDecisionError("not_found", "No such style guide proposal.");
    if (row.status !== "pending") {
      throw new StyleDecisionError("already_decided", "This proposal was already decided.");
    }
    let noteId = row.noteId;
    const after = d.text ?? row.after;
    if (d.approve) {
      if (row.action === "add") {
        const [n] = await tx
          .insert(styleNotes)
          .values({ siteId, text: after ?? "", origin: "learned" })
          .returning();
        noteId = n?.id ?? null;
      } else {
        const target = noteId;
        if (!target) throw new StyleDecisionError("note_gone", "The note no longer exists.");
        const [n] = await tx
          .update(styleNotes)
          .set(
            row.action === "retire"
              ? { status: "retired", updatedAt: new Date() }
              : { text: after ?? "", updatedAt: new Date() },
          )
          .where(
            and(
              eq(styleNotes.siteId, siteId),
              eq(styleNotes.id, target),
              eq(styleNotes.status, "active"),
            ),
          )
          .returning();
        if (!n) throw new StyleDecisionError("note_gone", "The note is no longer active.");
      }
    }
    const [updated] = await tx
      .update(styleProposals)
      .set({
        status: d.approve ? "approved" : "declined",
        noteId,
        after: row.action === "retire" ? null : after,
        decisionReason: d.reason ?? null,
        decidedAt: new Date(),
        decidedBy: d.userId,
        evidence:
          d.text !== undefined && d.text !== row.after
            ? { ...(row.evidence as Record<string, unknown>), edited_from: row.after }
            : row.evidence,
      })
      .where(eq(styleProposals.id, row.id))
      .returning();
    if (!updated) throw new Error("Updating the proposal returned no row.");
    await recordEvent(tx as unknown as Db, {
      siteId,
      type: d.approve ? "style_guide.approved" : "style_guide.declined",
      subjectType: "style_proposal",
      subjectId: row.id,
      data: { action: row.action, note_id: noteId },
    });
    return proposalView(updated);
  });
}

/**
 * The style guide as text for the writer and the editor: the voice guidance, the voice
 * attributes as facts, and the active style notes. "" when there is none of these.
 */
/** The voice attributes as requirement lines, or "" when the site has none. */
export async function getVoiceRequirementsText(db: Db, siteId: string): Promise<string> {
  const attrs = await getVoiceAttributes(db, siteId);
  return attrs ? renderVoiceRequirements(attrs) : "";
}

export async function getStyleGuideText(db: Db, siteId: string): Promise<string> {
  const parts: string[] = [];
  const voice = await getVoiceGuidance(db, siteId);
  if (voice) parts.push(voice);
  const attrs = await getVoiceAttributes(db, siteId);
  if (attrs) parts.push(`## Voice attributes\n${renderVoiceRequirements(attrs)}`);
  const notes = await listStyleNotes(db, siteId);
  if (notes.length > 0) {
    parts.push(`## House style notes\n${notes.map((n) => `- ${n.text}`).join("\n")}`);
  }
  return parts.join("\n\n");
}
