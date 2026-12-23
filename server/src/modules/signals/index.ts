import {
  createSourceFieldsSchema,
  ignoredColumns,
  rowsQuerySchema,
  type SignalMapping,
  type SignalPreview,
  signalMappingSchema,
  sourceIdParamsSchema,
  updateSourceBodySchema,
} from "@scp/shared/signals";
import { and, asc, count, desc, eq, ilike, type SQL } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { jobs, signalRows, signalSources } from "../../db/schema.js";
import { embeddingsAvailable } from "../../lib/embeddings.js";
import { recordEvent } from "../../lib/events.js";
import { roleUsable } from "../../lib/roles.js";
import { readUpload, UploadError } from "../../lib/upload.js";
import { invalidRequest } from "../../lib/validation.js";
import { getSiteProfile } from "../site/profile.js";
import type { AppContext, AppModule } from "../types.js";
import { applyMapping, ImportError } from "./importer.js";
import { registerSignalsJobs } from "./job.js";
import {
  buildValueMap,
  classifyKindValue,
  headerSetKey,
  modelMapping,
  normValue,
  proposeMapping,
  validateMappingColumns,
} from "./mapping.js";
import { FileParseError, type ParsedTable, parseReport } from "./parse.js";
import { getActiveClusters, REBUILD_JOB, requestRebuild, signalsStatus } from "./service.js";

const PAGE_SIZE = 50;
const INSERT_BATCH = 1000;
const invalid = { error: "invalid_request" } as const;

/** What is stored in `signal_sources.mapping`: the mapping and the header set it was made for. */
const storedMappingSchema = z.object({ mapping: signalMappingSchema, header_key: z.string() });

function escapeLike(s: string): string {
  return s.replaceAll(/[\\%_]/g, (c) => `\\${c}`);
}

