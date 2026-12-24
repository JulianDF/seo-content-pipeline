import { createHash } from "node:crypto";
import {
  beforeAfterQuerySchema,
  createExperimentBodySchema,
  experimentIdParamsSchema,
  pagesQuerySchema,
  performanceConnectionInputSchema,
  performanceSyncBodySchema,
  wpPostParamsSchema,
} from "@scp/shared/performance";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { parseServiceAccountKey } from "../../connectors/search-console/auth.js";
import {
  type SearchConsoleClient,
  SearchConsoleError,
} from "../../connectors/search-console/client.js";
import { articles, searchMetrics, wpPosts } from "../../db/schema.js";
import { registerHandler } from "../../jobs/runner.js";
import {
  deleteConnection,
  describeConnection,
  getConnectionForUpdate,
  setConnection,
  setConnectionStatus,
} from "../../lib/connections.js";
import { recordEvent } from "../../lib/events.js";
import { invalidRequest } from "../../lib/validation.js";
import type { AppModule } from "../types.js";
import { getBeforeAfter } from "./before-after.js";
import { PAGE_SIZE } from "./constants.js";
import { addDays, isIsoDate } from "./dates.js";
import {
  createExperiment,
  experimentView,
  getExperiment,
  getExperimentResults,
  listExperiments,
} from "./experiments.js";
import { missingDates } from "./gaps.js";
import { lengthBands } from "./length-bands.js";
import { PROPOSE_JOB, proposePayloadSchema, runProposeRefreshes } from "./refresh.js";
import {
  clientFor,
  getDataEnd,
  getLastSyncAt,
  getPagePerformance,
  getRankingQueries,
  getSearchConsoleClient,
  type PagePerformance,
  selectDeclining,
} from "./service.js";
import { changeConfidence } from "./stats.js";
import { getDataProperty, setDataProperty } from "./stored-data.js";
import { runSync, SYNC_JOB, syncPayloadSchema } from "./sync.js";
import { getUnpublishedArticles } from "./unpublished.js";

export { getArticleOutcomes, getPagePerformance, getRankingQueries } from "./service.js";

const invalid = { error: "invalid_request" } as const;

const SCOPE_NOTE =
  "These numbers come from Google Search (Search Console) only. They do not measure visibility in AI answer engines, other search engines or social media. Small numbers are noisy: check the confidence before drawing conclusions.";

function seedOf(id: string): number {
  return createHash("sha256").update(id).digest().readUInt32BE(0);
}

const sortKey: Record<string, (p: PagePerformance) => number | string> = {
  clicks: (p) => p.clicks,
  impressions: (p) => p.impressions,
  ctr: (p) => p.ctr,
  position: (p) => p.position ?? Number.POSITIVE_INFINITY,
  change: (p) => p.change.clicks_abs,
  title: (p) => p.title.toLowerCase(),
  published: (p) => p.published_at ?? "",
};

