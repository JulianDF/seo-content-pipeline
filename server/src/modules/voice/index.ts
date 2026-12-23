import {
  createReferenceTextBodySchema,
  createStyleNoteBodySchema,
  decideStyleProposalBodySchema,
  patchReferenceTextBodySchema,
  patchStyleNoteBodySchema,
  styleProposalsQuerySchema,
} from "@scp/shared/style-guide";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { documents } from "../../db/schema.js";
import { registerHandler } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import { invalidRequest } from "../../lib/validation.js";
import type { AppModule } from "../types.js";
import { readVoiceAttributes, voiceAttributesSchema } from "./attributes.js";
import { DISTILL_JOB, distillNotConfigured, distillPayloadSchema, runDistill } from "./distill.js";
import { getVoiceGuidance, getVoiceProfile, type VoiceDocument } from "./guidance.js";
import {
  addReferenceText,
  deleteReferenceText,
  listReferenceRows,
  ReferenceTextError,
  referenceView,
  updateReferenceText,
} from "./references.js";
import {
  addStyleNote,
  countPendingStyleProposals,
  decideStyleProposal,
  getStyleGuideText,
  listStyleNotes,
  listStyleProposals,
  retireStyleNote,
  StyleDecisionError,
  updateStyleNote,
} from "./style-guide.js";

const idParams = z.object({ id: z.uuid() });

export { getVoiceGuidance };

const putBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().trim().min(1).max(100_000),
  /** The checkable attributes. Left out keeps the current ones; null removes them. */
  attributes: voiceAttributesSchema.nullable().optional(),
});

function view(d: VoiceDocument) {
  return {
    id: d.id,
    title: d.title,
    source: d.source,
    content: d.content,
    attributes: readVoiceAttributes(d.attributes),
    created_at: d.createdAt.toISOString(),
    updated_at: d.updatedAt.toISOString(),
  };
}

