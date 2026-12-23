import { documentInputSchema, siteProfileSchema } from "@scp/shared/site-profile";
import { and, count, desc, eq } from "drizzle-orm";
import mammoth from "mammoth";
import { z } from "zod";
import { documents, signalSources, wpPosts } from "../../db/schema.js";
import { describeConnection } from "../../lib/connections.js";
import { embeddingsAvailable } from "../../lib/embeddings.js";
import { recordEvent } from "../../lib/events.js";
import { roleUsable } from "../../lib/roles.js";
import { readUpload, UploadError } from "../../lib/upload.js";
import { invalidRequest } from "../../lib/validation.js";
import { checkZipSize, ZipLimitError } from "../../lib/zip.js";
import { usageLimitStatus } from "../../llm/usage-limit.js";
import { getSetting } from "../../settings/store.js";
import { countPendingProposals } from "../playbook/store.js";
import type { AppModule } from "../types.js";
import { getSiteProfile, saveSiteProfile, textDirection } from "./profile.js";

const MAX_TEXT_BYTES = 500 * 1024;
const idParams = z.object({ id: z.uuid() });
const updateBody = z
  .object({
    kind: documentInputSchema.shape.kind.optional(),
    title: documentInputSchema.shape.title.optional(),
    content: documentInputSchema.shape.content.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: "nothing to change" });
const uploadFields = z.object({
  kind: documentInputSchema.shape.kind,
  title: z.string().trim().min(1).max(200).optional(),
});

class DocumentTextError extends Error {
  constructor(
    readonly statusCode: 400 | 413,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(code);
  }
}

function checkSize(text: string): string {
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
    throw new DocumentTextError(413, "document_too_large");
  }
  return text;
}

async function fileToText(filename: string, buffer: Buffer): Promise<string> {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "txt" || ext === "md") {
    return checkSize(buffer.toString("utf8").replace(/^\uFEFF/, ""));
  }
  if (ext === "docx") {
    try {
      checkZipSize(buffer);
    } catch (err) {
      if (err instanceof ZipLimitError) {
        throw new DocumentTextError(400, "unreadable_document", err.message);
      }
      throw err;
    }
    const res = await mammoth.extractRawText({ buffer }).catch(() => {
      throw new DocumentTextError(400, "unreadable_document");
    });
    return checkSize(res.value);
  }
  throw new DocumentTextError(400, "unsupported_file_type");
}