const mod: AppModule = {
  name: "performance",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;
    const user = { preHandler: guards.requireUser };
    const admin = { preHandler: guards.requireAdmin };

    /** The saved connection, and the property the stored rows came from (null without rows). */
    async function connectionAnswer(siteId: string) {
      const d = await describeConnection({ db }, siteId, "search_console");
      const property = typeof d?.config.property === "string" ? d.config.property : null;
      return {
        connection: connectionView(d),
        data_property: await getDataProperty(db, siteId, property),
      };
    }

    function connectionView(d: Awaited<ReturnType<typeof describeConnection>>) {
      if (!d) return null;
      return {
        property: typeof d.config.property === "string" ? d.config.property : "",
        client_email: typeof d.config.client_email === "string" ? d.config.client_email : "",
        has_key: d.hasSecret,
        status: d.status,
        last_checked_at: d.lastCheckedAt,
        last_error: d.lastError,
      };
    }

    // ---- Connection ----

    app.get("/api/performance/connection", user, async () =>
      connectionAnswer(await ctx.getSiteId()),
    );

    app.put("/api/performance/connection", admin, async (req, reply) => {
      const body = performanceConnectionInputSchema.safeParse(req.body);
      const q = z.object({ skip_test: z.enum(["true", "false"]).optional() }).safeParse(req.query);
      if (!body.success || !q.success) return reply.code(400).send(invalidRequest(body, q));
      const siteId = await ctx.getSiteId();
      const stored = await getConnectionForUpdate(ctx, siteId, "search_console");
      const keyText = body.data.service_account_json ?? stored?.secret ?? null;
      if (!keyText) return reply.code(400).send({ error: "key_required" });
      let key: ReturnType<typeof parseServiceAccountKey>;
      try {
        key = parseServiceAccountKey(keyText);
      } catch (err) {
        if (err instanceof SearchConsoleError) {
          return reply.code(400).send({ error: "invalid_key", message: err.message });
        }
        throw err;
      }
      const property = body.data.property;
      let tested = false;
      if (q.data.skip_test !== "true") {
        const client = clientFor(key, property);
        const r = await client.testConnection();
        if (!r.ok) {
          return reply.code(422).send({
            error: "connection_failed",
            code: r.code,
            message: r.error,
            available_properties: r.availableProperties,
          });
        }
        tested = true;
      }
      const before = stored?.config.property;
      const dataProperty = await getDataProperty(
        db,
        siteId,
        typeof before === "string" ? before : null,
      );
      // Recorded before the connection changes, so the next sync can tell the data sets apart.
      if (dataProperty !== null) await setDataProperty(db, siteId, dataProperty);
      await setConnection(ctx, siteId, "search_console", {
        config: { property, client_email: key.client_email },
        // Only the fields this tool uses are kept.
        secret: JSON.stringify({ type: "service_account", ...key }),
      });
      if (tested) await setConnectionStatus(db, siteId, "search_console", { ok: true });
      await recordEvent(db, {
        siteId,
        type: "performance.connection_saved",
        actorUserId: req.user?.id ?? null,
        data: { tested },
      });
      if (dataProperty !== null && dataProperty !== property) {
        await ctx.enqueue({
          siteId,
          type: SYNC_JOB,
          payload: { full: true },
          subjectType: "site",
          subjectId: siteId,
          dedupe: true,
          ...(req.user ? { createdBy: req.user.id } : {}),
        });
      }
      return connectionAnswer(siteId);
    });

    app.delete("/api/performance/connection", admin, async (req, reply) => {
      const siteId = await ctx.getSiteId();
      const { data_property: dataProperty } = await connectionAnswer(siteId);
      if (dataProperty !== null) await setDataProperty(db, siteId, dataProperty);
      if (!(await deleteConnection(db, siteId, "search_console"))) {
        return reply.code(404).send({ error: "not_found" });
      }
      await recordEvent(db, {
        siteId,
        type: "performance.connection_removed",
        actorUserId: req.user?.id ?? null,
      });
      return reply.code(204).send();
    });

    app.post("/api/performance/connection/test", admin, async (_req, reply) => {
      const siteId = await ctx.getSiteId();
      let client: SearchConsoleClient | null;
      try {
        client = await getSearchConsoleClient(ctx, siteId);
      } catch (err) {
        if (err instanceof SearchConsoleError) {
          return { ok: false, error_code: err.code, error: err.message, available_properties: [] };
        }
        throw err;
      }
      if (!client) return reply.code(409).send({ error: "not_connected" });
      const r = await client.testConnection();
      await setConnectionStatus(
        db,
        siteId,
        "search_console",
        r.ok ? { ok: true } : { ok: false, error: r.error },
      );
      return r.ok
        ? {
            ok: true,
            permission_level: r.permissionLevel,
            available_properties: r.availableProperties,
          }
        : {
            ok: false,
            error_code: r.code,
            error: r.error,
            available_properties: r.availableProperties,
          };
    });

    app.post("/api/performance/sync", admin, async (req, reply) => {
      const body = performanceSyncBodySchema.safeParse(req.body ?? {});
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const siteId = await ctx.getSiteId();
      if (!(await describeConnection({ db }, siteId, "search_console"))) {
        return reply.code(409).send({ error: "not_connected" });
      }
      const job = await ctx.enqueue({
        siteId,
        type: SYNC_JOB,
        payload: body.data.full ? { full: true } : {},
        subjectType: "site",
        subjectId: siteId,
        dedupe: true,
        ...(req.user ? { createdBy: req.user.id } : {}),
      });
      return reply.code(202).send({ job_id: job.id });
    });

    // ---- Read side ----

    app.get("/api/performance/summary", user, async () => {
      const siteId = await ctx.getSiteId();
      const connected = (await describeConnection({ db }, siteId, "search_console")) !== null;
      const dataEnd = await getDataEnd(db, siteId);
      const perf = await getPagePerformance(db, siteId, { days: 28 });
      const sum = (f: (p: PagePerformance) => number) => perf.reduce((s, p) => s + f(p), 0);
      const clicks = sum((p) => p.clicks);
      const impressions = sum((p) => p.impressions);
      const pClicks = sum((p) => p.previous.clicks);
      const pImpr = sum((p) => p.previous.impressions);
      const pos = (cur: boolean): number | null => {
        const w = perf.reduce(
          (s, p) => {
            const v = cur ? p : p.previous;
            return v.position === null
              ? s
              : { n: s.n + v.position * v.impressions, d: s.d + v.impressions };
          },
          { n: 0, d: 0 },
        );
        return w.d > 0 ? Math.round((w.n / w.d) * 100) / 100 : null;
      };
      const first = perf[0];
      const { previous, current } = first?.period ?? {};
      const covered =
        previous !== undefined &&
        current !== undefined &&
        (await missingDates(db, siteId, { start: previous.start, end: current.end })) === 0;
      return {
        connected,
        last_synced_at: await getLastSyncAt(db, siteId),
        data_end: dataEnd,
        period: first ? first.period : null,
        posts: perf.length,
        confidence: covered
          ? changeConfidence({ clicks: pClicks, impressions: pImpr }, { clicks, impressions })
          : "low",
        totals: {
          clicks,
          impressions,
          ctr: impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 10_000 : 0,
          position: pos(true),
          previous: {
            clicks: pClicks,
            impressions: pImpr,
            ctr: pImpr > 0 ? Math.round((pClicks / pImpr) * 10_000) / 10_000 : 0,
            position: pos(false),
          },
          change: {
            clicks_abs: clicks - pClicks,
            clicks_rel:
              pClicks > 0 ? Math.round(((clicks - pClicks) / pClicks) * 10_000) / 10_000 : null,
            impressions_abs: impressions - pImpr,
            impressions_rel:
              pImpr > 0 ? Math.round(((impressions - pImpr) / pImpr) * 10_000) / 10_000 : null,
          },
        },
        note: SCOPE_NOTE,
      };
    });

    app.get("/api/performance/unpublished", user, async () => ({
      articles: await getUnpublishedArticles(db, await ctx.getSiteId()),
    }));

    app.get("/api/performance/pages", user, async (req, reply) => {
      const q = pagesQuerySchema.safeParse(req.query);
      if (!q.success) return reply.code(400).send(invalidRequest(q));
      const siteId = await ctx.getSiteId();
      const days = q.data.days === 90 ? 90 : 28;
      const perf = await getPagePerformance(db, siteId, { days });
      const declining = new Set(selectDeclining(perf).map((p) => p.wp_post_id));
      const key = sortKey[q.data.sort] as (p: PagePerformance) => number | string;
      const sign = q.data.dir === "asc" ? 1 : -1;
      perf.sort((a, b) => {
        const x = key(a);
        const y = key(b);
        return (x < y ? -1 : x > y ? 1 : 0) * sign || (a.wp_post_id < b.wp_post_id ? -1 : 1);
      });
      const pageRows = perf.slice((q.data.page - 1) * PAGE_SIZE, q.data.page * PAGE_SIZE);
      const wpIds = pageRows.map((p) => p.wp_id);
      const linked = wpIds.length
        ? await db
            .select({
              id: articles.id,
              wpPostId: articles.wpPostId,
              kind: articles.kind,
              attributes: articles.attributes,
              pushedAt: articles.pushedAt,
            })
            .from(articles)
            .where(and(eq(articles.siteId, siteId), inArray(articles.wpPostId, wpIds)))
            .orderBy(asc(articles.kind), desc(articles.pushedAt))
        : [];
      const byWp = new Map<number, (typeof linked)[number]>();
      for (const a of linked)
        if (a.wpPostId !== null && !byWp.has(a.wpPostId)) byWp.set(a.wpPostId, a);
      // Bands come from the published length of all the site's pushed new articles.
      const pushedNew = await db
        .select({ id: articles.id, words: wpPosts.wordCount })
        .from(articles)
        .innerJoin(
          wpPosts,
          and(eq(wpPosts.siteId, articles.siteId), eq(wpPosts.wpId, articles.wpPostId)),
        )
        .where(
          and(
            eq(articles.siteId, siteId),
            eq(articles.kind, "new"),
            sql`${articles.pushedAt} is not null`,
          ),
        );
      const bands = lengthBands(pushedNew);
      return {
        pages: pageRows.map((p) => {
          const a = byWp.get(p.wp_id);
          const attrs = a?.attributes ?? {};
          return {
            wp_post_id: p.wp_post_id,
            title: p.title,
            url: p.url,
            published_at: p.published_at,
            article_id: a?.id ?? null,
            playbook_version:
              typeof attrs.playbook_version === "number" ||
              typeof attrs.playbook_version === "string"
                ? attrs.playbook_version
                : null,
            length_band: (a && bands.byId.get(a.id)) || null,
            clicks: p.clicks,
            impressions: p.impressions,
            ctr: p.ctr,
            position: p.position,
            previous: p.previous,
            change: p.change,
            confidence: p.confidence,
            declining: declining.has(p.wp_post_id),
            days_with_data: p.days_with_data,
          };
        }),
        total: perf.length,
        page: q.data.page,
        page_size: PAGE_SIZE,
        period: perf[0]?.period ?? null,
        last_synced_at: await getLastSyncAt(db, siteId),
        note: SCOPE_NOTE,
      };
    });

    app.get("/api/performance/pages/:wpPostId", user, async (req, reply) => {
      const p = wpPostParamsSchema.safeParse(req.params);
      const q = pagesQuerySchema.pick({ days: true }).safeParse(req.query);
      if (!p.success || !q.success) return reply.code(400).send(invalidRequest(p, q));
      const siteId = await ctx.getSiteId();
      const days = q.data.days === 90 ? 90 : 28;
      const [perf] = await getPagePerformance(db, siteId, { days, postIds: [p.data.wpPostId] });
      if (!perf) return reply.code(404).send({ error: "not_found" });
      const dataEnd = await getDataEnd(db, siteId);
      const from = dataEnd ? addDays(dataEnd, -(days * 2 - 1)) : null;
      const series = from
        ? await db
            .select({
              date: sql<string>`${searchMetrics.date}::text`,
              clicks: sql<number>`sum(${searchMetrics.clicks})::int`,
              impressions: sql<number>`sum(${searchMetrics.impressions})::int`,
              posImpr: sql<number>`sum(${searchMetrics.position} * ${searchMetrics.impressions})::float8`,
            })
            .from(searchMetrics)
            .where(
              and(
                eq(searchMetrics.siteId, siteId),
                eq(searchMetrics.wpPostId, p.data.wpPostId),
                sql`${searchMetrics.date} >= ${from}::date`,
              ),
            )
            .groupBy(searchMetrics.date)
            .orderBy(asc(searchMetrics.date))
        : [];
      return {
        page: perf,
        series: series.map((s) => ({
          date: s.date,
          clicks: s.clicks,
          impressions: s.impressions,
          ctr: s.impressions > 0 ? Math.round((s.clicks / s.impressions) * 10_000) / 10_000 : 0,
          position: s.impressions > 0 ? Math.round((s.posImpr / s.impressions) * 100) / 100 : null,
        })),
        queries: await getRankingQueries(db, siteId, p.data.wpPostId, { limit: 25 }),
        data_end: dataEnd,
        note: SCOPE_NOTE,
      };
    });

    app.get("/api/performance/pages/:wpPostId/before-after", user, async (req, reply) => {
      const p = wpPostParamsSchema.safeParse(req.params);
      const q = beforeAfterQuerySchema.safeParse(req.query);
      if (!p.success || !q.success || !isIsoDate(q.data.date)) {
        return reply.code(400).send(invalid);
      }
      const siteId = await ctx.getSiteId();
      const [post] = await db
        .select({ id: wpPosts.id })
        .from(wpPosts)
        .where(and(eq(wpPosts.siteId, siteId), eq(wpPosts.id, p.data.wpPostId)))
        .limit(1);
      if (!post) return reply.code(404).send({ error: "not_found" });
      return getBeforeAfter(db, siteId, post.id, q.data.date, q.data.window);
    });

    // ---- Experiments ----

    app.post("/api/experiments", admin, async (req, reply) => {
      const b = createExperimentBodySchema.safeParse(req.body);
      if (!b.success) return reply.code(400).send(invalidRequest(b));
      const siteId = await ctx.getSiteId();
      const row = await createExperiment(db, siteId, b.data);
      await recordEvent(db, {
        siteId,
        type: "experiment.created",
        subjectType: "experiment",
        subjectId: row.id,
        actorUserId: req.user?.id ?? null,
        data: { name: row.name, dimension: row.dimension },
      });
      return reply.code(201).send({ experiment: experimentView(row) });
    });

    app.get("/api/experiments", user, async () => ({
      experiments: (await listExperiments(db, await ctx.getSiteId())).map(experimentView),
    }));

    app.get("/api/experiments/:id/results", user, async (req, reply) => {
      const p = experimentIdParamsSchema.safeParse(req.params);
      if (!p.success) return reply.code(400).send(invalidRequest(p));
      const siteId = await ctx.getSiteId();
      const exp = await getExperiment(db, siteId, p.data.id);
      if (!exp) return reply.code(404).send({ error: "not_found" });
      // The seed comes from the id, so reloading the page gives the same interval.
      return getExperimentResults(db, siteId, exp, { seed: seedOf(exp.id) });
    });
  },

  registerJobs(ctx) {
    registerHandler(SYNC_JOB, {
      payloadSchema: syncPayloadSchema,
      handler: (job) => runSync(ctx, job),
    });
    registerHandler(PROPOSE_JOB, {
      payloadSchema: proposePayloadSchema,
      handler: (job) => runProposeRefreshes(ctx, job),
    });
  },

  schedules: [
    { key: "performance.sync", jobType: SYNC_JOB, intervalSeconds: 86_400, enabledByDefault: true },
    {
      key: "performance.propose_refreshes",
      jobType: PROPOSE_JOB,
      intervalSeconds: 604_800,
      enabledByDefault: true,
    },
  ],
};

export default mod;
