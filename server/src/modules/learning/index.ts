import {
  noteParamsSchema,
  type ObservationView,
  observationsQuerySchema,
} from "@scp/shared/learning";
import { registerHandler } from "../../jobs/runner.js";
import type { AppModule } from "../types.js";
import { HEALTH_JOB, listObservationEvents, PERFORMANCE_JOB, PROPOSE_JOB } from "./common.js";
import { refreshRuleHealth } from "./health.js";
import { approveNote, deleteNote } from "./notes.js";
import {
  COLLECT_JOB,
  collectPayloadSchema,
  OBSERVE_JOB,
  observePayloadSchema,
  runCollect,
  runObserve,
} from "./observe.js";
import { performancePayloadSchema, performanceStatus, runPerformance } from "./performance.js";
import { proposePayloadSchema, runPropose } from "./propose.js";
import { getLearningSummary } from "./summary.js";

const invalid = { error: "invalid_request" } as const;

/**
 * Learning loops. Turns what editors did (edits, comments, suggestion decisions, idea
 * decisions) into playbook proposals that a person approves. Nothing here edits rules or
 * prompts directly.
 */
const mod: AppModule = {
  name: "learning",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    app.get("/api/learning/summary", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const performance = await performanceStatus(ctx, siteId);
      return { summary: await getLearningSummary(db, siteId, { performance }) };
    });

    app.get(
      "/api/learning/observations",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const q = observationsQuerySchema.safeParse(req.query);
        if (!q.success) return reply.code(400).send(invalid);
        const siteId = await ctx.getSiteId();
        const rows = await listObservationEvents(db, siteId, {
          ...(q.data.article_id ? { articleIds: [q.data.article_id] } : {}),
          limit: q.data.limit,
        });
        const observations: ObservationView[] = rows.map((r) => ({
          id: r.eventId,
          article_id: r.articleId,
          created_at: r.createdAt.toISOString(),
          ...r.data,
        }));
        return { observations };
      },
    );

    app.post("/api/learning/run", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const siteId = await ctx.getSiteId();
      const job = await ctx.enqueue({
        siteId,
        type: PROPOSE_JOB,
        payload: {},
        subjectType: "site",
        subjectId: siteId,
        dedupe: true,
        ...(req.user ? { createdBy: req.user.id } : {}),
      });
      return reply.code(202).send({ job_id: job.id, status: job.status });
    });

    app.post(
      "/api/learning/notes/:id/approve",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const p = noteParamsSchema.safeParse(req.params);
        if (!p.success) return reply.code(400).send(invalid);
        const ok = await approveNote(db, await ctx.getSiteId(), p.data.id);
        if (!ok) return reply.code(404).send({ error: "not_found" });
        return { ok: true };
      },
    );

    app.delete(
      "/api/learning/notes/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const p = noteParamsSchema.safeParse(req.params);
        if (!p.success) return reply.code(400).send(invalid);
        const ok = await deleteNote(db, await ctx.getSiteId(), p.data.id);
        if (!ok) return reply.code(404).send({ error: "not_found" });
        return { ok: true };
      },
    );
  },

  registerJobs(ctx) {
    registerHandler(COLLECT_JOB, {
      payloadSchema: collectPayloadSchema,
      handler: (job) => runCollect(ctx, { siteId: job.siteId }),
    });
    registerHandler(HEALTH_JOB, {
      payloadSchema: collectPayloadSchema,
      handler: async (job) => {
        const stored = await refreshRuleHealth(job.db, job.siteId);
        return {
          computed_at: stored.computed_at,
          rules: stored.rows.length,
          drafts: stored.articles,
        };
      },
    });
    registerHandler(OBSERVE_JOB, {
      payloadSchema: observePayloadSchema,
      handler: (job) =>
        runObserve(ctx, {
          siteId: job.siteId,
          jobId: job.job.id,
          articleId: job.payload.articleId,
          attempt: { number: job.job.attempts, max: job.job.maxAttempts },
          signal: job.signal,
          step: job.step,
        }),
    });
    registerHandler(PROPOSE_JOB, {
      payloadSchema: proposePayloadSchema,
      handler: (job) =>
        runPropose(ctx, {
          siteId: job.siteId,
          jobId: job.job.id,
          signal: job.signal,
          step: job.step,
        }),
    });
    registerHandler(PERFORMANCE_JOB, {
      payloadSchema: performancePayloadSchema,
      handler: (job) =>
        runPerformance(ctx, { siteId: job.siteId, jobId: job.job.id, step: job.step }),
    });
  },

  schedules: [
    {
      key: "learning.collect",
      jobType: COLLECT_JOB,
      intervalSeconds: 3600,
      enabledByDefault: true,
    },
    {
      key: "learning.health",
      jobType: HEALTH_JOB,
      intervalSeconds: 24 * 3600,
      enabledByDefault: true,
    },
    {
      key: "learning.propose",
      jobType: PROPOSE_JOB,
      intervalSeconds: 7 * 24 * 3600,
      enabledByDefault: true,
    },
    {
      key: "learning.performance",
      jobType: PERFORMANCE_JOB,
      intervalSeconds: 30 * 24 * 3600,
      enabledByDefault: true,
    },
  ],
};

export default mod;