const mod: AppModule = {
  name: "voice",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    app.get("/api/voice", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const profile = await getVoiceProfile(db, siteId);
      return {
        profile: profile ? view(profile) : null,
        guidance: await getVoiceGuidance(db, siteId),
      };
    });

    /** Saves the user's own version. It becomes source "manual" and is never overwritten. */
    app.put("/api/voice", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = putBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const siteId = await ctx.getSiteId();
      const current = await getVoiceProfile(db, siteId);
      const title = body.data.title ?? "Voice profile";
      const now = new Date();
      let row: VoiceDocument | undefined;
      if (current) {
        [row] = await db
          .update(documents)
          .set({
            title,
            content: body.data.content,
            source: "manual",
            ...(body.data.attributes !== undefined ? { attributes: body.data.attributes } : {}),
            updatedAt: now,
          })
          .where(and(eq(documents.siteId, siteId), eq(documents.id, current.id)))
          .returning();
      } else {
        [row] = await db
          .insert(documents)
          .values({
            siteId,
            kind: "voice_profile",
            title,
            content: body.data.content,
            source: "manual",
            attributes: body.data.attributes ?? null,
          })
          .returning();
      }
      if (!row) throw new Error("voice profile save failed");
      await recordEvent(db, {
        siteId,
        type: "voice.profile_saved",
        subjectType: "document",
        subjectId: row.id,
        actorUserId: req.user?.id ?? null,
      });
      return { profile: view(row) };
    });

    // ---- style guide: voice profile (above) plus style notes and learned proposals ----

    app.get("/api/style-guide", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      return {
        notes: await listStyleNotes(db, siteId),
        pending_proposals: await countPendingStyleProposals(db, siteId),
        /** The style guide as the writer and the editor receive it. */
        prompt_text: await getStyleGuideText(db, siteId),
      };
    });

    app.post("/api/style-guide/notes", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = createStyleNoteBodySchema.safeParse(req.body);
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const siteId = await ctx.getSiteId();
      const note = await addStyleNote(db, siteId, body.data.text, "manual");
      return reply.code(201).send({ note });
    });

    app.patch(
      "/api/style-guide/notes/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const body = patchStyleNoteBodySchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send(invalidRequest(body));
        const siteId = await ctx.getSiteId();
        const note = await updateStyleNote(db, siteId, params.data.id, body.data.text);
        if (!note) return reply.code(404).send({ error: "not_found" });
        return { note };
      },
    );

    app.delete(
      "/api/style-guide/notes/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const siteId = await ctx.getSiteId();
        const note = await retireStyleNote(db, siteId, params.data.id);
        if (!note) return reply.code(404).send({ error: "not_found" });
        return { note };
      },
    );

    // ---- reference texts: voice examples added by hand ----

    app.get("/api/voice/references", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      return { references: (await listReferenceRows(db, siteId)).map(referenceView) };
    });

    /** Pasted text, or a public URL fetched once now and kept as text. */
    app.post("/api/voice/references", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = createReferenceTextBodySchema.safeParse(req.body);
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const siteId = await ctx.getSiteId();
      try {
        const row = await addReferenceText(db, siteId, body.data);
        await recordEvent(db, {
          siteId,
          type: "voice.reference_added",
          subjectType: "reference_text",
          subjectId: row.id,
          actorUserId: req.user?.id ?? null,
        });
        return reply.code(201).send({ reference: referenceView(row) });
      } catch (err) {
        if (err instanceof ReferenceTextError) {
          return reply
            .code(err.code === "too_many" ? 409 : 400)
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
    });

    app.patch(
      "/api/voice/references/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const body = patchReferenceTextBodySchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send(invalidRequest(body));
        const siteId = await ctx.getSiteId();
        const row = await updateReferenceText(db, siteId, params.data.id, body.data);
        if (!row) return reply.code(404).send({ error: "not_found" });
        return { reference: referenceView(row) };
      },
    );

    app.delete(
      "/api/voice/references/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const siteId = await ctx.getSiteId();
        if (!(await deleteReferenceText(db, siteId, params.data.id))) {
          return reply.code(404).send({ error: "not_found" });
        }
        return reply.code(204).send();
      },
    );

    app.get(
      "/api/style-guide/proposals",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const query = styleProposalsQuerySchema.safeParse(req.query);
        if (!query.success) return reply.code(400).send(invalidRequest(query));
        const siteId = await ctx.getSiteId();
        return { proposals: await listStyleProposals(db, siteId, query.data.status) };
      },
    );

    app.post(
      "/api/style-guide/proposals/:id/decide",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const body = decideStyleProposalBodySchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send(invalidRequest(body));
        const siteId = await ctx.getSiteId();
        try {
          const proposal = await decideStyleProposal(db, siteId, params.data.id, {
            approve: body.data.approve,
            ...(body.data.text !== undefined ? { text: body.data.text } : {}),
            ...(body.data.reason !== undefined ? { reason: body.data.reason } : {}),
            userId: req.user?.id ?? null,
          });
          return { proposal };
        } catch (err) {
          if (err instanceof StyleDecisionError) {
            return reply
              .code(err.code === "not_found" ? 404 : 409)
              .send({ error: err.code, message: err.message });
          }
          throw err;
        }
      },
    );

    app.post("/api/voice/distill", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const siteId = await ctx.getSiteId();
      const missing = await distillNotConfigured(ctx, siteId);
      if (missing) return reply.code(409).send(missing);
      const job = await ctx.enqueue({
        siteId,
        type: DISTILL_JOB,
        payload: {},
        subjectType: "site",
        subjectId: siteId,
        dedupe: true,
        ...(req.user ? { createdBy: req.user.id } : {}),
      });
      return reply.code(202).send({ job_id: job.id, status: job.status });
    });
  },

  registerJobs(ctx) {
    registerHandler(DISTILL_JOB, {
      payloadSchema: distillPayloadSchema,
      handler: (job) =>
        runDistill(ctx, { siteId: job.siteId, jobId: job.job.id, signal: job.signal }),
    });
  },
};

export default mod;