function sourceView(r: typeof signalSources.$inferSelect) {
  const stored = storedMappingSchema.safeParse(r.mapping);
  return {
    id: r.id,
    name: r.name,
    format: r.format,
    mapping: stored.success ? stored.data.mapping : null,
    weight: r.weight,
    row_count: r.rowCount,
    filename: r.filename,
    status: r.status,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

/** Adds kind values the mapping has not seen yet, so a reused mapping handles a new file. */
function extendValueMap(mapping: SignalMapping, table: ParsedTable): SignalMapping {
  const col = mapping.kind.column;
  const i = col === undefined ? -1 : table.columns.indexOf(col);
  if (col === undefined || i < 0) return mapping;
  const have = new Set(Object.keys(mapping.kind.value_map ?? {}).map(normValue));
  const extra = buildValueMap(
    table.rows.map((r) => r[i] ?? "").filter((v) => !have.has(normValue(v))),
    classifyKindValue,
  );
  return {
    ...mapping,
    kind: { ...mapping.kind, value_map: { ...(mapping.kind.value_map ?? {}), ...extra } },
  };
}

async function savedMappingFor(
  db: Db,
  siteId: string,
  table: ParsedTable,
): Promise<SignalMapping | null> {
  const key = headerSetKey(table.columns);
  const rows = await db
    .select({ mapping: signalSources.mapping })
    .from(signalSources)
    .where(eq(signalSources.siteId, siteId))
    .orderBy(desc(signalSources.createdAt));
  for (const r of rows) {
    const stored = storedMappingSchema.safeParse(r.mapping);
    if (
      stored.success &&
      stored.data.header_key === key &&
      validateMappingColumns(stored.data.mapping, table.columns) === null
    ) {
      return extendValueMap(stored.data.mapping, table);
    }
  }
  return null;
}

async function buildPreview(
  ctx: AppContext,
  siteId: string,
  table: ParsedTable,
  language: string,
): Promise<SignalPreview> {
  const base = {
    columns: table.columns,
    sample_rows: table.rows.slice(0, 20),
    row_count: table.rows.length,
    has_header: table.hasHeader,
  };
  const withIgnored = (p: Omit<SignalPreview, "ignored_columns">): SignalPreview => ({
    ...p,
    ignored_columns: ignoredColumns(p.columns, p.proposed_mapping),
  });
  const saved = await savedMappingFor(ctx.db, siteId, table);
  if (saved) return withIgnored({ ...base, proposed_mapping: saved, mapping_source: "saved" });
  const proposed = proposeMapping(table);
  if (proposed.mapping) {
    return withIgnored({
      ...base,
      proposed_mapping: extendValueMap(proposed.mapping, table),
      mapping_source: proposed.source,
      ...(proposed.preset ? { preset: proposed.preset } : {}),
    });
  }
  if (await roleUsable(ctx, siteId, "fast")) {
    const res = await modelMapping(ctx.llm({ siteId }), table, language);
    if ("mapping" in res)
      return withIgnored({ ...base, proposed_mapping: res.mapping, mapping_source: "model" });
    return withIgnored({
      ...base,
      proposed_mapping: null,
      mapping_source: "none",
      model_error: res.error,
    });
  }
  return withIgnored({ ...base, proposed_mapping: null, mapping_source: "none" });
}

/** Sends the right error body for expected failures. Returns false for unexpected errors. */
function replyError(reply: FastifyReply, err: unknown): boolean {
  if (err instanceof FileParseError) {
    reply
      .code(err.code === "unsupported_file_type" ? 415 : 400)
      .send({ error: err.code, message: err.message });
    return true;
  }
  if (err instanceof ImportError) {
    reply.code(err.statusCode).send({ error: err.code, message: err.message });
    return true;
  }
  if (err instanceof UploadError) {
    reply.code(err.statusCode).send({
      error: err.statusCode === 413 ? "file_too_large" : "invalid_request",
      message: err.message,
    });
    return true;
  }
  return false;
}

/** "embeddings" or "text" for the run that built the active clusters. */
async function clusterMode(
  ctx: AppContext,
  siteId: string,
  runId: string | null,
): Promise<"embeddings" | "text"> {
  if (runId) {
    const [job] = await ctx.db
      .select({ result: jobs.result })
      .from(jobs)
      .where(and(eq(jobs.id, runId), eq(jobs.siteId, siteId)))
      .limit(1);
    const mode = (job?.result as { mode?: unknown } | null | undefined)?.mode;
    if (mode === "embeddings") return "embeddings";
    if (mode === "model") return "text";
  }
  return (await embeddingsAvailable(ctx, siteId)) ? "embeddings" : "text";
}

const mod: AppModule = {
  name: "signals",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    app.post("/api/signals/preview", { preHandler: guards.requireAdmin }, async (req, reply) => {
      try {
        const siteId = await ctx.getSiteId();
        const file = await readUpload(req);
        const table = await parseReport(file.filename, file.buffer);
        const profile = await getSiteProfile(db, siteId);
        return await buildPreview(ctx, siteId, table, profile.language);
      } catch (err) {
        if (replyError(reply, err)) return reply;
        throw err;
      }
    });

    app.post("/api/signals/sources", { preHandler: guards.requireAdmin }, async (req, reply) => {
      try {
        const siteId = await ctx.getSiteId();
        const file = await readUpload(req);
        let mappingJson: unknown;
        try {
          mappingJson = JSON.parse(file.fields.mapping ?? "");
        } catch {
          return reply.code(400).send({ ...invalid, message: "mapping must be a JSON object." });
        }
        const weightText = file.fields.weight;
        const fields = createSourceFieldsSchema.safeParse({
          name: file.fields.name,
          mapping: mappingJson,
          ...(weightText !== undefined && weightText !== "" ? { weight: Number(weightText) } : {}),
        });
        if (!fields.success) {
          return reply.code(400).send({
            ...invalid,
            message: fields.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          });
        }
        const table = await parseReport(file.filename, file.buffer);
        const missing = validateMappingColumns(fields.data.mapping, table.columns);
        if (missing) throw new ImportError(400, "invalid_mapping", missing);
        const profile = await getSiteProfile(db, siteId);
        const result = applyMapping(table, fields.data.mapping, profile.language);

        const source = await db.transaction(async (tx) => {
          const [s] = await tx
            .insert(signalSources)
            .values({
              siteId,
              name: fields.data.name,
              format: table.format,
              mapping: { mapping: fields.data.mapping, header_key: headerSetKey(table.columns) },
              weight: fields.data.weight,
              rowCount: result.rows.length,
              filename: file.filename.slice(0, 255),
            })
            .returning();
          if (!s) throw new Error("source insert failed");
          for (let i = 0; i < result.rows.length; i += INSERT_BATCH) {
            await tx
              .insert(signalRows)
              .values(
                result.rows
                  .slice(i, i + INSERT_BATCH)
                  .map((r) => ({ siteId, sourceId: s.id, ...r })),
              );
          }
          return s;
        });
        await recordEvent(db, {
          siteId,
          type: "signals.source_created",
          subjectType: "signal_source",
          subjectId: source.id,
          actorUserId: req.user?.id ?? null,
          data: { rows: result.rows.length, format: source.format },
        });
        const rebuild = await requestRebuild(ctx, siteId, req.user?.id);
        return reply.code(201).send({
          source: sourceView(source),
          imported: result.rows.length,
          skipped: result.skipped,
          ignored_columns: ignoredColumns(table.columns, fields.data.mapping),
          rebuild: rebuild ? "queued" : "skipped_no_model",
          // Null when no rebuild was started (no usable fast model). A rebuild already queued or
          // running is reused, so the id may belong to that earlier job.
          rebuild_job_id: rebuild ? rebuild.jobId : null,
        });
      } catch (err) {
        if (replyError(reply, err)) return reply;
        throw err;
      }
    });

    app.get("/api/signals/sources", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const rows = await db
        .select()
        .from(signalSources)
        .where(eq(signalSources.siteId, siteId))
        .orderBy(desc(signalSources.createdAt));
      return { sources: rows.map(sourceView) };
    });

    app.patch(
      "/api/signals/sources/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = sourceIdParamsSchema.safeParse(req.params);
        const body = updateSourceBodySchema.safeParse(req.body);
        if (!params.success || !body.success)
          return reply.code(400).send(invalidRequest(params, body));
        const siteId = await ctx.getSiteId();
        const [row] = await db
          .update(signalSources)
          .set({
            ...(body.data.name !== undefined ? { name: body.data.name } : {}),
            ...(body.data.weight !== undefined ? { weight: body.data.weight } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(signalSources.siteId, siteId), eq(signalSources.id, params.data.id)))
          .returning();
        if (!row) return reply.code(404).send({ error: "not_found" });
        await recordEvent(db, {
          siteId,
          type: "signals.source_updated",
          subjectType: "signal_source",
          subjectId: row.id,
          actorUserId: req.user?.id ?? null,
        });
        const rebuild = await requestRebuild(ctx, siteId, req.user?.id);
        return { source: sourceView(row), rebuild: rebuild ? "queued" : "skipped_no_model" };
      },
    );

    app.delete(
      "/api/signals/sources/:id",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = sourceIdParamsSchema.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const siteId = await ctx.getSiteId();
        const rows = await db
          .delete(signalSources)
          .where(and(eq(signalSources.siteId, siteId), eq(signalSources.id, params.data.id)))
          .returning({ id: signalSources.id });
        if (rows.length === 0) return reply.code(404).send({ error: "not_found" });
        await recordEvent(db, {
          siteId,
          type: "signals.source_deleted",
          subjectType: "signal_source",
          subjectId: params.data.id,
          actorUserId: req.user?.id ?? null,
        });
        await requestRebuild(ctx, siteId, req.user?.id);
        return reply.code(204).send();
      },
    );

    app.get(
      "/api/signals/sources/:id/rows",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const params = sourceIdParamsSchema.safeParse(req.params);
        const query = rowsQuerySchema.safeParse(req.query);
        if (!params.success || !query.success)
          return reply.code(400).send(invalidRequest(params, query));
        const siteId = await ctx.getSiteId();
        const [source] = await db
          .select({ id: signalSources.id })
          .from(signalSources)
          .where(and(eq(signalSources.siteId, siteId), eq(signalSources.id, params.data.id)))
          .limit(1);
        if (!source) return reply.code(404).send({ error: "not_found" });
        const conds: SQL[] = [eq(signalRows.siteId, siteId), eq(signalRows.sourceId, source.id)];
        if (query.data.kind) conds.push(eq(signalRows.kind, query.data.kind));
        if (query.data.q) conds.push(ilike(signalRows.term, `%${escapeLike(query.data.q)}%`));
        const where = and(...conds);
        const [total] = await db.select({ n: count() }).from(signalRows).where(where);
        const rows = await db
          .select()
          .from(signalRows)
          .where(where)
          .orderBy(desc(signalRows.weight), asc(signalRows.term), asc(signalRows.id))
          .limit(PAGE_SIZE)
          .offset((query.data.page - 1) * PAGE_SIZE);
        return {
          rows: rows.map((r) => ({
            id: r.id,
            term: r.term,
            kind: r.kind,
            weight: r.weight,
            volume: r.volume,
            url: r.url,
            extra: r.extra,
          })),
          page: query.data.page,
          page_size: PAGE_SIZE,
          total: total?.n ?? 0,
        };
      },
    );

    app.post("/api/signals/rebuild", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const siteId = await ctx.getSiteId();
      const queued = await requestRebuild(ctx, siteId, req.user?.id);
      if (!queued) {
        return reply.code(409).send({
          error: "model_not_available",
          message: "The fast model role is not usable. Add a provider key in Settings.",
        });
      }
      return reply.code(202).send({ job_id: queued.jobId });
    });

    app.get("/api/signals/clusters", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const clusters = await getActiveClusters(db, siteId);
      return {
        // How the grouping was done: by embedding vectors, or by asking the fast model to group
        // the terms as text. With no clusters yet, the method a rebuild would use now.
        mode: await clusterMode(ctx, siteId, clusters[0]?.runId ?? null),
        clusters: clusters.map((c) => ({
          id: c.id,
          name: c.name,
          summary: c.summary,
          score: c.score,
          terms: c.terms,
          evidence: c.evidence,
          run_id: c.runId,
          generated_at: c.generatedAt.toISOString(),
        })),
      };
    });

    app.get("/api/signals/status", { preHandler: guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      const s = await signalsStatus(db, siteId);
      return {
        sources: s.sources,
        rows: s.rows,
        clusters: s.clusters,
        last_rebuild_at: s.lastRebuildAt?.toISOString() ?? null,
        can_rebuild: await roleUsable(ctx, siteId, "fast"),
        embeddings_available: await embeddingsAvailable(ctx, siteId),
      };
    });
  },

  registerJobs(ctx) {
    registerSignalsJobs(ctx);
  },

  schedules: [
    {
      key: "signals.rebuild",
      jobType: REBUILD_JOB,
      intervalSeconds: 7 * 24 * 3600,
      enabledByDefault: false,
    },
  ],
};

export default mod;
