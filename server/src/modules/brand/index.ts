import { readFile } from "node:fs/promises";
import { BRAND_UPLOAD_MAX_BYTES, brandInputSchema, brandSlotQuerySchema } from "@scp/shared/brand";
import type { FastifyReply } from "fastify";
import { recordEvent } from "../../lib/events.js";
import { resolveMediaPath } from "../../lib/media.js";
import { readUpload, UploadError } from "../../lib/upload.js";
import type { AppModule } from "../types.js";
import { BrandImageError, processBrandImage } from "./images.js";
import {
  BRAND_FILE_NAME,
  brandDir,
  clearSlot,
  getBrand,
  resetBrand,
  saveTextFields,
  setSlotFile,
  toDto,
} from "./service.js";

function badRequest(reply: FastifyReply, error: string, message: string) {
  return reply.code(400).send({ error, message });
}

/**
 * White-label brand kit. GET /api/brand and the brand files are public (the login page needs
 * them); every write is admin-only. The brand is the `brand` setting; files are PNGs in
 * MEDIA_DIR/brand, content-addressed.
 */
const mod: AppModule = {
  name: "brand",
  registerRoutes(app, ctx) {
    const { db, guards, config } = ctx;

    app.get("/api/brand", async (_req, reply) => {
      const brand = await getBrand(db, await ctx.getSiteId());
      return reply.header("Cache-Control", "public, max-age=10").send(toDto(brand));
    });

    app.put("/api/brand", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = brandInputSchema.strict().safeParse(req.body);
      if (!body.success) {
        const issue = body.error.issues[0];
        const field = issue?.path[0];
        const code =
          field === "name"
            ? "invalid_name"
            : issue?.code === "custom"
              ? "accent_contrast"
              : "invalid_accent";
        return badRequest(reply, code, issue?.message ?? "Invalid brand.");
      }
      const siteId = await ctx.getSiteId();
      const before = await getBrand(db, siteId);
      const next = await saveTextFields(db, siteId, body.data);
      await recordEvent(db, {
        siteId,
        type: "brand.updated",
        actorUserId: req.user?.id ?? null,
        data: {
          name_changed: before.name !== next.name,
          accent_changed: before.accent !== next.accent,
        },
      });
      return toDto(next);
    });

    app.delete("/api/brand", { preHandler: guards.requireAdmin }, async (req) => {
      const siteId = await ctx.getSiteId();
      const next = await resetBrand(db, siteId, config.mediaDir);
      await recordEvent(db, {
        siteId,
        type: "brand.reset",
        actorUserId: req.user?.id ?? null,
      });
      return toDto(next);
    });

    app.post("/api/brand/logo", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const query = brandSlotQuerySchema.safeParse(req.query);
      if (!query.success)
        return badRequest(reply, "invalid_slot", "Slot must be light, dark or favicon.");
      const { slot } = query.data;
      let png: Buffer;
      try {
        const upload = await readUpload(req, { maxBytes: BRAND_UPLOAD_MAX_BYTES });
        png = await processBrandImage(upload.buffer, slot);
      } catch (err) {
        if (err instanceof UploadError) {
          return reply.code(err.statusCode).send({
            error: err.statusCode === 413 ? "file_too_large" : "invalid_request",
            message:
              err.statusCode === 413
                ? `The file is over ${BRAND_UPLOAD_MAX_BYTES / 1024} KB.`
                : err.message,
          });
        }
        if (err instanceof BrandImageError) {
          return reply
            .code(err.code === "unsupported_type" ? 415 : 400)
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
      const siteId = await ctx.getSiteId();
      const { brand, bytes } = await setSlotFile(db, siteId, config.mediaDir, slot, png);
      await recordEvent(db, {
        siteId,
        type: "brand.logo_set",
        actorUserId: req.user?.id ?? null,
        data: { slot, bytes },
      });
      return toDto(brand);
    });

    app.delete("/api/brand/logo", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const query = brandSlotQuerySchema.safeParse(req.query);
      if (!query.success)
        return badRequest(reply, "invalid_slot", "Slot must be light, dark or favicon.");
      const siteId = await ctx.getSiteId();
      const next = await clearSlot(db, siteId, config.mediaDir, query.data.slot);
      await recordEvent(db, {
        siteId,
        type: "brand.logo_removed",
        actorUserId: req.user?.id ?? null,
        data: { slot: query.data.slot },
      });
      return toDto(next);
    });

    // Public: the login page shows the logo. Only files in the brand folder, only PNG names.
    app.get("/api/brand/files/:file", async (req, reply) => {
      const file = (req.params as { file?: unknown }).file;
      if (typeof file !== "string" || !BRAND_FILE_NAME.test(file)) {
        return reply.code(404).send({ error: "not_found" });
      }
      let data: Buffer;
      try {
        data = await readFile(resolveMediaPath(brandDir(config.mediaDir), file));
      } catch {
        return reply.code(404).send({ error: "not_found" });
      }
      return reply
        .header("Content-Type", "image/png")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'")
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .send(data);
    });
  },
};

export default mod;
