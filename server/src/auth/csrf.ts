import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Global CSRF defence for state-changing API calls: JSON (or multipart) content type only,
 * Origin must match the configured base URL when present, and Sec-Fetch-Site must be
 * same-origin or none when present. Combined with SameSite=Lax cookies.
 */
export function registerCsrfHook(app: FastifyInstance, config: Pick<Config, "baseUrl">): void {
  const allowedOrigin = new URL(config.baseUrl).origin;

  app.addHook("onRequest", async (req, reply) => {
    if (SAFE_METHODS.has(req.method)) return;
    if (!req.url.startsWith("/api/")) return;

    const type = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const typeOk = type === "application/json" || type === "multipart/form-data";
    const origin = req.headers.origin;
    const originOk = origin === undefined || origin === allowedOrigin;
    const site = req.headers["sec-fetch-site"];
    const siteOk = site === undefined || site === "same-origin" || site === "none";

    if (!typeOk || !originOk || !siteOk) {
      return reply.code(403).send({ error: "bad_origin" });
    }
  });
}
