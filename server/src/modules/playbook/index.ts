import { proposalStatusSchema, type RuleCategory } from "@scp/shared";
import {
  CATEGORY_ORDER,
  createRuleBodySchema,
  decideBodySchema,
  decideSourceBodySchema,
  patchRuleBodySchema,
  type ResearchState,
  type Rule,
  restoreVersionBodySchema,
  retireRuleBodySchema,
} from "@scp/shared/playbook";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { registerHandler } from "../../jobs/runner.js";
import { invalidRequest } from "../../lib/validation.js";
import { getSetting } from "../../settings/store.js";
import type { AppModule } from "../types.js";
import {
  lastResearchRun,
  RESEARCH_JOB,
  RESEARCH_TIMEOUT_SECONDS,
  researchNotConfigured,
  researchPayloadSchema,
  runResearch,
} from "./research.js";
import {
  decideSource,
  lastSourceRun,
  pendingSources,
  runSourceSearch,
  SOURCES_JOB,
  sourceSearchNotConfigured,
  watchListState,
} from "./sources.js";
import {
  applyManualChange,
  countPendingProposals,
  decideProposal,
  diffSnapshots,
  getActiveRules,
  getCurrentVersion,
  getProposal,
  getRuleById,
  getVersion,
  listProposals,
  listVersions,
  PlaybookError,
  restoreVersion,
} from "./store.js";

const idParams = z.object({ id: z.uuid() });
const versionParams = z.object({ number: z.coerce.number().int().min(1).max(1_000_000) });
const diffParams = z.object({
  a: z.coerce.number().int().min(1).max(1_000_000),
  b: z.coerce.number().int().min(1).max(1_000_000),
});
const proposalsQuery = z.object({ status: proposalStatusSchema.optional() });

const DECISION_KEYS = new Set(["change_id", "approve", "decision", "edited", "reason", "note"]);
const EDITED_KEYS = new Set(["title", "body", "why", "applies_to", "set_aside_when"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Prepares the decide body: collects keys the schema does not know (the route answers 400 and
 * names them) and turns `note` into `reason`, the name the ideas reject route uses for its free
 * text. When both are sent they must be equal.
 */
export function prepareDecideBody(raw: unknown): {
  body: unknown;
  unknownKeys: string[];
  conflict: boolean;
} {
  const unknown = new Set<string>();
  let conflict = false;
  if (!isRecord(raw)) return { body: raw, unknownKeys: [], conflict };
  for (const k of Object.keys(raw)) if (k !== "decisions") unknown.add(k);
  let decisions: unknown = raw.decisions;
  if (Array.isArray(raw.decisions)) {
    decisions = raw.decisions.map((d: unknown) => {
      if (!isRecord(d)) return d;
      for (const k of Object.keys(d)) if (!DECISION_KEYS.has(k)) unknown.add(k);
      if (isRecord(d.edited)) {
        for (const k of Object.keys(d.edited)) if (!EDITED_KEYS.has(k)) unknown.add(`edited.${k}`);
      }
      const { note, ...rest } = d;
      if (note === undefined) return d;
      if (rest.reason !== undefined && rest.reason !== note) {
        const same =
          typeof rest.reason === "string" &&
          typeof note === "string" &&
          rest.reason.trim() === note.trim();
        if (!same) conflict = true;
      }
      return { ...rest, reason: rest.reason ?? note };
    });
  }
  return { body: { decisions }, unknownKeys: [...unknown].sort(), conflict };
}

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof PlaybookError) {
    return reply.code(err.statusCode).send({ error: err.code, message: err.message });
  }
  throw err;
}

