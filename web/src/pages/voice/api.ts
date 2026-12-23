import {
  styleNoteOriginSchema,
  styleNoteStatusSchema,
  styleProposalActionSchema,
  styleProposalStatusSchema,
} from "@scp/shared";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";

/*
 * The style guide routes return plain types from @scp/shared/style-guide without zod schemas, so
 * these schemas mirror those types and the route handlers in server/src/modules/voice/index.ts.
 */

export const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  origin: styleNoteOriginSchema,
  status: styleNoteStatusSchema,
  created_at: z.string(),
  updated_at: z.string(),
});
export type StyleNoteT = z.infer<typeof noteSchema>;

export const proposalSchema = z.object({
  id: z.string(),
  action: styleProposalActionSchema,
  note_id: z.string().nullable(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  rationale: z.string(),
  evidence: z.record(z.string(), z.unknown()),
  status: styleProposalStatusSchema,
  decision_reason: z.string().nullable(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
});
export type StyleProposalT = z.infer<typeof proposalSchema>;

const guideSchema = z.object({
  notes: z.array(noteSchema),
  pending_proposals: z.number(),
  /** The style guide as the writer and the editor receive it. */
  prompt_text: z.string(),
});

export const noteResponseSchema = z.object({ note: noteSchema });
export const decideResponseSchema = z.object({ proposal: proposalSchema });

export function useStyleGuide() {
  return useQuery({
    queryKey: qk.styleGuide.guide(),
    queryFn: ({ signal }) => api.get("/api/style-guide", guideSchema, { signal }),
  });
}

export function useStyleProposals(status: "pending" | "approved" | "declined") {
  return useQuery({
    queryKey: qk.styleGuide.proposals(status),
    queryFn: ({ signal }) =>
      api.get("/api/style-guide/proposals", z.object({ proposals: z.array(proposalSchema) }), {
        signal,
        query: { status },
      }),
  });
}

/** A text added by hand as an example of voice (shared/src/style-guide.ts, `ReferenceText`). */
export const referenceSchema = z.object({
  id: z.string(),
  label: z.string(),
  note: z.string(),
  source_url: z.string().nullable(),
  text: z.string(),
  word_count: z.number(),
  pinned: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ReferenceT = z.infer<typeof referenceSchema>;

export const referenceResponseSchema = z.object({ reference: referenceSchema });

export function useReferences() {
  return useQuery({
    queryKey: qk.styleGuide.references(),
    queryFn: ({ signal }) =>
      api.get("/api/voice/references", z.object({ references: z.array(referenceSchema) }), {
        signal,
      }),
  });
}
