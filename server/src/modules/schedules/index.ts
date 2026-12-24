import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { schedules } from "../../db/schema.js";
import { recordEvent } from "../../lib/events.js";
import { invalidRequest } from "../../lib/validation.js";
import { PAID_JOB_TYPES, replyIfUsageLimitReached } from "../../llm/limit-guard.js";
import {
  enqueueSchedule,
  MIN_USER_INTERVAL_SECONDS,
  type ScheduleRow,
} from "../../scheduler/scheduler.js";
import type { AppModule } from "../types.js";

const keyParams = z.object({ key: z.string().min(1).max(100) });
const patchBody = z
  .object({
    enabled: z.boolean().optional(),
    interval_seconds: z.number().int().min(MIN_USER_INTERVAL_SECONDS).max(31_536_000).optional(),
  })
  .refine((b) => b.enabled !== undefined || b.interval_seconds !== undefined, {
    message: "nothing to change",
  });

function view(r: ScheduleRow) {
  return {
    key: r.key,
    job_type: r.jobType,
    interval_seconds: r.intervalSeconds,
    enabled: r.enabled,
    next_run_at: r.nextRunAt.toISOString(),
    last_run_at: r.lastRunAt?.toISOString() ?? null,
    last_job_id: r.lastJobId,
  };
}

const mod: AppModule = {
  name: "schedules",
  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    app.get("/api/schedules", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const rows = await db
        .select()
        .from(schedules)
        .where(eq(schedules.siteId, siteId))
        .orderBy(schedules.key);
      return { schedules: rows.map(view) };
    });

    app.patch("/api/schedules/:key", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const params = keyParams.safeParse(req.params);
      const body = patchBody.safeParse(req.body);
      if (!params.success || !body.success)
        return reply.code(400).send({ error: "invalid_request" });
      const siteId = await ctx.getSiteId();
      const now = new Date();
      const set: Partial<typeof schedules.$inferInsert> = { updatedAt: now };
      if (body.data.enabled !== undefined) set.enabled = body.data.enabled;
      if (body.data.interval_seconds !== undefined) {
        set.intervalSeconds = body.data.interval_seconds;
        set.nextRunAt = new Date(now.getTime() + body.data.interval_seconds * 1000);
      }
      const [row] = await db
        .update(schedules)
        .set(set)
        .where(and(eq(schedules.siteId, siteId), eq(schedules.key, params.data.key)))
        .returning();
      if (!row) return reply.code(404).send({ error: "not_found" });
      await recordEvent(db, {
        siteId,
        type: "schedule.updated",
        subjectType: "schedule",
        subjectId: row.id,
        actorUserId: req.user?.id ?? null,
        data: { key: row.key, ...body.data },
      });
      return { schedule: view(row) };
    });

    app.post("/api/schedules/:key/run", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const params = keyParams.safeParse(req.params);
      if (!params.success) return reply.code(400).send(invalidRequest(params));
      const siteId = await ctx.getSiteId();
      const [row] = await db
        .select()
        .from(schedules)
        .where(and(eq(schedules.siteId, siteId), eq(schedules.key, params.data.key)))
        .limit(1);
      if (!row) return reply.code(404).send({ error: "not_found" });
      if (
        PAID_JOB_TYPES.includes(row.jobType) &&
        (await replyIfUsageLimitReached(db, siteId, reply))
      ) {
        return reply;
      }
      const job = await enqueueSchedule(db, siteId, row);
      await recordEvent(db, {
        siteId,
        type: "schedule.run_requested",
        subjectType: "schedule",
        subjectId: row.id,
        actorUserId: req.user?.id ?? null,
        data: { key: row.key, job_id: job.id },
      });
      return reply.code(202).send({ job_id: job.id });
    });
  },
};

export default mod;
