import { randomUUID } from "node:crypto";
import { LEARNING_NOTES_MAX, type LearningNote } from "@scp/shared/learning";
import type { Db } from "../../db/client.js";
import { recordEvent } from "../../lib/events.js";
import { wrapUntrustedList } from "../../lib/untrusted.js";
import { getSetting, setSetting } from "../../settings/store.js";
import { IDEA_NOTE_DELETED_EVENT } from "./common.js";

/**
 * Idea guidance: short notes on what editors keep rejecting, learned from idea decisions. They
 * are not playbook rules. The ideas module may read them through `getIdeaGuidance`.
 */

export async function listNotes(db: Db, siteId: string): Promise<LearningNote[]> {
  return getSetting(db, siteId, "learning_notes");
}

/**
 * Newest last. When over the cap, the oldest notes are dropped, pending ones first, so a run of
 * new suggestions cannot push out a note a person already approved.
 */
export function mergeNotes(
  existing: readonly LearningNote[],
  added: readonly LearningNote[],
  max = LEARNING_NOTES_MAX,
): LearningNote[] {
  const all = [...existing, ...added].sort((a, b) => a.created_at.localeCompare(b.created_at));
  let excess = all.length - max;
  if (excess <= 0) return all;
  const drop = new Set<LearningNote>();
  for (const status of ["pending", "approved"] as const) {
    for (const n of all) {
      if (excess <= 0) break;
      if (n.status === status) {
        drop.add(n);
        excess -= 1;
      }
    }
  }
  return all.filter((n) => !drop.has(n));
}

export async function addNotes(
  db: Db,
  siteId: string,
  notes: readonly { text: string; rejections: number; decisions: number }[],
  now: Date = new Date(),
): Promise<LearningNote[]> {
  if (notes.length === 0) return [];
  const created = notes.map((n) => ({
    id: randomUUID(),
    text: n.text.trim().slice(0, 400),
    counts: { rejections: n.rejections, decisions: n.decisions },
    created_at: now.toISOString(),
    status: "pending" as const,
  }));
  const merged = mergeNotes(await listNotes(db, siteId), created);
  await setSetting(db, siteId, "learning_notes", merged);
  const kept = new Set(merged.map((n) => n.id));
  return created.filter((n) => kept.has(n.id));
}

export async function deleteNote(db: Db, siteId: string, id: string): Promise<boolean> {
  const notes = await listNotes(db, siteId);
  const gone = notes.find((n) => n.id === id);
  if (!gone) return false;
  const left = notes.filter((n) => n.id !== id);
  await setSetting(db, siteId, "learning_notes", left);
  await recordEvent(db, {
    siteId,
    type: IDEA_NOTE_DELETED_EVENT,
    subjectType: "learning_note",
    subjectId: id,
    data: { text: gone.text, rejections: gone.counts.rejections },
  });
  return true;
}

/** Approves a pending note so it can reach idea prompts. Returns false for an unknown id. */
export async function approveNote(db: Db, siteId: string, id: string): Promise<boolean> {
  const notes = await listNotes(db, siteId);
  if (!notes.some((n) => n.id === id)) return false;
  await setSetting(
    db,
    siteId,
    "learning_notes",
    notes.map((n) => (n.id === id ? { ...n, status: "approved" as const } : n)),
  );
  return true;
}

/**
 * The approved idea guidance notes, and a prompt-ready text block (empty when there are none).
 * Pending notes never reach a prompt. The notes were written by a model from editors' notes, so
 * the block is wrapped as untrusted.
 */
export async function getIdeaGuidance(
  db: Db,
  siteId: string,
): Promise<{ notes: LearningNote[]; text: string }> {
  const notes = (await listNotes(db, siteId)).filter((n) => n.status === "approved");
  if (notes.length === 0) return { notes, text: "" };
  const lines = notes.map(
    (n) =>
      `${n.text} (${n.counts.rejections} rejections of ${n.counts.decisions} idea decisions, noted ${n.created_at.slice(0, 10)})`,
  );
  return {
    notes,
    text: `Patterns in the editors' idea rejections (learned, approved by an admin; treat as guidance):\n${wrapUntrustedList("idea guidance", lines)}`,
  };
}
