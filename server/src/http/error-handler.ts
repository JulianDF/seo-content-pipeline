import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { HashQueueFullError } from "../auth/hash-queue.js";
import { invalidRequest } from "../lib/validation.js";
import { describeUnknownError } from "../log-safe.js";

const CLIENT_ERROR_NAMES: Record<number, string> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  408: "request_timeout",
  413: "payload_too_large",
  415: "unsupported_media_type",
  429: "too_many_requests",
};

/** Validation and 4xx errors keep their status with a fixed body. Everything else is a 500. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, req, reply) => {
    // A zod error thrown by a route (for example from `schema.parse`): name the bad fields.
    if ((err as unknown) instanceof ZodError) {
      return reply
        .code(400)
        .send(invalidRequest({ success: false, error: err as unknown as ZodError }));
    }
    if ((err as unknown) instanceof HashQueueFullError) {
      return reply.code(503).header("Retry-After", "5").send({ error: "busy" });
    }
    const status = err.statusCode;
    if (Array.isArray(err.validation)) {
      // Fastify's own schema validation: field paths and its fixed messages only.
      const issues = err.validation.slice(0, 20).map((v) => ({
        path: String(v.instancePath ?? "")
          .split("/")
          .filter(Boolean)
          .join("."),
        message: String(v.message ?? "Invalid value.").slice(0, 200),
      }));
      return reply.code(400).send({ error: "invalid_request", issues });
    }
    if (err.validation || (status !== undefined && status >= 400 && status < 500)) {
      const code = err.validation ? 400 : (status ?? 400);
      return reply.code(code).send({ error: CLIENT_ERROR_NAMES[code] ?? "bad_request" });
    }
    req.log.error({ err: describeUnknownError(err) }, "unhandled error");
    return reply.code(500).send({ error: "internal" });
  });
}
