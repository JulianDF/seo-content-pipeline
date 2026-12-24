import { pushBodySchema } from "@scp/shared/articles";
import {
  wordpressConnectionInputSchema,
  wordpressMediaImportBodySchema,
  wordpressPostsQuerySchema,
  wordpressSyncBodySchema,
} from "@scp/shared/wordpress";
import { and, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  normalizeBaseUrl,
  WordPressClient,
  WordPressError,
} from "../../connectors/wordpress/client.js";
import type { Db } from "../../db/client.js";
import { articles, wpPosts } from "../../db/schema.js";
import { enqueue } from "../../jobs/queue.js";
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
import { activePushJob, lockArticle } from "../articles/edit-lock.js";
import type { AppModule } from "../types.js";
import { beforePush } from "./before-push.js";
import { pushGate } from "./gate.js";
import { MEDIA_IMPORT_JOB, mediaImportPayloadSchema, runMediaImport } from "./media-import.js";
import { approvedState, PUSH_JOB, pushPayloadSchema, runPush } from "./push.js";
import { getWordPressClient } from "./service.js";
import { forgetWordPressIds, hasWordPressIds, isSameSite, wordpressBusy } from "./site-change.js";
import { getSiteCheck, runSiteCheck } from "./site-check.js";
import { runSync, SYNC_JOB, syncPayloadSchema } from "./sync.js";

const PAGE_SIZE = 25;
const idParams = z.object({ id: z.uuid() });
const WORDPRESS_BUSY = {
  error: "wordpress_busy",
  message:
    "The WordPress address cannot change while a push, a sync or a media import is waiting or running. Try again when it has finished.",
};

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * One spelling for the SEO plugin flags in the API: `yoast`, `rank_math`, `aioseo`. Connections
 * saved earlier stored `rankMath`; it is still read.
 */
export function normalizeSeoPlugins(
  value: unknown,
): { yoast: boolean; rank_math: boolean; aioseo: boolean } | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  return {
    yoast: v.yoast === true,
    rank_math: v.rank_math === true || v.rankMath === true,
    aioseo: v.aioseo === true,
  };
}

