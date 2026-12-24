import { canControlJob, JOB_STATUSES } from "@scp/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { getJob, type JobRow, listJobs, requestCancel, retry } from "../../jobs/queue.js";
import { recordEvent } from "../../lib/events.js";
import { invalidRequest } from "../../lib/validation.js";
import { PAID_JOB_TYPES, replyIfUsageLimitReached } from "../../llm/limit-guard.js";
import { lockArticle, PUSH_RUNNING } from "../../modules/articles/edit-lock.js";
import { hasPersonEdits, WRITE_JOB } from "../../modules/articles/service.js";
import {
  assertNotInPush,
  getImage,
  MAX_ACTIVE_GENERATIONS,
  PushRunningError,
} from "../../modules/images/service.js";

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

/** The same body as the admin guard. */
const FORBIDDEN = { error: "forbidden" } as const;

function recordJobEvent(
  db: Pick<Db, "insert">,
  type: "job.cancel_requested" | "job.retried",
  job: JobRow,
  req: FastifyRequest,
): Promise<void> {
  return recordEvent(db, {
    siteId: job.siteId,
    type,
    subjectType: "job",
    subjectId: job.id,
    actorUserId: req.user?.id ?? null,
    data: { job_type: job.type },
  });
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
    const job = await findOwned(p.data.id);
    if (!job) return reply.code(404).send({ error: "not_found" });
    if (!canControlJob(req.user?.role, job.type)) return reply.code(403).send(FORBIDDEN);
    const updated = await db.transaction(async (tx) => {
      const row = await requestCancel(tx as unknown as Db, job.id);
      if (row) await recordJobEvent(tx, "job.cancel_requested", row, req);
      return row;
    });
    if (!updated) return reply.code(409).send({ error: "not_cancellable" });
    return toJobView(updated);
  });

  app.post("/api/jobs/:id/retry", { preHandler }, async (req, reply) => {
    const p = idParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send(invalidRequest(p));
    const job = await findOwned(p.data.id);
    if (!job) return reply.code(404).send({ error: "not_found" });
    if (!canControlJob(req.user?.role, job.type)) return reply.code(403).send(FORBIDDEN);
    if (
      PAID_JOB_TYPES.includes(job.type) &&
      (await replyIfUsageLimitReached(db, job.siteId, reply))
    ) {
      return reply;
    }
    const retried = db.transaction(async (tx) => {
      const { subjectId } = job;
      // Writing again replaces what a person changed. Only POST /api/articles/:id/retry can
      // confirm that, and it keeps the old fields.
      if (job.type === WRITE_JOB && subjectId) {
        const article = await lockArticle(tx, job.siteId, subjectId);
        if (article?.status === "failed" && (await hasPersonEdits(tx, article))) {
          return { ok: false as const, reason: "has_edits" as const };
        }
      }
      // The same rule as POST /api/images/:id/recatalogue: a push sends the texts of its images.
      if (job.type === "images.catalogue" && subjectId) {
        const exec = { db: tx as unknown as Db };
        const image = await getImage(exec, job.siteId, subjectId);
        if (image) await assertNotInPush(exec, tx, job.siteId, image);
      }
      const r = await retry(
        tx as unknown as Db,
        job.id,
        // These jobs have no subject. The limit is the one of POST /api/images/generate.
        job.type === "images.generate" ? { maxActive: MAX_ACTIVE_GENERATIONS } : {},
      );
      if (r.ok) await recordJobEvent(tx, "job.retried", r.job, req);
      return r;
    });
    let result: Awaited<typeof retried>;
    try {
      result = await retried;
    } catch (err) {
      if (err instanceof PushRunningError) return reply.code(409).send(PUSH_RUNNING);
      throw err;
    }
    if (result.ok) return toJobView(result.job);
    if (result.reason === "has_edits") return reply.code(409).send({ error: "has_edits" });
    if (result.reason === "already_running") {
      return reply.code(409).send({
        error: "already_running",
        message: "The same task is already waiting or running. Wait for it to finish.",
      });
    }
    if (result.reason === "too_many_active") {
      return reply.code(429).send({
        error: "too_many_generations",
        limit: MAX_ACTIVE_GENERATIONS,
        message: `${MAX_ACTIVE_GENERATIONS} images are already being generated. Wait for one to finish.`,
      });
    }
    return reply.code(409).send({ error: "not_retryable" });
  });
}