function meta(r: typeof documents.$inferSelect) {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    source: r.source,
    filename: r.filename,
    length: r.content.length,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

const mod: AppModule = {
  name: "site",
  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    app.get("/api/site/profile", { preHandler: guards.requireUser }, async () => {
      const profile = await getSiteProfile(db, await ctx.getSiteId());
      return { profile, direction: textDirection(profile.language) };
    });

    app.put("/api/site/profile", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = siteProfileSchema.safeParse(req.body);
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const siteId = await ctx.getSiteId();
      const profile = await saveSiteProfile(db, siteId, body.data);
      await recordEvent(db, {
        siteId,
        type: "site.profile_updated",
        actorUserId: req.user?.id ?? null,
      });
      return { profile, direction: textDirection(profile.language) };
    });

    app.get("/api/site/documents", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const rows = await db
        .select()
        .from(documents)
        .where(eq(documents.siteId, siteId))
        .orderBy(desc(documents.updatedAt));
      return { documents: rows.map(meta) };
    });

    app.get("/api/site/documents/:id", { preHandler: guards.requireUser }, async (req, reply) => {
      const params = idParams.safeParse(req.params);
      if (!params.success) return reply.code(400).send(invalidRequest(params));
      const [row] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.siteId, await ctx.getSiteId()), eq(documents.id, params.data.id)))
        .limit(1);
      if (!row) return reply.code(404).send({ error: "not_found" });
      return { document: { ...meta(row), content: row.content } };
    });

    app.post("/api/site/documents", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const siteId = await ctx.getSiteId();
      let values: typeof documents.$inferInsert;
      try {
        if (req.isMultipart()) {
          const file = await readUpload(req);
          const fields = uploadFields.safeParse(file.fields);
          if (!fields.success) return reply.code(400).send(invalidRequest(fields));
          const content = await fileToText(file.filename, file.buffer);
          values = {
            siteId,
            kind: fields.data.kind,
            title: fields.data.title ?? file.filename.slice(0, 200),
            content,
            source: "upload",
            filename: file.filename.slice(0, 255),
          };
        } else {
          const body = documentInputSchema.safeParse(req.body);
          if (!body.success) return reply.code(400).send(invalidRequest(body));
          values = {
            siteId,
            ...body.data,
            content: checkSize(body.data.content),
            source: "manual",
          };
        }
      } catch (err) {
        if (err instanceof DocumentTextError) {
          return reply
            .code(err.statusCode)
            .send({ error: err.code, ...(err.detail ? { message: err.detail } : {}) });
        }
        if (err instanceof UploadError) {
          return reply.code(err.statusCode).send({
            error: err.statusCode === 413 ? "document_too_large" : "invalid_request",
          });
        }
        throw err;
      }
      const [row] = await db.insert(documents).values(values).returning();
      if (!row) throw new Error("document insert failed");
      await recordEvent(db, {
        siteId,
        type: "document.created",
        subjectType: "document",
        subjectId: row.id,
        actorUserId: req.user?.id ?? null,
        data: { kind: row.kind, source: row.source },
      });
      return reply.code(201).send({ document: { ...meta(row), content: row.content } });
    });

    app.put("/api/site/documents/:id", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const params = idParams.safeParse(req.params);
      const body = updateBody.safeParse(req.body);
      if (!params.success || !body.success)
        return reply.code(400).send(invalidRequest(params, body));
      if (
        body.data.content !== undefined &&
        Buffer.byteLength(body.data.content) > MAX_TEXT_BYTES
      ) {
        return reply.code(413).send({ error: "document_too_large" });
      }
      const siteId = await ctx.getSiteId();
      // Any edit by a person makes the document theirs, so a later distill does not overwrite it.
      const set: Partial<typeof documents.$inferInsert> = {
        updatedAt: new Date(),
        source: "manual",
      };
      if (body.data.kind !== undefined) set.kind = body.data.kind;
      if (body.data.title !== undefined) set.title = body.data.title;
      if (body.data.content !== undefined) set.content = body.data.content;
      const [row] = await db
        .update(documents)
        .set(set)
        .where(and(eq(documents.siteId, siteId), eq(documents.id, params.data.id)))
        .returning();
      if (!row) return reply.code(404).send({ error: "not_found" });
      await recordEvent(db, {
        siteId,
        type: "document.updated",
        subjectType: "document",
        subjectId: row.id,
        actorUserId: req.user?.id ?? null,
      });
      return { document: { ...meta(row), content: row.content } };
    });

    app.delete(
      "/api/site/documents/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const siteId = await ctx.getSiteId();
        const rows = await db
          .delete(documents)
          .where(and(eq(documents.siteId, siteId), eq(documents.id, params.data.id)))
          .returning({ id: documents.id });
        if (rows.length === 0) return reply.code(404).send({ error: "not_found" });
        await recordEvent(db, {
          siteId,
          type: "document.deleted",
          subjectType: "document",
          subjectId: params.data.id,
          actorUserId: req.user?.id ?? null,
        });
        return reply.code(204).send();
      },
    );

    app.get("/api/site/setup-status", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      // A step that cannot be checked reads as "not ready" and is logged; the page still loads.
      const safe = async <T>(name: string, fallback: T, fn: () => Promise<T>): Promise<T> => {
        try {
          return await fn();
        } catch (err) {
          ctx.log.warn(
            { err: err instanceof Error ? err.name : "error", step: name },
            "setup check failed",
          );
          return fallback;
        }
      };
      const profile = await getSiteProfile(db, siteId);
      const briefs = await safe("brief", 0, async () => {
        const [row] = await db
          .select({ n: count() })
          .from(documents)
          .where(and(eq(documents.siteId, siteId), eq(documents.kind, "brand_brief")));
        return row?.n ?? 0;
      });
      const sources = await safe("sources", 0, async () => {
        const [row] = await db
          .select({ n: count() })
          .from(signalSources)
          .where(eq(signalSources.siteId, siteId));
        return row?.n ?? 0;
      });
      const wp = await safe("wordpress", null, () => describeConnection(ctx, siteId, "wordpress"));
      const search = await safe("search", null, () =>
        describeConnection(ctx, siteId, "search_console"),
      );
      const syncedPosts = await safe("posts", 0, async () => {
        const [row] = await db
          .select({ n: count() })
          .from(wpPosts)
          .where(eq(wpPosts.siteId, siteId));
        return row?.n ?? 0;
      });
      const limit = await safe("limit", null, () => getSetting(db, siteId, "usage_limit"));
      const textModel = await safe("text model", false, () => roleUsable(ctx, siteId, "writing"));
      const embeddingsUsable = await safe("embeddings", false, () =>
        embeddingsAvailable(ctx, siteId),
      );
      const imageUsable = await safe("image", false, () => roleUsable(ctx, siteId, "image"));
      const profileFilled = profile.site_name !== "" && profile.audience !== "";
      const audienceData = sources > 0 || profile.seed_topics.length > 0;
      const wordpressConnected = wp?.status === "ok";
      const limitSet =
        limit !== null && (limit.monthly_usd !== null || (limit.monthly_tokens ?? null) !== null);

      const missingProfile = [
        ...(profile.site_name === "" ? ["site name"] : []),
        ...(profile.audience === "" ? ["audience"] : []),
      ];
      const steps = [
        {
          key: "profile",
          required: true,
          done: profileFilled,
          hint: profileFilled
            ? null
            : `The site profile has no ${missingProfile.join(" and ")} yet.`,
        },
        {
          key: "model",
          required: true,
          done: textModel,
          hint: textModel
            ? null
            : "No model is ready for writing. Add a provider API key in Settings > Models and keys.",
        },
        {
          key: "audience",
          required: true,
          done: audienceData,
          // Says which source counts: imported files first, otherwise seed topics.
          hint:
            sources > 0
              ? `Using ${sources} imported audience ${sources === 1 ? "file" : "files"}.`
              : profile.seed_topics.length > 0
                ? `Using ${profile.seed_topics.length} seed ${profile.seed_topics.length === 1 ? "topic" : "topics"} from the site profile. No audience file is imported.`
                : "No audience file is imported and no seed topics are set.",
        },
        {
          key: "wordpress",
          required: true,
          done: wordpressConnected,
          hint: wordpressConnected
            ? syncedPosts === 0
              ? "No posts synced yet."
              : null
            : wp
              ? `The last connection test failed${wp.lastError ? `: ${wp.lastError}` : "."}`
              : "WordPress is not connected.",
        },
        {
          key: "brief",
          required: false,
          done: briefs > 0,
          hint: briefs > 0 ? null : "No brand brief is uploaded.",
        },
        {
          key: "embeddings",
          required: false,
          done: embeddingsUsable,
          hint: embeddingsUsable
            ? null
            : "No embeddings model is available. Topics are grouped by the text model instead.",
        },
        {
          key: "images",
          required: false,
          done: imageUsable,
          hint: imageUsable ? null : "No image model is available.",
        },
        {
          key: "performance",
          required: false,
          done: search !== null,
          hint: search !== null ? null : "Search Console is not connected.",
        },
        {
          key: "limit",
          required: false,
          done: limitSet,
          hint: limitSet ? null : "No monthly spending or token limit is set.",
        },
      ];
      return {
        profile_filled: profileFilled,
        brief_present: briefs > 0,
        audience_data_present: audienceData,
        wordpress_connected: wordpressConnected,
        text_model_usable: textModel,
        embeddings_usable: embeddingsUsable,
        image_generation_usable: imageUsable,
        pending_playbook_proposals: await safe("proposals", 0, () =>
          countPendingProposals(db, siteId),
        ),
        steps,
      };
    });

    app.get("/api/usage/limit-status", { preHandler: guards.requireUser }, async () => {
      return usageLimitStatus(db, await ctx.getSiteId());
    });
  },
};

export default mod;