const mod: AppModule = {
  name: "playbook",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    app.get("/api/playbook", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const rules = await getActiveRules(db, siteId);
      const version = await getCurrentVersion(db, siteId);
      const groups = new Map<RuleCategory, Rule[]>();
      for (const r of rules) groups.set(r.category, [...(groups.get(r.category) ?? []), r]);
      return {
        version,
        rule_count: rules.length,
        categories: CATEGORY_ORDER.filter((c) => groups.has(c)).map((category) => ({
          category,
          rules: groups.get(category) ?? [],
        })),
        /** Beliefs the research found unsupported; the AI editor does not enforce them. */
        not_enforced: await getSetting(db, siteId, "playbook_not_enforced"),
        pending_proposals: await countPendingProposals(db, siteId),
      };
    });

    app.get("/api/playbook/versions", { preHandler: guards.requireUser }, async () => {
      return { versions: await listVersions(db, await ctx.getSiteId()) };
    });

    app.get(
      "/api/playbook/versions/:number",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const params = versionParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const v = await getVersion(db, await ctx.getSiteId(), params.data.number);
        if (!v) return reply.code(404).send({ error: "not_found" });
        return { version: v };
      },
    );

    app.get(
      "/api/playbook/versions/:a/diff/:b",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const params = diffParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const siteId = await ctx.getSiteId();
        const a = await getVersion(db, siteId, params.data.a);
        const b = await getVersion(db, siteId, params.data.b);
        if (!a || !b) return reply.code(404).send({ error: "not_found" });
        return {
          diff: { from: a.number, to: b.number, ...diffSnapshots(a.snapshot, b.snapshot) },
        };
      },
    );

    app.post(
      "/api/playbook/versions/:number/restore",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = versionParams.safeParse(req.params);
        const body = restoreVersionBodySchema.safeParse(req.body ?? {});
        if (!params.success || !body.success) {
          return reply.code(400).send(invalidRequest(params, body));
        }
        try {
          const { version } = await restoreVersion(db, await ctx.getSiteId(), params.data.number, {
            actorUserId: req.user?.id ?? null,
            ...(body.data.note ? { note: body.data.note } : {}),
          });
          return reply.code(201).send({ version, restored_from: params.data.number });
        } catch (err) {
          return sendError(reply, err);
        }
      },
    );

    app.get("/api/playbook/proposals", { preHandler: guards.requireUser }, async (req, reply) => {
      const query = proposalsQuery.safeParse(req.query);
      if (!query.success) return reply.code(400).send(invalidRequest(query));
      return { proposals: await listProposals(db, await ctx.getSiteId(), query.data.status) };
    });

    app.get(
      "/api/playbook/proposals/:id",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const p = await getProposal(db, await ctx.getSiteId(), params.data.id);
        if (!p) return reply.code(404).send({ error: "not_found" });
        return { proposal: p };
      },
    );

    app.post(
      "/api/playbook/proposals/:id/decide",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        const prepared = prepareDecideBody(req.body);
        if (prepared.unknownKeys.length > 0) {
          return reply.code(400).send({
            ...invalidRequest(),
            issues: prepared.unknownKeys.map((k) => ({ path: k, message: "Unknown field." })),
            unknown_keys: prepared.unknownKeys,
          });
        }
        if (prepared.conflict) {
          return reply.code(400).send({
            ...invalidRequest(),
            issues: [{ path: "note", message: "note and reason differ; send only reason" }],
          });
        }
        const body = decideBodySchema.safeParse(prepared.body);
        if (!params.success || !body.success)
          return reply.code(400).send(invalidRequest(params, body));
        try {
          const result = await decideProposal(
            db,
            await ctx.getSiteId(),
            params.data.id,
            body.data.decisions,
            req.user?.id ?? null,
          );
          return { result };
        } catch (err) {
          return sendError(reply, err);
        }
      },
    );

    app.post("/api/playbook/rules", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = createRuleBodySchema.safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send(invalidRequest(body));
      }
      const { note, ...rule } = body.data;
      try {
        const siteId = await ctx.getSiteId();
        const { result } = await applyManualChange(
          db,
          siteId,
          { action: "add", rule, rationale: note ?? "" },
          { actorUserId: req.user?.id ?? null, ...(note ? { note } : {}) },
        );
        const created = (await getActiveRules(db, siteId)).find((r) => r.key === rule.key);
        return reply.code(201).send({ rule: created ?? null, version: result.version });
      } catch (err) {
        return sendError(reply, err);
      }
    });

    app.patch(
      "/api/playbook/rules/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        const body = patchRuleBodySchema.safeParse(req.body);
        if (!params.success || !body.success) {
          return reply.code(400).send(invalidRequest(params, body));
        }
        const siteId = await ctx.getSiteId();
        const rule = await getRuleById(db, siteId, params.data.id);
        if (!rule) return reply.code(404).send({ error: "not_found" });
        const { note, ...set } = body.data;
        try {
          const { result } = await applyManualChange(
            db,
            siteId,
            { action: "modify", key: rule.key, set, rationale: note ?? "" },
            { actorUserId: req.user?.id ?? null, ...(note ? { note } : {}) },
          );
          const updated = await getRuleById(db, siteId, rule.id);
          return { rule: updated ?? null, version: result.version };
        } catch (err) {
          return sendError(reply, err);
        }
      },
    );

    app.post(
      "/api/playbook/rules/:id/retire",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        const body = retireRuleBodySchema.safeParse(req.body ?? {});
        if (!params.success || !body.success)
          return reply.code(400).send(invalidRequest(params, body));
        const siteId = await ctx.getSiteId();
        const rule = await getRuleById(db, siteId, params.data.id);
        if (!rule) return reply.code(404).send({ error: "not_found" });
        const note = body.data.note;
        try {
          const { result } = await applyManualChange(
            db,
            siteId,
            { action: "retire", key: rule.key, rationale: note ?? "" },
            { actorUserId: req.user?.id ?? null, ...(note ? { note } : {}) },
          );
          return { version: result.version };
        } catch (err) {
          return sendError(reply, err);
        }
      },
    );

    /** The watch list with what the last run saw of each source, and the last run's report. */
    app.get("/api/playbook/research", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const state: ResearchState = {
        watch_list: await watchListState(db, siteId),
        max_rules: await getSetting(db, siteId, "playbook_max_rules"),
        last_run: await lastResearchRun(db, siteId),
        suggestions: await pendingSources(db, siteId),
        last_source_run: await lastSourceRun(db, siteId),
      };
      return state;
    });

    app.post("/api/playbook/research", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const siteId = await ctx.getSiteId();
      const missing = await researchNotConfigured(ctx, siteId);
      if (missing) return reply.code(409).send(missing);
      const job = await ctx.enqueue({
        siteId,
        type: RESEARCH_JOB,
        payload: {},
        subjectType: "site",
        subjectId: siteId,
        dedupe: true,
        timeoutSeconds: RESEARCH_TIMEOUT_SECONDS,
        ...(req.user ? { createdBy: req.user.id } : {}),
      });
      return reply.code(202).send({ job_id: job.id, status: job.status });
    });

    /** Looks for sources to add to or remove from the watch list. */
    app.post("/api/playbook/sources", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const siteId = await ctx.getSiteId();
      const missing = await sourceSearchNotConfigured(ctx, siteId);
      if (missing) return reply.code(409).send(missing);
      const job = await ctx.enqueue({
        siteId,
        type: SOURCES_JOB,
        payload: {},
        subjectType: "site",
        subjectId: siteId,
        dedupe: true,
        ...(req.user ? { createdBy: req.user.id } : {}),
      });
      return reply.code(202).send({ job_id: job.id, status: job.status });
    });

    app.post(
      "/api/playbook/sources/:id/decide",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        const body = decideSourceBodySchema.safeParse(req.body);
        if (!params.success || !body.success) {
          return reply.code(400).send(invalidRequest(params, body));
        }
        try {
          const status = await decideSource(
            db,
            await ctx.getSiteId(),
            params.data.id,
            body.data.accept,
            req.user?.id ?? null,
          );
          return { status };
        } catch (err) {
          return sendError(reply, err);
        }
      },
    );
  },

  registerJobs(ctx) {
    registerHandler(RESEARCH_JOB, {
      payloadSchema: researchPayloadSchema,
      handler: (job) =>
        runResearch(ctx, {
          siteId: job.siteId,
          jobId: job.job.id,
          signal: job.signal,
          step: job.step,
        }),
    });
    registerHandler(SOURCES_JOB, {
      payloadSchema: researchPayloadSchema,
      handler: (job) =>
        runSourceSearch(ctx, {
          siteId: job.siteId,
          jobId: job.job.id,
          signal: job.signal,
          step: job.step,
        }),
    });
  },

  schedules: [
    {
      key: "playbook.research",
      jobType: RESEARCH_JOB,
      intervalSeconds: 14 * 24 * 3600,
      enabledByDefault: true,
      timeoutSeconds: RESEARCH_TIMEOUT_SECONDS,
    },
    {
      key: "playbook.sources",
      jobType: SOURCES_JOB,
      intervalSeconds: 30 * 24 * 3600,
      enabledByDefault: true,
    },
  ],
};

export default mod;
