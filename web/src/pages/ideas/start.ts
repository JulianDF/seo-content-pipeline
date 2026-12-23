import type { IdeaView } from "@scp/shared/ideas";

/** The length the write window opens with: the idea's own, else the one the server would use. */
export function startLength(idea: Pick<IdeaView, "target_words" | "default_words">): string {
  return String(idea.target_words ?? idea.default_words ?? "");
}

/** What the write window saves to the idea: the length and notes that differ from it. */
export function startValues(
  idea: Pick<IdeaView, "target_words" | "writer_notes">,
  words: number | null,
  notes: string,
): { target_words?: number | null; writer_notes?: string | null } {
  const writerNotes = notes.trim() || null;
  return {
    ...(words !== idea.target_words ? { target_words: words } : {}),
    ...(writerNotes !== idea.writer_notes ? { writer_notes: writerNotes } : {}),
  };
}
