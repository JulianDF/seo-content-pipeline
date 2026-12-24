import {
  createIdeaBodySchema,
  generateIdeasBodySchema,
  type IdeasSummary,
  ideaIdParamsSchema,
  listIdeasQuerySchema,
  patchIdeaBodySchema,
  rejectIdeaBodySchema,
} from "@scp/shared/ideas";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { registerHandler } from "../../jobs/runner.js";
import { roleUsable } from "../../lib/roles.js";
import { invalidRequest } from "../../lib/validation.js";
import { getSetting } from "../../settings/store.js";
import { WRITING_NOT_CONFIGURED } from "../articles/refresh.js";
import type { AppModule } from "../types.js";
import {
  generatePayloadSchema,
  IDEAS_NOT_CONFIGURED_MESSAGE,
  runGenerate,
  runTopup,
} from "./generate.js";
import {
  acceptIdea,
  adjustIdea,
  countIdeasByStatus,
  createManualIdea,
  GENERATE_JOB,
  generationStatus,
  getIdeaView,
  IdeaError,
  listIdeas,
  PAGE_SIZE,
  rejectIdea,
  reopenIdea,
  TOPUP_JOB,
} from "./service.js";

function replyError(reply: FastifyReply, err: unknown): boolean {
  if (err instanceof IdeaError) {
    void reply.code(err.statusCode).send({ error: err.code });
    return true;
  }
  return false;
}

const mod: AppModule = {
  name: "ideas",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;
    const pre = { preHandler: guards.requireUser };

    app.get("/api/ideas/summary", pre, async () => {
      const siteId = await ctx.getSiteId();
      const counts = await countIdeasByStatus(db, siteId);
      const gen = await generationStatus(ctx, siteId);
      const settings = await getSetting(db, siteId, "ideas_settings");
      const body: IdeasSummary = {
        counts,
        generation: {
          possible: gen.possible,
          reason: gen.reason,
          duplicate_check: gen.duplicateCheck,
        },
        backlog_target: settings.backlog_target,
      };
      return body;
    });

    app.get("/api/ideas", pre, async (req, reply) => {
      const q = listIdeasQuerySchema.safeParse(req.query);
      if (!q.success) return reply.code(400).send(invalidRequest(q));
      const siteId = await ctx.getSiteId();
      const res = await listIdeas(db, siteId, {
        status: q.data.status,
        page: q.data.page,
        ...(q.data.kind ? { kind: q.data.kind } : {}),
        ...(q.data.q ? { q: q.data.q } : {}),
        ...(q.data.cluster_id ? { clusterId: q.data.cluster_id } : {}),
      });
      return { ideas: res.ideas, total: res.total, page: q.data.page, page_size: PAGE_SIZE };
    });

    app.get("/api/ideas/:id", pre, async (req, reply) => {
      const p = ideaIdParamsSchema.safeParse(req.params);
      if (!p.success) return reply.code(400).send(invalidRequest(p));
      const idea = await getIdeaView(db, await ctx.getSiteId(), p.data.id);
      if (!idea) return reply.code(404).send({ error: "not_found" });
      return { idea };
    });

    app.post("/api/ideas", pre, async (req, reply) => {
      const b = createIdeaBodySchema.safeParse(req.body);
      if (!b.success) return reply.code(400).send(invalidRequest(b));
      const idea = await createManualIdea(db, await ctx.getSiteId(), b.data, req.user?.id);
      return reply.code(201).send({ idea });
    });

    app.patch("/api/ideas/:id", pre, async (req, reply) => {
      const p = ideaIdParamsSchema.safeParse(req.params);
      const b = patchIdeaBodySchema.safeParse(req.body);
      if (!p.success || !b.success) return reply.code(400).send(invalidRequest(p, b));
      try {
        const idea = await adjustIdea(db, await ctx.getSiteId(), p.data.id, b.data, req.user?.id);
        return { idea };
      } catch (err) {
        if (replyError(reply, err)) return reply;
        throw err;
      }
    });

    app.post("/api/ideas/:id/reject", pre, async (req, reply) => {
      const p = ideaIdParamsSchema.safeParse(req.params);
      const b = rejectIdeaBodySchema.safeParse(req.body);
      if (!p.success || !b.success) return reply.code(400).send(invalidRequest(p, b));
      try {
        const idea = await rejectIdea(db, await ctx.getSiteId(), p.data.id, b.data, req.user?.id);
        return { idea };
      } catch (err) {
        if (replyError(reply, err)) return reply;
        throw err;
      }
    });

    app.post("/api/ideas/:id/reopen", pre, async (req, reply) => {
      const p = ideaIdParamsSchema.safeParse(req.params);
      if (!p.success) return reply.code(400).send(invalidRequest(p));
      try {
        const idea = await reopenIdea(db, await ctx.getSiteId(), p.data.id, req.user?.id);
        return { idea };
      } catch (err) {
        if (replyError(reply, err)) return reply;
        throw err;
      }
    });

    app.post("/api/ideas/:id/accept", pre, async (req, reply) => {
      const p = ideaIdParamsSchema.safeParse(req.params);
      if (!p.success) return reply.code(400).send(invalidRequest(p));
      try {
        const siteId = await ctx.getSiteId();
        // An accepted idea already has its draft, so accepting it again needs no model.
        const idea = await getIdeaView(db, siteId, p.data.id);
        if (idea?.status === "open" && !(await roleUsable(ctx, siteId, "writing"))) {
          return reply.code(409).send(WRITING_NOT_CONFIGURED);
        }
        const r = await acceptIdea(ctx, siteId, p.data.id, req.user?.id);
        return { article_id: r.articleId, job_id: r.jobId };
      } catch (err) {
        if (replyError(reply, err)) return reply;
        throw err;
      }
    });

    app.post("/api/ideas/generate", pre, async (req, reply) => {
      const b = generateIdeasBodySchema.safeParse(req.body ?? {});
      if (!b.success) return reply.code(400).send(invalidRequest(b));
      const siteId = await ctx.getSiteId();
      if (!(await roleUsable(ctx, siteId, "writing"))) {
        return reply.code(409).send({
          error: "writing_not_configured",
          role: "writing",
          message: IDEAS_NOT_CONFIGURED_MESSAGE,
        });
      }
      const job = await ctx.enqueue({
        siteId,
        type: GENERATE_JOB,
        payload: b.data.count !== undefined ? { count: b.data.count } : {},
        // The same subject as the scheduler and the top-up use, so runs never overlap.
        subjectType: "site",
        subjectId: siteId,
        dedupe: true,
        ...(req.user ? { createdBy: req.user.id } : {}),
      });
      return reply.code(202).send({ job_id: job.id, status: job.status });
    });
  },

  registerJobs(ctx) {
    registerHandler(GENERATE_JOB, {
      payloadSchema: generatePayloadSchema,
      handler: (jc) => runGenerate(ctx, jc),
    });
    registerHandler(TOPUP_JOB, {
      payloadSchema: z.object({}).passthrough(),
      handler: (jc) => runTopup(ctx, { siteId: jc.siteId, db: jc.db }),
    });
  },

  schedules: [
    {
      key: "ideas.topup",
      jobType: TOPUP_JOB,
      intervalSeconds: 86_400,
      enabledByDefault: true,
    },
  ],
};

export default mod;
