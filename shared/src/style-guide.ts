import { z } from "zod";
import type {
  StyleNoteOrigin,
  StyleNoteStatus,
  StyleProposalAction,
  StyleProposalStatus,
} from "./model.js";

/**
 * The style guide: how this site writes. It has two parts, both data:
 * - the voice profile (`GET/PUT /api/voice`), distilled from the site's posts or written by a
 *   person, with its attributes;
 * - style notes: short house-style points. People add them, and the learning loop proposes
 *   them from editors' edits. A proposal changes nothing until an admin approves it.
 * The SEO playbook is separate (`/api/playbook`).
 */

export const styleNoteTextSchema = z.string().trim().min(1).max(600);

export type StyleNote = {
  id: string;
  text: string;
  origin: StyleNoteOrigin;
  status: StyleNoteStatus;
  created_at: string;
  updated_at: string;
};

export type StyleProposal = {
  id: string;
  action: StyleProposalAction;
  /** The note a modify or retire is about; the note an approved add created. */
  note_id: string | null;
  /** The note's text before (modify, retire), or null. */
  before: string | null;
  /** The proposed text (add, modify), or null for retire. */
  after: string | null;
  rationale: string;
  evidence: Record<string, unknown>;
  status: StyleProposalStatus;
  decision_reason: string | null;
  job_id: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
};

export const createStyleNoteBodySchema = z.object({ text: styleNoteTextSchema }).strict();
export const patchStyleNoteBodySchema = z.object({ text: styleNoteTextSchema }).strict();

export const styleProposalsQuerySchema = z.object({
  status: z.enum(["pending", "approved", "declined"]).optional(),
});

/** POST /api/style-guide/proposals/:id/decide. `text` edits an add or modify while approving. */
export const decideStyleProposalBodySchema = z
  .object({
    approve: z.boolean(),
    text: styleNoteTextSchema.optional(),
    reason: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((b) => b.approve || b.text === undefined, { message: "text only applies when approving" })
  .refine((b) => !b.approve || b.reason === undefined, {
    message: "reason only applies when rejecting",
  });
export type DecideStyleProposalBody = z.infer<typeof decideStyleProposalBodySchema>;

/** GET /api/style-guide. */
export type StyleGuideView = {
  notes: StyleNote[];
  pending_proposals: number;
};

// ---- reference texts: voice examples a person adds by hand ----

/**
 * A text a person adds as an example of voice: pasted, or fetched once from a URL and kept as
 * text. Often from another site, so the writer takes voice and rhythm from it, never content or
 * phrasing. Pinned texts are used as voice examples for every article (with pinned posts, up to
 * three in all). Routes: `GET/POST /api/voice/references`, `PATCH/DELETE /api/voice/references/:id`.
 */
export type ReferenceText = {
  id: string;
  label: string;
  /** What to take from it, for example "tone only". "" when none. */
  note: string;
  /** The page it was fetched from, or null when pasted. */
  source_url: string | null;
  text: string;
  word_count: number;
  pinned: boolean;
  created_at: string;
  updated_at: string;
};

export const MAX_REFERENCE_TEXTS = 20;
export const MAX_REFERENCE_TEXT_CHARS = 30_000;

const referenceLabelSchema = z.string().trim().min(1).max(200);
const referenceNoteSchema = z.string().trim().max(500);
const referenceTextSchema = z.string().trim().min(1).max(MAX_REFERENCE_TEXT_CHARS);

/** Exactly one of `text` (pasted) and `url` (fetched once, public pages only). */
export const createReferenceTextBodySchema = z
  .object({
    label: referenceLabelSchema,
    note: referenceNoteSchema.default(""),
    pinned: z.boolean().default(true),
    text: referenceTextSchema.optional(),
    url: z
      .url({ protocol: /^https?$/ })
      .max(2000)
      .optional(),
  })
  .refine((b) => (b.text === undefined) !== (b.url === undefined), {
    message: "Give either the text or a URL to fetch it from, not both.",
  });
export type CreateReferenceTextBody = z.output<typeof createReferenceTextBodySchema>;

export const patchReferenceTextBodySchema = z
  .object({
    label: referenceLabelSchema.optional(),
    note: referenceNoteSchema.optional(),
    pinned: z.boolean().optional(),
    text: referenceTextSchema.optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), {
    message: "Nothing to change.",
  });
export type PatchReferenceTextBody = z.output<typeof patchReferenceTextBodySchema>;