const mod: AppModule = {
  name: "wordpress",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    async function connectionView(siteId: string) {
      const d = await describeConnection({ db }, siteId, "wordpress");
      if (!d) return null;
      const c = d.config;
      return {
        base_url: typeof c.base_url === "string" ? c.base_url : "",
        username: typeof c.username === "string" ? c.username : "",
        has_password: d.hasSecret,
        status: d.status,
        last_checked_at: d.lastCheckedAt,
        last_error: d.lastError,
        site_name: typeof c.site_name === "string" ? c.site_name : null,
        wp_version: typeof c.wp_version === "string" ? c.wp_version : null,
        seo_plugins: normalizeSeoPlugins(c.seo_plugins),
      };
    }

    app.get("/api/wordpress/connection", { preHandler: guards.requireUser }, async () => {
      return { connection: await connectionView(await ctx.getSiteId()) };
    });

    app.put(
      "/api/wordpress/connection",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const body = wordpressConnectionInputSchema.safeParse(req.body);
        const q = z
          .object({ skip_test: z.enum(["true", "false"]).optional() })
          .safeParse(req.query);
        if (!body.success || !q.success) return reply.code(400).send(invalidRequest(body, q));
        const siteId = await ctx.getSiteId();
        let baseUrl: string;
        try {
          baseUrl = normalizeBaseUrl(body.data.base_url);
        } catch (err) {
          return reply
            .code(400)
            .send({ error: "invalid_base_url", message: err instanceof Error ? err.message : "" });
        }
        // A password stored under another APP_SECRET cannot be reused, but it must not block
        // the admin from entering a new one.
        const stored = await getConnectionForUpdate(ctx, siteId, "wordpress");
        // A stored password is only reused for the same site and user. A new address or user
        // must bring its own, or the old password would be sent to a different host.
        const sameTarget =
          stored !== null &&
          typeof stored.config.base_url === "string" &&
          typeof stored.config.username === "string" &&
          sameOrigin(stored.config.base_url, baseUrl) &&
          stored.config.username === body.data.username;
        const password =
          body.data.application_password ?? (sameTarget ? (stored?.secret ?? null) : null);
        if (!password) {
          return reply.code(400).send({
            error: "password_required",
            ...(stored?.secretUnreadable
              ? {
                  message:
                    "The stored application password cannot be read (APP_SECRET changed). Enter it again.",
                }
              : {}),
          });
        }

        // Stored post and media ids belong to one WordPress site.
        const oldUrl = typeof stored?.config.base_url === "string" ? stored.config.base_url : null;
        const addressChanged =
          oldUrl !== null ? oldUrl !== baseUrl : await hasWordPressIds(db, siteId);
        if (addressChanged && (await wordpressBusy(db, siteId))) {
          return reply.code(409).send(WORDPRESS_BUSY);
        }

        let extra: Record<string, unknown> = {};
        let sameSite = false;
        let tested: Awaited<ReturnType<WordPressClient["testConnection"]>> | null = null;
        if (q.data.skip_test !== "true") {
          tested = await new WordPressClient({
            baseUrl,
            username: body.data.username,
            applicationPassword: password,
          }).testConnection();
          if (!tested.ok) {
            return reply.code(422).send({
              error:
                tested.errorCode === "missing_capabilities"
                  ? "missing_capabilities"
                  : "connection_failed",
              code: tested.errorCode,
              message: tested.error,
              missing_capabilities: tested.missingCapabilities,
            });
          }
          extra = {
            site_name: tested.siteName,
            wp_version: tested.wpVersion,
            seo_plugins: normalizeSeoPlugins(tested.seoPlugins),
            ...(tested.restRoute ? { rest_route: true } : {}),
          };
          if (addressChanged) {
            try {
              sameSite = await isSameSite(
                db,
                siteId,
                new WordPressClient({
                  baseUrl,
                  username: body.data.username,
                  applicationPassword: password,
                  restRoute: tested.restRoute,
                }),
              );
            } catch (err) {
              if (!(err instanceof WordPressError)) throw err;
              return reply
                .code(422)
                .send({ error: "connection_failed", code: err.code, message: err.message });
            }
          }
        }
        const saved = await db.transaction(async (transaction) => {
          const tx = transaction as unknown as Db;
          if (addressChanged) {
            if (await wordpressBusy(tx, siteId)) return false;
            if (!sameSite) await forgetWordPressIds(tx, siteId);
          }
          await setConnection({ db: tx, config: ctx.config }, siteId, "wordpress", {
            config: { base_url: baseUrl, username: body.data.username, ...extra },
            secret: body.data.application_password,
          });
          if (tested) await setConnectionStatus(tx, siteId, "wordpress", { ok: true });
          await recordEvent(tx, {
            siteId,
            type: "wordpress.connection_saved",
            actorUserId: req.user?.id ?? null,
            data: {
              tested: tested !== null,
              ...(addressChanged ? { address_changed: true, same_site: sameSite } : {}),
            },
          });
          if (addressChanged) {
            await enqueue(tx, {
              siteId,
              type: SYNC_JOB,
              payload: { full: true },
              subjectType: "site",
              subjectId: siteId,
              dedupe: true,
              ...(req.user ? { createdBy: req.user.id } : {}),
            });
          }
          return true;
        });
        if (!saved) return reply.code(409).send(WORDPRESS_BUSY);
        return { connection: await connectionView(siteId) };
      },
    );

    app.delete(
      "/api/wordpress/connection",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const siteId = await ctx.getSiteId();
        const removed = await deleteConnection(db, siteId, "wordpress");
        if (!removed) return reply.code(404).send({ error: "not_found" });
        await recordEvent(db, {
          siteId,
          type: "wordpress.connection_removed",
          actorUserId: req.user?.id ?? null,
        });
        return reply.code(204).send();
      },
    );

    app.post(
      "/api/wordpress/connection/test",
      { preHandler: guards.requireAdmin },
      async (_req, reply) => {
        const siteId = await ctx.getSiteId();
        const client = await getWordPressClient(ctx, siteId);
        if (!client) return reply.code(409).send({ error: "not_connected" });
        const r = await client.testConnection();
        await setConnectionStatus(
          db,
          siteId,
          "wordpress",
          r.ok ? { ok: true } : { ok: false, error: r.error ?? "Connection failed." },
        );
        return {
          ok: r.ok,
          site_name: r.siteName,
          wp_version: r.wpVersion,
          user: r.user,
          capabilities: r.capabilities,
          missing_capabilities: r.missingCapabilities,
          seo_plugins: normalizeSeoPlugins(r.seoPlugins),
          rest_route: r.restRoute,
          error: r.error,
          error_code: r.errorCode,
        };
      },
    );

    app.post("/api/wordpress/sync", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = wordpressSyncBodySchema.safeParse(req.body ?? {});
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const siteId = await ctx.getSiteId();
      if (!(await describeConnection({ db }, siteId, "wordpress"))) {
        return reply.code(409).send({ error: "not_connected" });
      }
      const job = await ctx.enqueue({
        siteId,
        type: SYNC_JOB,
        payload: body.data.full ? { full: true } : {},
        // The scheduler enqueues with this subject, so a manual and a scheduled run never overlap.
        subjectType: "site",
        subjectId: siteId,
        dedupe: true,
        ...(req.user ? { createdBy: req.user.id } : {}),
      });
      return reply.code(202).send({ job_id: job.id });
    });

    app.post(
      "/api/wordpress/media/import",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const body = wordpressMediaImportBodySchema.safeParse(req.body ?? {});
        if (!body.success) return reply.code(400).send(invalidRequest(body));
        const siteId = await ctx.getSiteId();
        if (!(await describeConnection({ db }, siteId, "wordpress"))) {
          return reply.code(409).send({ error: "not_connected" });
        }
        const job = await ctx.enqueue({
          siteId,
          type: MEDIA_IMPORT_JOB,
          payload: body.data.limit !== undefined ? { limit: body.data.limit } : {},
          subjectType: "wordpress_media",
          subjectId: siteId,
          dedupe: true,
          ...(req.user ? { createdBy: req.user.id } : {}),
        });
        return reply.code(202).send({ job_id: job.id });
      },
    );

    app.get("/api/wordpress/posts", { preHandler: guards.requireUser }, async (req, reply) => {
      const q = wordpressPostsQuerySchema.safeParse(req.query);
      if (!q.success) return reply.code(400).send(invalidRequest(q));
      const siteId = await ctx.getSiteId();
      const term = q.data.q ? `%${escapeLike(q.data.q)}%` : null;
      const where = and(
        eq(wpPosts.siteId, siteId),
        eq(wpPosts.status, "publish"),
        term
          ? or(ilike(wpPosts.title, term), ilike(wpPosts.slug, term), ilike(wpPosts.excerpt, term))
          : undefined,
      );
      const [totalRow] = await db.select({ n: count() }).from(wpPosts).where(where);
      const rows = await db
        .select()
        .from(wpPosts)
        .where(where)
        .orderBy(desc(wpPosts.publishedAt), desc(wpPosts.wpId))
        .limit(PAGE_SIZE)
        .offset((q.data.page - 1) * PAGE_SIZE);
      const [last] = await db
        .select({ at: sql<Date | null>`max(${wpPosts.syncedAt})` })
        .from(wpPosts)
        .where(eq(wpPosts.siteId, siteId));
      return {
        posts: rows.map((r) => ({
          id: r.id,
          wp_id: r.wpId,
          title: r.title,
          url: r.url,
          slug: r.slug,
          excerpt: r.excerpt,
          word_count: r.wordCount,
          categories: r.categories,
          tags: r.tags,
          published_at: r.publishedAt?.toISOString() ?? null,
          modified_at: r.modifiedAt?.toISOString() ?? null,
        })),
        total: totalRow?.n ?? 0,
        page: q.data.page,
        page_size: PAGE_SIZE,
        last_synced_at: last?.at ? new Date(last.at).toISOString() : null,
      };
    });

    app.get(
      "/api/wordpress/taxonomies",
      { preHandler: guards.requireUser },
      async (_req, reply) => {
        const client = await getWordPressClient(ctx, await ctx.getSiteId());
        if (!client) return { connected: false, categories: [], tags: [] };
        try {
          const [categories, tags] = await Promise.all([
            client.listCategories(),
            client.listTags(),
          ]);
          return { connected: true, categories, tags };
        } catch (err) {
          if (err instanceof WordPressError) {
            return reply.code(502).send({ error: "wordpress_unreachable", message: err.message });
          }
          throw err;
        }
      },
    );

    app.get("/api/wordpress/site-check", { preHandler: guards.requireUser }, async () => {
      return { check: await getSiteCheck(db, await ctx.getSiteId()) };
    });

    app.post(
      "/api/wordpress/site-check",
      { preHandler: guards.requireAdmin },
      async (_req, reply) => {
        const siteId = await ctx.getSiteId();
        if (!(await describeConnection({ db }, siteId, "wordpress"))) {
          return reply.code(409).send({ error: "not_connected" });
        }
        const check = await runSiteCheck(db, siteId);
        if (!check) {
          return reply.code(409).send({
            error: "no_posts",
            message: "No published post is known yet. Sync WordPress first.",
          });
        }
        return { check };
      },
    );

    app.get(
      "/api/articles/:id/before-push",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const siteId = await ctx.getSiteId();
        const [article] = await db
          .select()
          .from(articles)
          .where(and(eq(articles.id, params.data.id), eq(articles.siteId, siteId)))
          .limit(1);
        if (!article) return reply.code(404).send({ error: "not_found" });
        return beforePush(ctx, siteId, article);
      },
    );

    app.post("/api/articles/:id/push", { preHandler: guards.requireUser }, async (req, reply) => {
      const params = idParams.safeParse(req.params);
      if (!params.success) return reply.code(400).send(invalidRequest(params));
      const body = pushBodySchema.safeParse(req.body ?? {});
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const siteId = await ctx.getSiteId();
      const [article] = await db
        .select()
        .from(articles)
        .where(and(eq(articles.id, params.data.id), eq(articles.siteId, siteId)))
        .limit(1);
      if (!article) return reply.code(404).send({ error: "not_found" });
      if (article.status !== "review") {
        return reply.code(409).send({ error: "not_in_review", status: article.status });
      }
      if (!(await describeConnection({ db }, siteId, "wordpress"))) {
        return reply.code(409).send({ error: "not_connected" });
      }
      // One transaction under the article's row lock: an edit is either part of what is approved
      // here, or refused with `push_running` because the job exists.
      const result = await db.transaction(async (tx) => {
        const fresh = await lockArticle(tx, siteId, article.id);
        if (!fresh) return { code: 404, body: { error: "not_found" } };
        // An open push job for this article is returned as is (pushes are idempotent).
        const running = await activePushJob(tx, siteId, article.id);
        if (running) return { code: 202, body: { job_id: running.id } };
        if (fresh.status !== "review") {
          return { code: 409, body: { error: "not_in_review", status: fresh.status } };
        }
        const gate = await pushGate(tx, fresh, body.data);
        if (!gate.ok) return { code: 409, body: gate.body };
        const job = await enqueue(tx as unknown as Db, {
          siteId,
          type: PUSH_JOB,
          payload: { articleId: fresh.id, ...(await approvedState(tx, fresh)) },
          subjectType: "article",
          subjectId: fresh.id,
          dedupe: true,
          ...(req.user ? { createdBy: req.user.id } : {}),
        });
        await tx
          .update(articles)
          .set({ lastJobId: job.id })
          .where(and(eq(articles.id, fresh.id), eq(articles.siteId, siteId)));
        return { code: 202, body: { job_id: job.id } };
      });
      return reply.code(result.code).send(result.body);
    });
  },

  registerJobs(ctx) {
    registerHandler(SYNC_JOB, {
      payloadSchema: syncPayloadSchema,
      handler: (job) => runSync(ctx, job),
    });
    registerHandler(MEDIA_IMPORT_JOB, {
      payloadSchema: mediaImportPayloadSchema,
      handler: (job) => runMediaImport(ctx, job),
    });
    registerHandler(PUSH_JOB, {
      payloadSchema: pushPayloadSchema,
      handler: (job) => runPush(ctx, job),
    });
  },

  schedules: [
    {
      key: "wordpress.sync",
      jobType: SYNC_JOB,
      intervalSeconds: 86400,
      enabledByDefault: true,
    },
  ],
};

export default mod;
