import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db } from "../db/client.js";
import { reachedLimit } from "./usage-limit.js";

/**
 * Routes that start paid model jobs. When a monthly limit is already reached they answer 409
 * `usage_limit` at once, instead of returning 202 and failing later inside the job. Patterns
 * are Fastify route paths, so a new route is added here and no route file changes.
 */
export const PAID_JOB_ROUTES: readonly { method: string; url: string }[] = [
  { method: "POST", url: "/api/ideas/generate" },
  { method: "POST", url: "/api/ideas/:id/accept" },
  { method: "POST", url: "/api/articles" },
  { method: "POST", url: "/api/posts/:wpPostId/refresh" },
  { method: "POST", url: "/api/articles/:id/rewrite" },
  { method: "POST", url: "/api/articles/:id/retry" },
  { method: "POST", url: "/api/articles/:id/refresh" },
  { method: "POST", url: "/api/articles/:id/approve-outline" },
  { method: "POST", url: "/api/playbook/research" },
  { method: "POST", url: "/api/playbook/sources" },
  { method: "POST", url: "/api/voice/distill" },
  { method: "POST", url: "/api/images/generate" },
  { method: "POST", url: "/api/images/:id/recatalogue" },
  { method: "POST", url: "/api/learning/run" },
  { method: "POST", url: "/api/signals/rebuild" },
];

/**
 * Jobs that cannot do their work without a model. Retrying a job and running a schedule serve
 * every type, so those routes check the type first: a WordPress sync or push must still start.
 */
export const PAID_JOB_TYPES: readonly string[] = [
  "article.write",
  "article.rewrite",
  "ideas.generate",
  "images.generate",
  "images.catalogue",
  "learning.observe",
  "learning.propose",
  "playbook.research",
  "playbook.sources",
  "signals.rebuild",
  "voice.distill",
];

/**
 * Sends the 409 and returns true when a monthly limit is reached. The one shared check: routes
 * call it directly, and `registerUsageLimitGuard` applies it by route path.
 */
export async function replyIfUsageLimitReached(
  db: Db,
  siteId: string,
  reply: FastifyReply,
): Promise<boolean> {
  const err = await reachedLimit(db, siteId);
  if (!err) return false;
  await reply.code(409).send({ error: "usage_limit", message: err.message, limit_kind: err.kind });
  return true;
}

/**
 * Adds the check as the LAST preHandler of every route in `PAID_JOB_ROUTES`, so sign-in and
 * role checks answer first. Call it before any route is registered.
 */
export function registerUsageLimitGuard(
  app: FastifyInstance,
  deps: { db: Db; getSiteId: (db: Db) => Promise<string> },
): void {
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const paid = PAID_JOB_ROUTES.some(
      (p) => p.url === route.url && methods.includes(p.method as never),
    );
    if (!paid) return;
    const existing = route.preHandler
      ? Array.isArray(route.preHandler)
        ? route.preHandler
        : [route.preHandler]
      : [];
    route.preHandler = [
      ...existing,
      async (_req, reply) => {
        if (await replyIfUsageLimitReached(deps.db, await deps.getSiteId(deps.db), reply)) {
          return reply;
        }
      },
    ];
  });
}
