import {
  articleImagesPutSchema,
  generateTargetOf,
  IMAGE_PAGE_SIZE,
  type ImageCapabilities,
  imageGenerateBodySchema,
  imageListQuerySchema,
  imagePatchSchema,
  imageSuggestQuerySchema,
} from "@scp/shared/images";
import { and, count, desc, eq, ilike, inArray, ne, or, type SQL, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { articles, images, jobs } from "../../db/schema.js";
import { toJobView } from "../../http/routes/jobs.js";
import { PermanentJobError, registerHandler } from "../../jobs/runner.js";
import { embeddingsAvailable } from "../../lib/embeddings.js";
import { recordEvent } from "../../lib/events.js";
import { roleUsable } from "../../lib/roles.js";
import { invalidRequest } from "../../lib/validation.js";
import { InvalidOutputError, LlmError, ModelRefusalError } from "../../llm/errors.js";
import { PUSH_RUNNING } from "../articles/edit-lock.js";
import type { AppContext, AppModule, RouteContext } from "../types.js";
import {
  acceptProposal,
  applyCatalogue,
  articlesReferencing,
  assertNotInPush,
  deleteImage,
  describeWithVision,
  embedImage,
  enqueueCatalogue,
  generateProposal,
  getArticleImages,
  getImage,
  ImageError,
  ImageGenerationUnavailableError,
  ImageInUseError,
  imageRoleStatus,
  imageUnavailableMessage,
  ingestImageDetailed,
  PushRunningError,
  rejectProposal,
  SlotError,
  setArticleImages,
  suggestImages,
  toImageView,
  updateImageText,
} from "./service.js";

const idParams = z.object({ id: z.uuid() });
/** `requireVision` is set by the explicit recatalogue request: without a vision model it fails. */
const catalogueSchema = z.object({ imageId: z.uuid(), requireVision: z.boolean().optional() });
const generateSchema = z.object({
  prompt: z.string().min(1),
  articleId: z.uuid().optional(),
  slot: z.enum(["featured", "inline"]).optional(),
  sectionKey: z.string().min(1).optional(),
  size: z.string().min(1).optional(),
});

/** The slot a queued or finished generation job targets, from its payload. */
function jobTarget(payload: unknown) {
  const p = generateSchema.safeParse(payload);
  if (!p.success) return null;
  return generateTargetOf({
    ...(p.data.articleId ? { article_id: p.data.articleId } : {}),
    ...(p.data.slot ? { slot: p.data.slot } : {}),
    ...(p.data.sectionKey ? { section_key: p.data.sectionKey } : {}),
  });
}

/** Most `images.generate` jobs that may be queued or running for the site at once. */
const MAX_ACTIVE_GENERATIONS = 3;

const STATUS: Record<string, number> = {
  empty: 400,
  unsupported_type: 415,
  too_large: 413,
  too_many_pixels: 413,
  corrupt: 400,
  not_found: 404,
  not_proposal: 409,
  not_ready: 409,
};

const VISION_NOT_CONFIGURED_MESSAGE =
  "Describing images needs a model for the vision role. In Settings, choose one and add its API key.";

function permanentIfSetup(err: unknown): never {
  if (
    err instanceof PermanentJobError ||
    err instanceof ImageGenerationUnavailableError ||
    err instanceof ImageError ||
    err instanceof ModelRefusalError ||
    (err instanceof LlmError &&
      [
        "provider_auth",
        "role_disabled",
        "role_not_configured",
        "stored_key_unreadable",
        "capability_missing",
        "invalid_size",
        "not_implemented",
      ].includes(err.code))
  ) {
    throw new PermanentJobError(err instanceof Error ? err.message : "failed");
  }
  throw err;
}

function registerJobs(ctx: AppContext): void {
  registerHandler("images.catalogue", {
    payloadSchema: catalogueSchema,
    async handler(job) {
      const { imageId } = job.payload;
      if (job.payload.requireVision && !(await roleUsable(ctx, job.siteId, "vision"))) {
        throw new PermanentJobError(VISION_NOT_CONFIGURED_MESSAGE, "vision_not_configured");
      }
      const row = await getImage(ctx, job.siteId, imageId);
      if (!row) return { skipped: "missing" };
      if (row.status === "proposal") return { skipped: "proposal" };
      const described = await job.step("describe", async () => {
        try {
          return await describeWithVision(ctx, job.siteId, row, job.job.id, job.signal);
        } catch (err) {
          // A refusal or unusable reply leaves the image for the person to describe.
          if (err instanceof ModelRefusalError || err instanceof InvalidOutputError) return null;
          return permanentIfSetup(err);
        }
      });
      await job.step("store", async () => {
        const updated = await applyCatalogue(ctx, job.siteId, imageId, described);
        return { status: updated.status, described: described !== null };
      });
      const embedded = await job.step("embed", () => embedImage(ctx, job.siteId, imageId));
      return { imageId, described: described !== null, embedded };
    },
  });

  registerHandler("images.generate", {
    payloadSchema: generateSchema,
    async handler(job) {
      const p = job.payload;
      return job.step("generate", async () => {
        try {
          const row = await generateProposal(ctx, job.siteId, {
            prompt: p.prompt,
            jobId: job.job.id,
            signal: job.signal,
            ...(p.articleId ? { articleId: p.articleId } : {}),
            ...(p.sectionKey ? { sectionKey: p.sectionKey } : {}),
            ...(p.size ? { size: p.size } : {}),
          });
          return {
            image_id: row.id,
            proposal_id: row.status === "proposal" ? row.id : null,
            imageId: row.id,
            articleId: p.articleId ?? null,
            sectionKey: p.sectionKey ?? null,
          };
        } catch (err) {
          return permanentIfSetup(err);
        }
      });
    },
  });
}

function sendImageError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof ImageError) {
    return reply.code(STATUS[err.code] ?? 400).send({ error: err.code, message: err.message });
  }
  if (err instanceof ImageInUseError) {
    return reply.code(409).send({ error: "image_in_use", articles: err.articles });
  }
  if (err instanceof PushRunningError) return reply.code(409).send(PUSH_RUNNING);
  throw err;
}

