import { JOB_STATUSES } from "@scp/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { getJob, type JobRow, listJobs, requestCancel, retry } from "../../jobs/queue.js";
import { invalidRequest } from "../../lib/validation.js";
import { getArticle, hasPersonEdits, WRITE_JOB } from "../../modules/articles/service.js";

/** Structural type of a Fastify preHandler that sends a reply (401, 403) to reject. */
// biome-ignore lint/suspicious/noConfusingVoidType: matches the Fastify hook return type
type Guard = (req: FastifyRequest, reply: FastifyReply) => void | Promise<unknown>;

export type JobRouteDeps = {
  db: Db;
  config: Config;
  guards: { requireUser: Guard; requireAdmin: Guard };
  getSiteId: (db: Db) => Promise<string>;
};

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({
  subject_type: z.string().min(1).optional(),
  subject_id: z.uuid().optional(),
  status: z.enum(JOB_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Public shape of a job. Never includes the payload, the result or step details. */
export function toJobView(job: JobRow) {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    steps: job.steps.map((s) => ({
      name: s.name,
      status: s.status,
      started_at: s.started_at,
      finished_at: s.finished_at,
    })),
    current_step: job.currentStep,
    attempts: job.attempts,
    max_attempts: job.maxAttempts,
    error: job.error ?? null,
    cancel_requested: job.cancelRequested,
    subject_type: job.subjectType,
    subject_id: job.subjectId,
    created_at: job.createdAt.toISOString(),
    started_at: job.startedAt?.toISOString() ?? null,
    finished_at: job.finishedAt?.toISOString() ?? null,
    run_after: job.runAfter.toISOString(),
  };
}

export function registerJobRoutes(app: FastifyInstance, deps: JobRouteDeps): void {
  const { db, getSiteId } = deps;
  const preHandler = deps.guards.requireUser;

  app.get("/api/jobs", { preHandler }, async (req, reply) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send(invalidRequest(q));
    const siteId = await getSiteId(db);
    const rows = await listJobs(db, {
      siteId,
      subjectType: q.data.subject_type,
      subjectId: q.data.subject_id,
      status: q.data.status,
      limit: q.data.limit,
    });
    return { jobs: rows.map(toJobView) };
  });

  const findOwned = async (id: string) => {
    const job = await getJob(db, id);
    const siteId = await getSiteId(db);
    return job && job.siteId === siteId ? job : null;
  };

  app.get("/api/jobs/:id", { preHandler }, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send(invalidRequest(p));
    const job = await findOwned(p.data.id);
    if (!job) return reply.code(404).send({ error: "not_found" });
    return toJobView(job);
  });

  app.post("/api/jobs/:id/cancel", { preHandler }, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send(invalidRequest(p));
    if (!(await findOwned(p.data.id))) return reply.code(404).send({ error: "not_found" });
    const updated = await requestCancel(db, p.data.id);
    if (!updated) return reply.code(409).send({ error: "not_cancellable" });
    return toJobView(updated);
  });

  app.post("/api/jobs/:id/retry", { preHandler }, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send(invalidRequest(p));
    const job = await findOwned(p.data.id);
    if (!job) return reply.code(404).send({ error: "not_found" });
    // Writing again replaces what a person changed. Only POST /api/articles/:id/retry can
    // confirm that, and it keeps the old fields.
    if (job.type === WRITE_JOB && job.subjectId) {
      const article = await getArticle(db, job.siteId, job.subjectId);
      if (article?.status === "failed" && (await hasPersonEdits(db, article))) {
        return reply.code(409).send({ error: "has_edits" });
      }
    }
    const updated = await retry(db, p.data.id);
    if (!updated) return reply.code(409).send({ error: "not_retryable" });
    return toJobView(updated);
  });
}