function likeEscape(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function registerRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const pre = { preHandler: ctx.guards.requireUser };

  app.get("/api/images/capabilities", pre, async () => {
    const siteId = await ctx.getSiteId();
    const body: ImageCapabilities = {
      vision: await roleUsable(ctx, siteId, "vision"),
      embeddings: await embeddingsAvailable(ctx, siteId),
      generation: await imageRoleStatus(ctx, siteId),
    };
    return body;
  });

  app.get("/api/images/suggest", pre, async (req, reply) => {
    const q = imageSuggestQuerySchema.safeParse(req.query);
    if (!q.success) return reply.code(400).send(invalidRequest(q));
    const siteId = await ctx.getSiteId();
    const found = await suggestImages(ctx, siteId, {
      text: q.data.text,
      k: q.data.k,
      excludeIds: q.data.exclude,
      ...(q.data.min_width !== undefined ? { minWidth: q.data.min_width } : {}),
    });
    return {
      items: found.map((f) => ({ image: toImageView(f.image), score: f.score, reason: f.reason })),
    };
  });

  app.get("/api/images", pre, async (req, reply) => {
    const q = imageListQuerySchema.safeParse(req.query);
    if (!q.success) return reply.code(400).send(invalidRequest(q));
    const siteId = await ctx.getSiteId();
    const where: (SQL | undefined)[] = [eq(images.siteId, siteId)];
    if (q.data.origin) where.push(eq(images.origin, q.data.origin));
    // Proposals have their own view; they show only when asked for.
    where.push(q.data.status ? eq(images.status, q.data.status) : ne(images.status, "proposal"));
    if (q.data.tag)
      where.push(sql`${images.tags} @> ${JSON.stringify([q.data.tag.toLowerCase()])}::jsonb`);
    if (q.data.q) {
      const pat = `%${likeEscape(q.data.q)}%`;
      where.push(
        or(
          ilike(images.description, pat),
          ilike(images.altText, pat),
          sql`${images.tags}::text ilike ${pat}`,
        ),
      );
    }
    // Articles using the image, featured or inline, counted once per article.
    const usedIn = sql<number>`(select count(distinct ai.article_id) from article_images ai where ai.image_id = "images"."id" and ai.site_id = ${siteId})`;
    if (q.data.unused) where.push(sql`${usedIn} = 0`);
    const cond = and(...where);
    const [total] = await ctx.db.select({ n: count() }).from(images).where(cond);
    const rows = await ctx.db
      .select({ image: images, usedInCount: usedIn.mapWith(Number) })
      .from(images)
      .where(cond)
      .orderBy(desc(images.createdAt), desc(images.id))
      .limit(IMAGE_PAGE_SIZE)
      .offset((q.data.page - 1) * IMAGE_PAGE_SIZE);
    return {
      items: rows.map((r) => ({ ...toImageView(r.image), used_in_count: r.usedInCount })),
      total: total?.n ?? 0,
      page: q.data.page,
      page_size: IMAGE_PAGE_SIZE,
    };
  });

  app.get("/api/images/:id", pre, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: "not_found" });
    const siteId = await ctx.getSiteId();
    const row = await getImage(ctx, siteId, p.data.id);
    if (!row) return reply.code(404).send({ error: "not_found" });
    return { image: toImageView(row), used_in: await articlesReferencing(ctx, siteId, row) };
  });

  app.post("/api/images", pre, async (req, reply) => {
    if (!req.isMultipart()) return reply.code(400).send({ error: "invalid_request" });
    const siteId = await ctx.getSiteId();
    const results: unknown[] = [];
    for await (const part of req.parts()) {
      if (part.type !== "file") continue;
      const name = (part.filename ?? "").slice(0, 200);
      let buffer: Buffer;
      try {
        buffer = await part.toBuffer();
      } catch {
        results.push({
          filename: name,
          ok: false,
          error: { code: "too_large", message: "The file is too large." },
        });
        continue;
      }
      if (part.file.truncated) {
        results.push({
          filename: name,
          ok: false,
          error: { code: "too_large", message: "The file is too large." },
        });
        continue;
      }
      try {
        const { image, created } = await ingestImageDetailed(ctx, siteId, {
          bytes: buffer,
          origin: "upload",
          filename: name,
        });
        if (created) {
          await recordEvent(ctx.db, {
            siteId,
            type: "image.uploaded",
            subjectType: "image",
            subjectId: image.id,
            ...(req.user ? { actorUserId: req.user.id } : {}),
          });
        }
        results.push({ filename: name, ok: true, duplicate: !created, image: toImageView(image) });
      } catch (err) {
        if (!(err instanceof ImageError)) throw err;
        results.push({
          filename: name,
          ok: false,
          error: { code: err.code, message: err.message },
        });
      }
    }
    if (results.length === 0) return reply.code(400).send({ error: "no_file" });
    return { results };
  });

  app.patch("/api/images/:id", pre, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    const b = imagePatchSchema.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send(invalidRequest(p, b));
    const siteId = await ctx.getSiteId();
    try {
      const { image, embedded } = await updateImageText(ctx, siteId, p.data.id, b.data);
      return { image: toImageView(image), embedded };
    } catch (err) {
      return sendImageError(reply, err);
    }
  });

  app.delete("/api/images/:id", pre, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: "not_found" });
    const siteId = await ctx.getSiteId();
    try {
      await deleteImage(ctx, siteId, p.data.id);
      await recordEvent(ctx.db, {
        siteId,
        type: "image.deleted",
        subjectType: "image",
        subjectId: p.data.id,
        ...(req.user ? { actorUserId: req.user.id } : {}),
      });
      return { ok: true };
    } catch (err) {
      return sendImageError(reply, err);
    }
  });

  app.post("/api/images/:id/recatalogue", pre, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: "not_found" });
    const siteId = await ctx.getSiteId();
    const row = await getImage(ctx, siteId, p.data.id);
    if (!row) return reply.code(404).send({ error: "not_found" });
    if (row.status === "proposal") return reply.code(409).send({ error: "not_ready" });
    if (!(await roleUsable(ctx, siteId, "vision"))) {
      return reply.code(409).send({
        error: "vision_not_configured",
        role: "vision",
        message: VISION_NOT_CONFIGURED_MESSAGE,
      });
    }
    try {
      await ctx.db.transaction((tx) => assertNotInPush(ctx, tx, siteId, row));
    } catch (err) {
      return sendImageError(reply, err);
    }
    return { job: toJobView(await enqueueCatalogue(ctx, siteId, row.id, { requireVision: true })) };
  });

  app.post("/api/images/generate", pre, async (req, reply) => {
    const b = imageGenerateBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    const siteId = await ctx.getSiteId();
    const status = await imageRoleStatus(ctx, siteId);
    if (!status.usable) {
      return reply.code(409).send({
        error: "generation_unavailable",
        message: imageUnavailableMessage(status.problem),
      });
    }
    // Generation costs money per image, so an editor cannot queue an unlimited number.
    const [active] = await ctx.db
      .select({ n: count() })
      .from(jobs)
      .where(
        and(
          eq(jobs.siteId, siteId),
          eq(jobs.type, "images.generate"),
          inArray(jobs.status, ["queued", "running"]),
        ),
      );
    if ((active?.n ?? 0) >= MAX_ACTIVE_GENERATIONS) {
      return reply.code(429).send({ error: "too_many_generations", limit: MAX_ACTIVE_GENERATIONS });
    }
    const target = generateTargetOf(b.data);
    if (target) {
      const [article] = await ctx.db
        .select({ id: articles.id })
        .from(articles)
        .where(and(eq(articles.siteId, siteId), eq(articles.id, target.article_id)))
        .limit(1);
      if (!article) return reply.code(404).send({ error: "article_not_found" });
    }
    const job = await ctx.enqueue({
      siteId,
      type: "images.generate",
      payload: {
        prompt: b.data.prompt,
        ...(target ? { articleId: target.article_id, slot: target.slot } : {}),
        ...(target?.section_key ? { sectionKey: target.section_key } : {}),
        ...(b.data.size ? { size: b.data.size } : {}),
      },
      maxAttempts: 2,
      ...(req.user ? { createdBy: req.user.id } : {}),
    });
    return reply.code(202).send({ job: toJobView(job), target });
  });

  // The job view never carries the job result, so this is how a client learns which image a
  // finished generation job made.
  app.get("/api/images/generate/:id", pre, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: "not_found" });
    const siteId = await ctx.getSiteId();
    const [job] = await ctx.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.siteId, siteId), eq(jobs.id, p.data.id), eq(jobs.type, "images.generate")))
      .limit(1);
    if (!job) return reply.code(404).send({ error: "not_found" });
    const result = (job.result ?? {}) as { image_id?: string; proposal_id?: string | null };
    const image = result.image_id ? await getImage(ctx, siteId, result.image_id) : undefined;
    return {
      job: toJobView(job),
      image_id: result.image_id ?? null,
      proposal_id: result.proposal_id ?? null,
      image: image ? toImageView(image) : null,
      target: jobTarget(job.payload),
    };
  });

  for (const action of ["accept", "reject"] as const) {
    app.post(`/api/images/:id/${action}`, pre, async (req, reply) => {
      const p = idParams.safeParse(req.params);
      if (!p.success) return reply.code(404).send({ error: "not_found" });
      const siteId = await ctx.getSiteId();
      try {
        if (action === "accept") {
          const row = await acceptProposal(ctx, siteId, p.data.id);
          return { image: toImageView(row) };
        }
        await rejectProposal(ctx, siteId, p.data.id);
        return { ok: true };
      } catch (err) {
        return sendImageError(reply, err);
      }
    });
  }

  app.get("/api/articles/:id/images", pre, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: "not_found" });
    const siteId = await ctx.getSiteId();
    const slots = await getArticleImages(ctx, siteId, p.data.id);
    if (!slots) return reply.code(404).send({ error: "not_found" });
    const featured = slots.find((s) => s.slot === "featured");
    return {
      featured: featured ? toImageView(featured.image) : null,
      inline: slots
        .filter((s) => s.slot === "inline")
        .map((s) => ({
          image: toImageView(s.image),
          section_key: s.sectionKey,
          position: s.position,
        })),
    };
  });

  app.put("/api/articles/:id/images", pre, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    const b = articleImagesPutSchema.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send(invalidRequest(p, b));
    const siteId = await ctx.getSiteId();
    try {
      await setArticleImages(ctx, siteId, p.data.id, b.data);
    } catch (err) {
      if (err instanceof SlotError) {
        const code = err.code === "article_not_found" ? 404 : err.code === "duplicate" ? 400 : 422;
        return reply.code(code).send({ error: err.code, image_ids: err.ids });
      }
      return sendImageError(reply, err);
    }
    return { ok: true };
  });
}

const mod: AppModule = {
  name: "images",
  registerRoutes,
  registerJobs,
};
export default mod;
