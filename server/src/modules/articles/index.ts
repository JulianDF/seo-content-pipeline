import type { ArticleStatus } from "@scp/shared";
import {
  articleListQuerySchema,
  createArticleBodySchema,
  createCommentBodySchema,
  experimentTagBodySchema,
  exportQuerySchema,
  patchArticleBodySchema,
  patchBlockingBodySchema,
  patchCommentBodySchema,
  retryArticleBodySchema,
  rewriteBodySchema,
  saveContentBodySchema,
  startRefreshBodySchema,
  versionSourceLabel,
} from "@scp/shared/articles";
import { and, count, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import {
  articleComments,
  articles,
  articleVersions,
  experiments,
  jobs,
  playbookVersions,
  suggestions,
  users,
} from "../../db/schema.js";
import { enqueue, retry as retryJob } from "../../jobs/queue.js";
import { registerHandler } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import {
  replaceSection,
  sanitizeArticleHtml,
  slugifyHeading,
  splitSections,
} from "../../lib/html.js";
import { roleUsable } from "../../lib/roles.js";
import { invalidRequest } from "../../lib/validation.js";
import { getSetting } from "../../settings/store.js";
import { getArticleImages, toImageView } from "../images/service.js";
import { findRankingOverlap, loadRankingIndex } from "../performance/service.js";
import { getCurrentVersion } from "../playbook/store.js";
import { getSiteProfile, textDirection } from "../site/profile.js";
import type { AppModule, RouteContext } from "../types.js";
import { lockArticle, lockForEdit } from "./edit-lock.js";
import { frontMatter, htmlToMarkdown } from "./markdown.js";
import { measureStoredArticle } from "./measure.js";
import {
  type RefreshTarget,
  refreshOptions,
  startRefresh,
  WRITING_NOT_CONFIGURED,
} from "./refresh.js";
import { REWRITE_JOB, rewritePayloadSchema, runRewrite } from "./rewrite.js";
import {
  type ArticleRow,
  addVersion,
  articleWords,
  EDITABLE,
  getArticle,
  getCurrentVersionRow,
  getVersionByNumber,
  hasPersonEdits,
  lastEditors,
  latestJobs,
  readPlan,
  readReport,
  reconcileStuck,
  secondaryKeywordsOf,
  stringList,
  WRITE_JOB,
  WRITE_TIMEOUT_SECONDS,
} from "./service.js";
import { runWrite, writePayloadSchema } from "./writer.js";

const PAGE_SIZE = 25;
const AUTOSAVE_WINDOW_MS = 10 * 60 * 1000;
/** Statuses in which PATCH /api/articles/:id may change details. */
const DETAILS_EDITABLE: readonly ArticleStatus[] = ["queued", "outline_review", "review", "failed"];
/** Fields the measurements read. Every changed field bumps the revision, these or not. */
const MEASURED_FIELDS = new Set([
  "target_keyword",
  "secondary_keywords",
  "slug",
  "meta_title",
  "meta_description",
]);
const DRAFT_VIEW: ArticleStatus[] = ["queued", "working", "outline_review", "review", "failed"];

const notFound = { error: "not_found" } as const;
const REWRITE_WRITING_NOT_CONFIGURED =
  "Rewriting needs a model for the writing role. In Settings, choose one and add its API key.";
const REWRITE_REVIEW_NOT_CONFIGURED =
  "A rewrite of the whole article is planned by the review role, which has no usable model. In Settings, choose one and add its API key, or pick the sections to rewrite.";
const idParams = z.object({ id: z.uuid() });
const versionParams = idParams.extend({ number: z.coerce.number().int().min(1).max(1_000_000) });
const commentParams = idParams.extend({ cid: z.uuid() });
const suggestionParams = idParams.extend({ sid: z.uuid() });

type Anchor = { section_key: string; quote?: string };
function anchorOf(value: unknown): Anchor {
  const a = (value ?? {}) as { section_key?: unknown; quote?: unknown };
  return {
    section_key: typeof a.section_key === "string" ? a.section_key : "",
    ...(typeof a.quote === "string" && a.quote !== "" ? { quote: a.quote } : {}),
  };
}

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function registerRoutes(
  app: Parameters<NonNullable<AppModule["registerRoutes"]>>[0],
  ctx: RouteContext,
) {
  const { db, guards } = ctx;
  const pre = { preHandler: guards.requireUser };

  async function load(req: FastifyRequest, reply: FastifyReply) {
    const p = idParams.safeParse(req.params);
    if (!p.success) {
      await reply.code(404).send(notFound);
      return null;
    }
    const siteId = await ctx.getSiteId();
    const article = await getArticle(db, siteId, p.data.id);
    if (!article) {
      await reply.code(404).send(notFound);
      return null;
    }
    return { siteId, article };
  }

  /** Pass the transaction as `exec` when the caller holds the article's row lock. */
  async function enqueueWrite(
    siteId: string,
    articleId: string,
    userId: string | undefined,
    exec: Db = db,
  ) {
    const job = await enqueue(exec, {
      siteId,
      type: WRITE_JOB,
      payload: { articleId },
      subjectType: "article",
      subjectId: articleId,
      dedupe: true,
      timeoutSeconds: WRITE_TIMEOUT_SECONDS,
      ...(userId ? { createdBy: userId } : {}),
    });
    await exec
      .update(articles)
      .set({ lastJobId: job.id, updatedAt: new Date() })
      .where(and(eq(articles.id, articleId), eq(articles.siteId, siteId)));
    return job;
  }

  async function pendingCounts(siteId: string, ids: string[]) {
    const out = new Map<string, number>();
    if (ids.length === 0) return out;
    const rows = await db
      .select({ id: suggestions.articleId, n: count() })
      .from(suggestions)
      .where(
        and(
          eq(suggestions.siteId, siteId),
          inArray(suggestions.articleId, ids),
          eq(suggestions.status, "pending"),
        ),
      )
      .groupBy(suggestions.articleId);
    for (const r of rows) out.set(r.id, r.n);
    return out;
  }

  /** The playbook version each article was written with: id and number. */
  async function playbookVersionsOf(
    siteId: string,
    rows: readonly Pick<ArticleRow, "playbookVersionId">[],
  ): Promise<Map<string, { id: string; number: number }>> {
    const ids = [
      ...new Set(rows.flatMap((r) => (r.playbookVersionId ? [r.playbookVersionId] : []))),
    ];
    if (ids.length === 0) return new Map();
    const found = await db
      .select({ id: playbookVersions.id, number: playbookVersions.number })
      .from(playbookVersions)
      .where(and(eq(playbookVersions.siteId, siteId), inArray(playbookVersions.id, ids)));
    return new Map(found.map((v) => [v.id, v]));
  }

  async function usernames(ids: readonly (string | null)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((i): i is string => i !== null))];
    if (list.length === 0) return new Map();
    const rows = await db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(inArray(users.id, list));
    return new Map(rows.map((r) => [r.id, r.username]));
  }

  // ---- list and create ----

  app.get("/api/articles", pre, async (req, reply) => {
    const q = articleListQuerySchema.safeParse(req.query);
    if (!q.success) return reply.code(400).send(invalidRequest(q));
    const siteId = await ctx.getSiteId();
    const term = q.data.q ? `%${escapeLike(q.data.q)}%` : null;
    const statusFilter = q.data.status
      ? inArray(articles.status, q.data.status)
      : q.data.view === "drafts"
        ? inArray(articles.status, DRAFT_VIEW)
        : q.data.view === "published"
          ? eq(articles.status, "pushed")
          : ne(articles.status, "archived");
    const where = and(
      eq(articles.siteId, siteId),
      statusFilter,
      term ? or(ilike(articles.title, term), ilike(articles.targetKeyword, term)) : undefined,
    );
    const [total] = await db.select({ n: count() }).from(articles).where(where);
    const rows = await reconcileStuck(
      db,
      siteId,
      await db
        .select()
        .from(articles)
        .where(where)
        .orderBy(desc(articles.updatedAt), desc(articles.id))
        .limit(PAGE_SIZE)
        .offset((q.data.page - 1) * PAGE_SIZE),
    );
    const ids = rows.map((r) => r.id);
    const jobMap = await latestJobs(db, siteId, ids);
    const pending = await pendingCounts(siteId, ids);
    const editors = await lastEditors(db, siteId, rows);
    const versions = await playbookVersionsOf(siteId, rows);
    return {
      articles: rows.map((r) => {
        const report = readReport(r.editorialReport);
        const words = r.attributes?.word_count;
        return {
          id: r.id,
          title: r.title,
          status: r.status,
          target_keyword: r.targetKeyword,
          kind: r.kind,
          word_count: typeof words === "number" ? words : null,
          /** The AI editor's verdict, or null before the writer finished. */
          editor_verdict:
            report && (r.status === "review" || r.status === "pushed") ? report.verdict : null,
          open_comments: report?.blocking.filter((b) => b.status === "open").length ?? 0,
          pending_suggestions: pending.get(r.id) ?? 0,
          updated_at: r.updatedAt.toISOString(),
          pushed_at: iso(r.pushedAt),
          wp_post_id: r.wpPostId,
          last_edited_by: editors.get(r.id) ?? null,
          latest_job: jobMap.get(r.id) ?? null,
          playbook_version: r.playbookVersionId
            ? (versions.get(r.playbookVersionId) ?? null)
            : null,
        };
      }),
      total: total?.n ?? 0,
      page: q.data.page,
      page_size: PAGE_SIZE,
    };
  });

  app.post("/api/articles", pre, async (req, reply) => {
    const b = createArticleBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    const siteId = await ctx.getSiteId();
    if (!(await roleUsable(ctx, siteId, "writing"))) {
      return reply.code(409).send(WRITING_NOT_CONFIGURED);
    }
    // The same detection as for an idea of one's own: never a silent second article.
    if (b.data.target_keyword && !b.data.allow_overlap) {
      const overlap = findRankingOverlap(await loadRankingIndex(db, siteId), b.data.target_keyword);
      if (overlap) return reply.code(409).send({ error: "keyword_ranks", overlap });
    }
    const profile = await getSiteProfile(db, siteId);
    const pv = await getCurrentVersion(db, siteId);
    const writer = await getSetting(db, siteId, "writer_settings");
    const { row, job } = await db.transaction(async (tx) => {
      const exec = tx as unknown as Db;
      const [row] = await tx
        .insert(articles)
        .values({
          siteId,
          kind: "new",
          title: b.data.title,
          targetKeyword: b.data.target_keyword ?? "",
          // An article's own language wins; null or left out means the site's.
          language: b.data.language ?? profile.language,
          playbookVersionId: pv.id,
          attributes: {
            target_word_count: b.data.target_words ?? writer.default_words,
            ...(b.data.writer_notes ? { writer_notes: b.data.writer_notes } : {}),
            ...(b.data.angle ? { brief_angle: b.data.angle } : {}),
            ...(b.data.language ? { language_override: b.data.language } : {}),
          },
        })
        .returning();
      if (!row) throw new Error("article insert returned no row");
      const job = await enqueueWrite(siteId, row.id, req.user?.id, exec);
      await recordEvent(tx, {
        siteId,
        type: "article.created",
        subjectType: "article",
        subjectId: row.id,
        actorUserId: req.user?.id ?? null,
        data: { source: "manual", job_id: job.id },
      });
      return { row, job };
    });
    return reply.code(202).send({ id: row.id, job_id: job.id });
  });

  // ---- one article ----

  app.get("/api/articles/:id", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const [article] = await reconcileStuck(db, l.siteId, [l.article]);
    if (!article) return reply.code(404).send(notFound);
    const current = await getCurrentVersionRow(db, article);
    const comments = await db
      .select()
      .from(articleComments)
      .where(
        and(
          eq(articleComments.siteId, l.siteId),
          eq(articleComments.articleId, article.id),
          isNull(articleComments.deletedAt),
        ),
      )
      .orderBy(articleComments.createdAt);
    const pending = await db
      .select()
      .from(suggestions)
      .where(
        and(
          eq(suggestions.siteId, l.siteId),
          eq(suggestions.articleId, article.id),
          eq(suggestions.status, "pending"),
        ),
      )
      .orderBy(suggestions.createdAt);
    const slots = (await getArticleImages(ctx, l.siteId, article.id)) ?? [];
    const featured = slots.find((s) => s.slot === "featured");
    const job = (await latestJobs(db, l.siteId, [article.id])).get(article.id) ?? null;
    const sections = current ? splitSections(current.html) : [];
    const plan = readPlan(article.plan);
    const pv = article.playbookVersionId
      ? ((await playbookVersionsOf(l.siteId, [article])).get(article.playbookVersionId) ?? null)
      : null;
    const attrs = article.attributes ?? {};
    const wordTarget = attrs.target_word_count;
    return {
      article: {
        id: article.id,
        title: article.title,
        slug: article.slug,
        status: article.status,
        kind: article.kind,
        idea_id: article.ideaId,
        refresh_post_id: article.refreshPostId,
        target_keyword: article.targetKeyword,
        excerpt: article.excerpt,
        meta_title: article.metaTitle,
        meta_description: article.metaDescription,
        attributes: article.attributes,
        wp_post_id: article.wpPostId,
        wp_url: article.wpUrl,
        wp_edit_url: article.wpEditUrl,
        pushed_at: iso(article.pushedAt),
        created_at: article.createdAt.toISOString(),
        updated_at: article.updatedAt.toISOString(),
        revision: article.revision,
        language: article.language,
        /** The article's own language when it differs from the site's setting; else null. */
        language_override:
          typeof attrs.language_override === "string" ? attrs.language_override : null,
        direction: textDirection(article.language),
        secondary_keywords: secondaryKeywordsOf(article),
        categories: stringList(attrs.categories),
        tags: stringList(attrs.tags),
        target_word_count:
          typeof wordTarget === "number" && Number.isFinite(wordTarget) ? wordTarget : null,
        playbook_version: pv,
      },
      current_version: current
        ? {
            id: current.id,
            number: current.number,
            html: current.html,
            source: current.source,
            created_at: current.createdAt.toISOString(),
          }
        : null,
      sections: sections.map((s) => ({ key: s.key, heading: s.heading, level: s.level })),
      plan: plan ?? article.plan ?? null,
      /** The AI editor's rounds, verdict, open comments and the writer's deviations. */
      editorial_report: readReport(article.editorialReport),
      /** Counts and lists computed by code from the current text. Facts, not checks. */
      measurements: await measureStoredArticle(ctx, l.siteId, article),
      comments: comments.map(commentView),
      suggestions: pending.map(suggestionView),
      images: {
        featured: featured ? toImageView(featured.image) : null,
        inline: slots
          .filter((s) => s.slot === "inline")
          .map((s) => ({
            image: toImageView(s.image),
            section_key: s.sectionKey,
            position: s.position,
          })),
      },
      latest_job: job,
    };
  });

  app.patch(
    "/api/articles/:id/experiment-tag",
    { preHandler: guards.requireAdmin },
    async (req, reply) => {
      const l = await load(req, reply);
      if (!l) return;
      const b = experimentTagBodySchema.safeParse(req.body);
      if (!b.success) return reply.code(400).send(invalidRequest(b));
      const [experiment] = await db
        .select({ id: experiments.id })
        .from(experiments)
        .where(and(eq(experiments.siteId, l.siteId), eq(experiments.id, b.data.experiment_id)))
        .limit(1);
      if (!experiment) return reply.code(404).send(notFound);
      const attributes = await db.transaction(async (tx) => {
        await tx.execute(
          sql`select id from articles where id = ${l.article.id} and site_id = ${l.siteId} for update`,
        );
        const current = await getArticle(tx, l.siteId, l.article.id);
        const attrs = current?.attributes ?? {};
        const raw = attrs.experiment;
        const tags: Record<string, unknown> =
          typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? { ...(raw as Record<string, unknown>) }
            : {};
        if (b.data.value === null) delete tags[b.data.experiment_id];
        else tags[b.data.experiment_id] = b.data.value;
        const next = { ...attrs, experiment: tags };
        await tx
          .update(articles)
          .set({ attributes: next, updatedAt: new Date() })
          .where(and(eq(articles.id, l.article.id), eq(articles.siteId, l.siteId)));
        return next;
      });
      await recordEvent(db, {
        siteId: l.siteId,
        type: "article.experiment_tagged",
        subjectType: "article",
        subjectId: l.article.id,
        actorUserId: req.user?.id ?? null,
        data: { experiment_id: b.data.experiment_id, value: b.data.value },
      });
      return { id: l.article.id, attributes };
    },
  );

  // ---- details other than the text ----

  app.patch("/api/articles/:id", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const b = patchArticleBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    const { siteId } = l;
    const userId = req.user?.id ?? null;
    const result = await db.transaction(async (tx) => {
      const lock = await lockForEdit(tx, siteId, l.article.id, DETAILS_EDITABLE);
      if (!lock.ok) return { kind: "refused" as const, lock };
      const fresh = lock.article;
      if (b.data.base_revision !== undefined && b.data.base_revision !== fresh.revision) {
        return { kind: "stale" as const, article: fresh };
      }
      const attrs: Record<string, unknown> = { ...(fresh.attributes ?? {}) };
      const columns: Partial<typeof articles.$inferInsert> = {};
      const changes: { field: string; before: unknown; after: unknown }[] = [];
      const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
      const column = (
        field: "target_keyword" | "slug" | "meta_title" | "meta_description",
        key: "targetKeyword" | "slug" | "metaTitle" | "metaDescription",
        value: string | undefined,
      ) => {
        if (value === undefined) return;
        const next = field === "slug" && value !== "" ? slugifyHeading(value) : value;
        if (fresh[key] === next) return;
        changes.push({ field, before: fresh[key], after: next });
        columns[key] = next;
      };
      column("target_keyword", "targetKeyword", b.data.target_keyword);
      column("slug", "slug", b.data.slug);
      column("meta_title", "metaTitle", b.data.meta_title);
      column("meta_description", "metaDescription", b.data.meta_description);
      const attr = (field: string, value: unknown) => {
        if (value === undefined) return;
        const before = attrs[field] ?? null;
        if (same(before, value)) return;
        changes.push({ field, before, after: value });
        if (value === null) delete attrs[field];
        else attrs[field] = value;
      };
      const dedupe = (xs: string[] | undefined) =>
        xs === undefined
          ? undefined
          : xs.filter((x, i) => xs.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i);
      attr("secondary_keywords", dedupe(b.data.secondary_keywords));
      attr("categories", dedupe(b.data.categories));
      attr("tags", dedupe(b.data.tags));
      attr("target_word_count", b.data.target_word_count);
      if (changes.length === 0) return { kind: "unchanged" as const, article: fresh };
      const [saved] = await tx
        .update(articles)
        .set({
          ...columns,
          attributes: attrs,
          revision: sql`${articles.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(articles.id, fresh.id), eq(articles.siteId, siteId)))
        .returning();
      if (!saved) throw new Error("article update returned no row");
      for (const c of changes) {
        await recordEvent(tx as unknown as typeof db, {
          siteId,
          type: "article.details_changed",
          subjectType: "article",
          subjectId: fresh.id,
          actorUserId: userId,
          data: {
            ...c,
            revision: saved.revision,
            affects_measurements: MEASURED_FIELDS.has(c.field),
          },
        });
      }
      return { kind: "saved" as const, article: saved, changed: changes.map((c) => c.field) };
    });
    if (result.kind === "refused") {
      const { code, body } = result.lock;
      return reply
        .code(code)
        .send(body.status === "working" ? { ...body, error: "job_running" } : body);
    }
    if (result.kind === "stale") {
      return reply.code(409).send({
        error: "stale_version",
        current_revision: result.article.revision,
        current_version_id: result.article.currentVersionId,
      });
    }
    const a = result.article;
    const attrs = a.attributes ?? {};
    return {
      article: {
        id: a.id,
        target_keyword: a.targetKeyword,
        secondary_keywords: secondaryKeywordsOf(a),
        slug: a.slug,
        meta_title: a.metaTitle,
        meta_description: a.metaDescription,
        categories: stringList(attrs.categories),
        tags: stringList(attrs.tags),
        target_word_count:
          typeof attrs.target_word_count === "number" ? attrs.target_word_count : null,
        revision: a.revision,
      },
      changed: result.kind === "saved" ? result.changed : [],
      revision: a.revision,
    };
  });

  // ---- refresh a published post ----

  // Both ways in (a pushed article, or any synced post) share one dialog and one implementation.
  const refreshRoutes = [
    { url: "/api/articles/:id/refresh", param: "id", by: "article" },
    { url: "/api/posts/:wpPostId/refresh", param: "wpPostId", by: "post" },
  ] as const;
  for (const route of refreshRoutes) {
    const targetOf = (params: unknown): RefreshTarget | null => {
      const id = z.uuid().safeParse((params as Record<string, unknown>)[route.param]);
      return id.success ? { by: route.by, id: id.data } : null;
    };

    app.get(route.url, pre, async (req, reply) => {
      const target = targetOf(req.params);
      const options = target && (await refreshOptions(ctx, await ctx.getSiteId(), target));
      return options ?? reply.code(404).send(notFound);
    });

    app.post(route.url, pre, async (req, reply) => {
      const b = startRefreshBodySchema.safeParse(req.body ?? {});
      if (!b.success) return reply.code(400).send(invalidRequest(b));
      const target = targetOf(req.params);
      if (!target) return reply.code(404).send(notFound);
      const result = await startRefresh(ctx, await ctx.getSiteId(), target, b.data, {
        enqueueWrite,
        userId: req.user?.id,
      });
      return reply.code(result.statusCode).send(result.body);
    });
  }

  // ---- content ----

  app.put("/api/articles/:id/content", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const b = saveContentBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    const { siteId } = l;
    const userId = req.user?.id ?? null;
    const result = await db.transaction(async (tx) => {
      // Lock the row so two saves cannot both pass the stale check.
      const lock = await lockForEdit(tx, siteId, l.article.id, EDITABLE);
      if (!lock.ok) return { refused: true as const, code: lock.code, body: lock.body };
      const { article } = lock;
      if (article.revision !== b.data.base_revision) {
        return {
          refused: true as const,
          code: 409,
          body: {
            error: "stale_version",
            current_revision: article.revision,
            current_version_id: article.currentVersionId,
          },
        };
      }
      const current = await getCurrentVersionRow(tx, article);
      let versionId = current?.id ?? null;
      let versionNumber = current?.number ?? null;
      let created = false;
      if (b.data.html !== undefined) {
        const html = sanitizeArticleHtml(b.data.html);
        if (!current || current.html !== html) {
          const recent =
            !b.data.force_new_version &&
            current &&
            current.source === "human_edit" &&
            userId !== null &&
            current.createdBy === userId &&
            Date.now() - current.createdAt.getTime() < AUTOSAVE_WINDOW_MS;
          const wordsAfter = articleWords(article, html);
          if (recent && current) {
            await tx
              .update(articleVersions)
              .set({ html })
              .where(eq(articleVersions.id, current.id));
            // A merged save keeps one version, so it updates the one event instead of adding more.
            const merged = await tx.execute(
              sql`update events set data = data
                    || jsonb_build_object(
                         'saves', coalesce((data->>'saves')::int, 1) + 1,
                         'words_after', ${wordsAfter}::int,
                         'last_edited_at', ${new Date().toISOString()}::text)
                  where id = (
                    select id from events
                    where site_id = ${siteId} and type = 'article.edited'
                      and subject_type = 'article' and subject_id = ${article.id}
                      and (data->>'to_version')::int = ${current.number}
                    order by created_at desc limit 1)`,
            );
            if ((merged.rowCount ?? 0) === 0) {
              await recordEvent(tx as unknown as typeof db, {
                siteId,
                type: "article.edited",
                subjectType: "article",
                subjectId: article.id,
                actorUserId: userId,
                data: {
                  from_version: current.number,
                  to_version: current.number,
                  words_before: articleWords(article, current.html),
                  words_after: wordsAfter,
                  saves: 1,
                },
              });
            }
          } else {
            const v = await addVersion(tx, {
              siteId,
              articleId: article.id,
              html,
              source: "human_edit",
              createdBy: userId,
            });
            versionId = v.id;
            versionNumber = v.number;
            created = true;
            await recordEvent(tx as unknown as typeof db, {
              siteId,
              type: "article.edited",
              subjectType: "article",
              subjectId: article.id,
              actorUserId: userId,
              data: {
                from_version: current?.number ?? null,
                to_version: v.number,
                words_before: current ? articleWords(article, current.html) : 0,
                words_after: wordsAfter,
                saves: 1,
              },
            });
          }
        }
      }
      const fields: Partial<typeof articles.$inferInsert> = {};
      if (b.data.title !== undefined) fields.title = b.data.title;
      if (b.data.excerpt !== undefined) fields.excerpt = b.data.excerpt;
      if (b.data.meta_title !== undefined) fields.metaTitle = b.data.meta_title;
      if (b.data.meta_description !== undefined) fields.metaDescription = b.data.meta_description;
      if (b.data.slug !== undefined) fields.slug = b.data.slug ? slugifyHeading(b.data.slug) : "";
      // A new version already bumped the revision (addVersion). Every other save bumps it here.
      const [saved] = await tx
        .update(articles)
        .set({
          ...fields,
          ...(created ? {} : { revision: sql`${articles.revision} + 1` }),
          updatedAt: new Date(),
        })
        .where(and(eq(articles.id, article.id), eq(articles.siteId, siteId)))
        .returning({ revision: articles.revision });
      return {
        refused: false as const,
        versionId,
        versionNumber,
        created,
        revision: saved?.revision ?? article.revision + 1,
      };
    });
    if (result.refused) return reply.code(result.code).send(result.body);
    return {
      current_version_id: result.versionId,
      version_number: result.versionNumber,
      created_version: result.created,
      revision: result.revision,
    };
  });

  // ---- versions ----

  app.get("/api/articles/:id/versions", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const rows = await db
      .select()
      .from(articleVersions)
      .where(and(eq(articleVersions.siteId, l.siteId), eq(articleVersions.articleId, l.article.id)))
      .orderBy(desc(articleVersions.number));
    const names = await usernames(rows.map((v) => v.createdBy));
    return {
      current_version_id: l.article.currentVersionId,
      versions: rows.map((v) => ({
        id: v.id,
        number: v.number,
        source: v.source,
        source_label: versionSourceLabel(v.source),
        note: v.note,
        author: v.createdBy,
        author_username: v.createdBy ? (names.get(v.createdBy) ?? null) : null,
        created_at: v.createdAt.toISOString(),
        word_count: articleWords(l.article, v.html),
      })),
    };
  });

  app.get("/api/articles/:id/versions/:number", pre, async (req, reply) => {
    const p = versionParams.safeParse(req.params);
    if (!p.success) return reply.code(404).send(notFound);
    const l = await load(req, reply);
    if (!l) return;
    const v = await getVersionByNumber(db, l.siteId, l.article.id, p.data.number);
    if (!v) return reply.code(404).send(notFound);
    const names = await usernames([v.createdBy]);
    return {
      id: v.id,
      number: v.number,
      source: v.source,
      source_label: versionSourceLabel(v.source),
      note: v.note,
      author: v.createdBy,
      author_username: v.createdBy ? (names.get(v.createdBy) ?? null) : null,
      created_at: v.createdAt.toISOString(),
      html: v.html,
      word_count: articleWords(l.article, v.html),
    };
  });

  app.post("/api/articles/:id/versions/:number/restore", pre, async (req, reply) => {
    const p = versionParams.safeParse(req.params);
    if (!p.success) return reply.code(404).send(notFound);
    const l = await load(req, reply);
    if (!l) return;
    const v = await getVersionByNumber(db, l.siteId, l.article.id, p.data.number);
    if (!v) return reply.code(404).send(notFound);
    const result = await db.transaction(async (tx) => {
      const lock = await lockForEdit(tx, l.siteId, l.article.id, EDITABLE);
      if (!lock.ok) return lock;
      const created = await addVersion(tx, {
        siteId: l.siteId,
        articleId: l.article.id,
        html: sanitizeArticleHtml(v.html),
        source: "restore",
        note: `Restored version ${v.number}`,
        createdBy: req.user?.id ?? null,
      });
      await recordEvent(tx as unknown as Db, {
        siteId: l.siteId,
        type: "version.restored",
        subjectType: "article",
        subjectId: l.article.id,
        actorUserId: req.user?.id ?? null,
        data: { from_version: v.number, to_version: created.number },
      });
      return { ok: true as const, created };
    });
    if (!result.ok) return reply.code(result.code).send(result.body);
    return {
      current_version_id: result.created.id,
      version_number: result.created.number,
    };
  });

  // ---- comments ----

  app.post("/api/articles/:id/comments", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const b = createCommentBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    const current = await getCurrentVersionRow(db, l.article);
    if (!current) return reply.code(409).send({ error: "no_content" });
    if (!splitSections(current.html).some((s) => s.key === b.data.section_key)) {
      return reply.code(400).send({ error: "unknown_section" });
    }
    const [row] = await db
      .insert(articleComments)
      .values({
        siteId: l.siteId,
        articleId: l.article.id,
        versionId: current.id,
        anchor: {
          section_key: b.data.section_key,
          ...(b.data.quote ? { quote: b.data.quote } : {}),
        },
        body: b.data.body,
        createdBy: req.user?.id ?? null,
      })
      .returning();
    if (!row) throw new Error("comment insert returned no row");
    await recordEvent(db, {
      siteId: l.siteId,
      type: "comment.created",
      subjectType: "article",
      subjectId: l.article.id,
      actorUserId: req.user?.id ?? null,
      data: { comment_id: row.id, section_key: b.data.section_key, body: b.data.body },
    });
    return reply.code(201).send({ comment: commentView(row) });
  });

  async function loadComment(req: FastifyRequest, reply: FastifyReply) {
    const p = commentParams.safeParse(req.params);
    if (!p.success) {
      await reply.code(404).send(notFound);
      return null;
    }
    const siteId = await ctx.getSiteId();
    const [row] = await db
      .select()
      .from(articleComments)
      .where(
        and(
          eq(articleComments.siteId, siteId),
          eq(articleComments.articleId, p.data.id),
          eq(articleComments.id, p.data.cid),
          isNull(articleComments.deletedAt),
        ),
      )
      .limit(1);
    if (!row) {
      await reply.code(404).send(notFound);
      return null;
    }
    return { siteId, row };
  }

  app.patch("/api/articles/:id/comments/:cid", pre, async (req, reply) => {
    const c = await loadComment(req, reply);
    if (!c) return;
    const b = patchCommentBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    if (
      b.data.body !== undefined &&
      c.row.createdBy !== req.user?.id &&
      req.user?.role !== "admin"
    ) {
      return reply.code(403).send({ error: "forbidden" });
    }
    const [row] = await db
      .update(articleComments)
      .set({
        ...(b.data.body !== undefined ? { body: b.data.body } : {}),
        ...(b.data.status !== undefined ? { status: b.data.status } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(articleComments.id, c.row.id),
          eq(articleComments.siteId, c.siteId),
          isNull(articleComments.deletedAt),
        ),
      )
      .returning();
    if (row && b.data.body !== undefined && b.data.body !== c.row.body) {
      // The old text is learning data: keep it in the audit log.
      await recordEvent(db, {
        siteId: c.siteId,
        type: "comment.edited",
        subjectType: "article",
        subjectId: c.row.articleId,
        actorUserId: req.user?.id ?? null,
        data: {
          comment_id: c.row.id,
          section_key: anchorOf(c.row.anchor).section_key,
          before: c.row.body,
          after: b.data.body,
        },
      });
    }
    return { comment: row ? commentView(row) : null };
  });

  app.delete("/api/articles/:id/comments/:cid", pre, async (req, reply) => {
    const c = await loadComment(req, reply);
    if (!c) return;
    if (c.row.createdBy !== req.user?.id && req.user?.role !== "admin") {
      return reply.code(403).send({ error: "forbidden" });
    }
    // Soft delete: the comment and its text stay for the learning loops, the API hides them.
    const now = new Date();
    await db
      .update(articleComments)
      .set({ deletedAt: now, status: "dismissed", updatedAt: now })
      .where(and(eq(articleComments.id, c.row.id), eq(articleComments.siteId, c.siteId)));
    await recordEvent(db, {
      siteId: c.siteId,
      type: "comment.deleted",
      subjectType: "article",
      subjectId: c.row.articleId,
      actorUserId: req.user?.id ?? null,
      data: {
        comment_id: c.row.id,
        section_key: anchorOf(c.row.anchor).section_key,
        body: c.row.body,
        previous_status: c.row.status,
      },
    });
    return reply.code(204).send();
  });

  // ---- the editor's open points ----

  app.patch("/api/articles/:id/blocking", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const b = patchBlockingBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    const { siteId } = l;
    const { index, status } = b.data;
    const mine = and(eq(articles.id, l.article.id), eq(articles.siteId, siteId));
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select id from articles where id = ${l.article.id} and site_id = ${siteId} for update`,
      );
      const fresh = await getArticle(tx, siteId, l.article.id);
      if (!fresh) return { error: "not_found" as const };
      if (!EDITABLE.includes(fresh.status)) return { error: "not_editable" as const };
      const report = readReport(fresh.editorialReport);
      const point = report?.blocking[index];
      if (
        !report ||
        !point ||
        report.generated_at !== b.data.generated_at ||
        point.id !== b.data.id ||
        point.problem !== b.data.problem ||
        point.quote !== b.data.quote ||
        point.status === "revised"
      ) {
        return { error: "point_changed" as const };
      }
      if (point.status === status) return { changed: false };
      // Only this one field of the stored report changes. The oldest reports name the list
      // `unresolved_comments`.
      const stored = structuredClone(fresh.editorialReport) as Record<string, unknown>;
      const key = Array.isArray(stored.rounds) ? "unresolved_comments" : "blocking";
      const list = stored[key] as Record<string, unknown>[];
      list[index] = { ...list[index], status };
      await tx.update(articles).set({ editorialReport: stored }).where(mine);
      await recordEvent(tx as unknown as typeof db, {
        siteId,
        type: status === "handled" ? "article.point_handled" : "article.point_reopened",
        subjectType: "article",
        subjectId: fresh.id,
        actorUserId: req.user?.id ?? null,
        data: { index, point_id: point.id, kind: point.kind },
      });
      return { changed: true };
    });
    if (result.error === "not_found") return reply.code(404).send(notFound);
    if (result.error) return reply.code(409).send({ error: result.error });
    return { status };
  });

  // ---- rewrite and suggestions ----

  app.post("/api/articles/:id/rewrite", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const b = rewriteBodySchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    if (!EDITABLE.includes(l.article.status)) {
      return reply.code(409).send({ error: "not_editable", status: l.article.status });
    }
    const current = await getCurrentVersionRow(db, l.article);
    if (!current) return reply.code(409).send({ error: "no_content" });
    const keys = new Set(splitSections(current.html).map((s) => s.key));
    const targets: {
      sectionKey: string;
      quote?: string;
      instruction: string;
      commentId?: string;
    }[] = [];
    for (const t of b.data.targets ?? []) {
      if (!keys.has(t.section_key)) {
        return reply.code(400).send({ error: "unknown_section", section_key: t.section_key });
      }
      targets.push({
        sectionKey: t.section_key,
        instruction: t.instruction,
        ...(t.quote ? { quote: t.quote } : {}),
      });
    }
    if (b.data.comment_ids && b.data.comment_ids.length > 0) {
      const rows = await db
        .select()
        .from(articleComments)
        .where(
          and(
            eq(articleComments.siteId, l.siteId),
            eq(articleComments.articleId, l.article.id),
            inArray(articleComments.id, b.data.comment_ids),
            isNull(articleComments.deletedAt),
          ),
        );
      if (rows.length !== new Set(b.data.comment_ids).size) {
        return reply.code(404).send({ error: "comment_not_found" });
      }
      const missing = rows.filter((r) => !keys.has(anchorOf(r.anchor).section_key));
      if (missing.length > 0) {
        return reply
          .code(409)
          .send({ error: "section_missing", comment_ids: missing.map((m) => m.id) });
      }
      for (const r of rows) {
        const a = anchorOf(r.anchor);
        targets.push({
          sectionKey: a.section_key,
          instruction: r.body,
          commentId: r.id,
          ...(a.quote ? { quote: a.quote } : {}),
        });
      }
    }
    const running = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.siteId, l.siteId),
          eq(jobs.type, REWRITE_JOB),
          eq(jobs.subjectType, "article"),
          eq(jobs.subjectId, l.article.id),
          inArray(jobs.status, ["queued", "running"]),
        ),
      )
      .limit(1);
    if (running[0]) {
      return reply.code(409).send({ error: "rewrite_in_progress", job_id: running[0].id });
    }
    // Refuse up front when a role the rewrite needs cannot run, instead of failing in the job.
    if (!(await roleUsable(ctx, l.siteId, "writing"))) {
      return reply.code(409).send({
        error: "writing_not_configured",
        role: "writing",
        message: REWRITE_WRITING_NOT_CONFIGURED,
      });
    }
    if (targets.length === 0 && !(await roleUsable(ctx, l.siteId, "review"))) {
      return reply.code(409).send({
        error: "review_not_configured",
        role: "review",
        message: REWRITE_REVIEW_NOT_CONFIGURED,
      });
    }
    const payload = {
      articleId: l.article.id,
      baseVersionId: current.id,
      targets,
      ...(b.data.general_instruction ? { generalInstruction: b.data.general_instruction } : {}),
    };
    const job = await ctx.enqueue({
      siteId: l.siteId,
      type: REWRITE_JOB,
      payload,
      subjectType: "article",
      subjectId: l.article.id,
      dedupe: true,
      ...(req.user ? { createdBy: req.user.id } : {}),
    });
    await recordEvent(db, {
      siteId: l.siteId,
      type: "rewrite.requested",
      subjectType: "article",
      subjectId: l.article.id,
      actorUserId: req.user?.id ?? null,
      data: {
        job_id: job.id,
        version_id: current.id,
        section_keys: targets.map((t) => t.sectionKey),
        comment_ids: b.data.comment_ids ?? [],
        general: b.data.general_instruction !== undefined,
      },
    });
    return reply.code(202).send({ job_id: job.id, job: { id: job.id, status: job.status } });
  });

  async function loadSuggestion(req: FastifyRequest, reply: FastifyReply) {
    const p = suggestionParams.safeParse(req.params);
    if (!p.success) {
      await reply.code(404).send(notFound);
      return null;
    }
    const l = await load(req, reply);
    if (!l) return null;
    const [row] = await db
      .select()
      .from(suggestions)
      .where(
        and(
          eq(suggestions.siteId, l.siteId),
          eq(suggestions.articleId, l.article.id),
          eq(suggestions.id, p.data.sid),
        ),
      )
      .limit(1);
    if (!row) {
      await reply.code(404).send(notFound);
      return null;
    }
    if (row.status !== "pending") {
      await reply.code(409).send({ error: "already_decided", status: row.status });
      return null;
    }
    return { ...l, suggestion: row };
  }

  type SuggestionRow = typeof suggestions.$inferSelect;

  /**
   * Applies the pending suggestions of an article (or the one given) whose section is unchanged
   * since they were made. One new version.
   */
  async function applySuggestions(
    siteId: string,
    articleId: string,
    userId: string | null,
    only?: string,
  ) {
    return db.transaction(async (tx) => {
      const lock = await lockForEdit(tx, siteId, articleId, EDITABLE);
      if (!lock.ok) return lock;
      const { article } = lock;
      // Locked and read again: another person may have decided them since the page was loaded.
      const list = await tx
        .select()
        .from(suggestions)
        .where(
          and(
            eq(suggestions.siteId, siteId),
            eq(suggestions.articleId, articleId),
            eq(suggestions.status, "pending"),
            only ? eq(suggestions.id, only) : undefined,
          ),
        )
        .orderBy(suggestions.createdAt)
        .for("update");
      if (only && list.length === 0) {
        return { ok: false as const, code: 409, body: { error: "already_decided" } };
      }
      const none = { ok: true as const, applied: [], version: null, appliedRows: [] };
      const current = await getCurrentVersionRow(tx, article);
      if (!current) return { ...none, conflicts: list.map((s) => s.id) };
      let html = current.html;
      const applied: SuggestionRow[] = [];
      const conflicts: string[] = [];
      for (const s of list) {
        const section = splitSections(html).find((x) => x.key === s.sectionKey);
        if (!section || section.html !== s.originalHtml) {
          conflicts.push(s.id);
          continue;
        }
        html = replaceSection(html, s.sectionKey, sanitizeArticleHtml(s.proposedHtml));
        applied.push(s);
      }
      if (applied.length === 0) return { ...none, conflicts };
      const version = await addVersion(tx, {
        siteId,
        articleId: article.id,
        html: sanitizeArticleHtml(html),
        source: "ai_rewrite",
        note:
          applied.length === 1
            ? (applied[0]?.summary ?? "")
            : applied.map((a) => a.summary).join(" "),
        createdBy: userId,
      });
      const now = new Date();
      await tx
        .update(suggestions)
        .set({ status: "accepted", decidedAt: now, decidedBy: userId })
        .where(
          inArray(
            suggestions.id,
            applied.map((a) => a.id),
          ),
        );
      const commentIds = applied.map((a) => a.commentId).filter((c): c is string => c !== null);
      if (commentIds.length > 0) {
        await tx
          .update(articleComments)
          .set({ status: "applied", updatedAt: now })
          .where(and(eq(articleComments.siteId, siteId), inArray(articleComments.id, commentIds)));
      }
      return {
        ok: true as const,
        applied: applied.map((a) => a.id),
        conflicts,
        version,
        appliedRows: applied,
      };
    });
  }

  async function recordDecision(
    siteId: string,
    articleId: string,
    s: SuggestionRow,
    type: "suggestion.accepted" | "suggestion.rejected",
    userId: string | null,
  ) {
    await recordEvent(db, {
      siteId,
      type,
      subjectType: "article",
      subjectId: articleId,
      actorUserId: userId,
      data: {
        suggestion_id: s.id,
        section_key: s.sectionKey,
        summary: s.summary,
        instruction: s.instruction,
        comment_id: s.commentId,
      },
    });
  }

  app.post("/api/articles/:id/suggestions/:sid/accept", pre, async (req, reply) => {
    const s = await loadSuggestion(req, reply);
    if (!s) return;
    const userId = req.user?.id ?? null;
    const r = await applySuggestions(s.siteId, s.article.id, userId, s.suggestion.id);
    if (!r.ok) return reply.code(r.code).send(r.body);
    if (!r.version) return reply.code(409).send({ error: "section_changed" });
    await recordDecision(s.siteId, s.article.id, s.suggestion, "suggestion.accepted", userId);
    return { current_version_id: r.version.id, version_number: r.version.number };
  });

  app.post("/api/articles/:id/suggestions/:sid/reject", pre, async (req, reply) => {
    const s = await loadSuggestion(req, reply);
    if (!s) return;
    const userId = req.user?.id ?? null;
    const rejected = await db
      .update(suggestions)
      .set({ status: "rejected", decidedAt: new Date(), decidedBy: userId })
      .where(
        and(
          eq(suggestions.id, s.suggestion.id),
          eq(suggestions.siteId, s.siteId),
          eq(suggestions.status, "pending"),
        ),
      )
      .returning({ id: suggestions.id });
    if (rejected.length === 0) return reply.code(409).send({ error: "already_decided" });
    await recordDecision(s.siteId, s.article.id, s.suggestion, "suggestion.rejected", userId);
    return { ok: true };
  });

  app.post("/api/articles/:id/suggestions/accept-all", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const userId = req.user?.id ?? null;
    const r = await applySuggestions(l.siteId, l.article.id, userId);
    if (!r.ok) return reply.code(r.code).send(r.body);
    for (const s of r.appliedRows) {
      await recordDecision(l.siteId, l.article.id, s, "suggestion.accepted", userId);
    }
    return {
      applied: r.applied,
      conflicts: r.conflicts,
      current_version_id: r.version?.id ?? l.article.currentVersionId,
      version_number: r.version?.number ?? null,
    };
  });

  // ---- measurements, retry, archive ----

  app.post("/api/articles/:id/measurements", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const measurements = await measureStoredArticle(ctx, l.siteId, l.article);
    if (!measurements) return reply.code(409).send({ error: "no_content" });
    return { measurements };
  });

  app.post("/api/articles/:id/retry", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const b = retryArticleBodySchema.safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send(invalidRequest(b));
    const { siteId } = l;
    await reconcileStuck(db, siteId, [l.article]);
    const result = await db.transaction(async (tx) => {
      const exec = tx as unknown as Db;
      const article = await lockArticle(tx, siteId, l.article.id);
      if (!article) return { ok: false as const, code: 404, body: notFound };
      // outline_review: an article paused by the planning step, which no longer exists.
      if (article.status !== "failed" && article.status !== "outline_review") {
        return {
          ok: false as const,
          code: 409,
          body: { error: "not_failed", status: article.status },
        };
      }
      const edited = await hasPersonEdits(tx, article);
      if (edited && !b.data.replace_edits) {
        return { ok: false as const, code: 409, body: { error: "has_edits" } };
      }
      const [last] = await tx
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.siteId, siteId),
            eq(jobs.type, WRITE_JOB),
            eq(jobs.subjectType, "article"),
            eq(jobs.subjectId, article.id),
          ),
        )
        .orderBy(desc(jobs.createdAt))
        .limit(1);
      const report = readReport(article.editorialReport);
      if (report) delete report.error;
      const mine = and(eq(articles.id, article.id), eq(articles.siteId, siteId));
      await tx
        .update(articles)
        .set({ status: "queued", editorialReport: report, updatedAt: new Date() })
        .where(mine);
      // The same job again keeps its finished steps, so finished work is not paid for twice.
      const retried = last ? await retryJob(exec, last.id) : null;
      const again = retried?.ok ? retried.job : null;
      const job = again ?? (await enqueueWrite(siteId, article.id, req.user?.id, exec));
      if (again) await tx.update(articles).set({ lastJobId: again.id }).where(mine);
      await recordEvent(exec, {
        siteId,
        type: "article.retried",
        subjectType: "article",
        subjectId: article.id,
        actorUserId: req.user?.id ?? null,
        data: {
          job_id: job.id,
          resumed_job: again !== null,
          // The text stays in the version history. These fields have none, so they are kept here.
          ...(edited
            ? {
                replaced_edits: {
                  version_id: article.currentVersionId,
                  slug: article.slug,
                  excerpt: article.excerpt,
                  meta_title: article.metaTitle,
                  meta_description: article.metaDescription,
                },
              }
            : {}),
        },
      });
      return { ok: true as const, jobId: job.id, resumed: again !== null };
    });
    if (!result.ok) return reply.code(result.code).send(result.body);
    return reply.code(202).send({ job_id: result.jobId, resumed: result.resumed });
  });

  /** A failed article that has text goes to review as it is, without running the writer again. */
  app.post("/api/articles/:id/continue", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const { siteId } = l;
    await reconcileStuck(db, siteId, [l.article]);
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select id from articles where id = ${l.article.id} and site_id = ${siteId} for update`,
      );
      const fresh = await getArticle(tx, siteId, l.article.id);
      if (!fresh) return { error: "not_found" as const };
      if (fresh.status !== "failed") return { error: "not_failed" as const };
      if (!(await getCurrentVersionRow(tx, fresh))) return { error: "no_content" as const };
      const [active] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.siteId, siteId),
            eq(jobs.subjectType, "article"),
            eq(jobs.subjectId, fresh.id),
            inArray(jobs.type, [WRITE_JOB, REWRITE_JOB]),
            inArray(jobs.status, ["queued", "running"]),
          ),
        )
        .limit(1);
      if (active) return { error: "job_running" as const };
      // The failure is over: drop its message and keep the rest of the stored report.
      let report = fresh.editorialReport;
      if (report && typeof report === "object") {
        const { error: _error, ...rest } = report as Record<string, unknown>;
        report = rest;
      }
      await tx
        .update(articles)
        .set({ status: "review", editorialReport: report, updatedAt: new Date() })
        .where(and(eq(articles.id, fresh.id), eq(articles.siteId, siteId)));
      await recordEvent(tx as unknown as typeof db, {
        siteId,
        type: "article.continued",
        subjectType: "article",
        subjectId: fresh.id,
        actorUserId: req.user?.id ?? null,
        data: { from_status: "failed", version_id: fresh.currentVersionId },
      });
      return {};
    });
    if (result.error === "not_found") return reply.code(404).send(notFound);
    if (result.error) return reply.code(409).send({ error: result.error });
    return { status: "review" };
  });

  app.post("/api/articles/:id/archive", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const { siteId } = l;
    const refused = await db.transaction(async (tx) => {
      const lock = await lockForEdit(tx, siteId, l.article.id);
      if (!lock.ok) return lock;
      const { article } = lock;
      if (article.status === "queued" || article.status === "working") {
        return { code: 409, body: { error: "job_running", status: article.status } };
      }
      if (article.status === "archived") return null;
      await tx
        .update(articles)
        .set({ status: "archived", updatedAt: new Date() })
        .where(and(eq(articles.id, article.id), eq(articles.siteId, siteId)));
      await recordEvent(tx as unknown as Db, {
        siteId,
        type: "article.archived",
        subjectType: "article",
        subjectId: article.id,
        actorUserId: req.user?.id ?? null,
        data: { from_status: article.status },
      });
      return null;
    });
    if (refused) return reply.code(refused.code).send(refused.body);
    return { status: "archived" };
  });

  app.post("/api/articles/:id/unarchive", pre, async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const result = await db.transaction(async (tx) => {
      const article = await lockArticle(tx, l.siteId, l.article.id);
      if (article?.status !== "archived") return { ok: false as const, status: article?.status };
      // Not `wpPostId`: it is cleared when another WordPress site is connected.
      const status: ArticleStatus = article.pushedAt
        ? "pushed"
        : article.currentVersionId
          ? "review"
          : "failed";
      await tx
        .update(articles)
        .set({ status, updatedAt: new Date() })
        .where(and(eq(articles.id, article.id), eq(articles.siteId, l.siteId)));
      await recordEvent(tx, {
        siteId: l.siteId,
        type: "article.unarchived",
        subjectType: "article",
        subjectId: article.id,
        actorUserId: req.user?.id ?? null,
        data: { to_status: status },
      });
      return { ok: true as const, status };
    });
    if (!result.ok) {
      return reply.code(409).send({ error: "not_archived", status: result.status });
    }
    return { status: result.status };
  });

  // ---- export ----

  app.get("/api/articles/:id/export", pre, async (req, reply) => {
    const q = exportQuerySchema.safeParse(req.query);
    if (!q.success) return reply.code(400).send(invalidRequest(q));
    const l = await load(req, reply);
    if (!l) return;
    const current = await getCurrentVersionRow(db, l.article);
    if (!current) return reply.code(409).send({ error: "no_content" });
    const a = l.article;
    const dir = textDirection(a.language);
    const name = (a.slug || slugifyHeading(a.title)).replace(/[^\p{L}\p{N}-]+/gu, "-");
    const fileName = encodeURIComponent(`${name}.${q.data.format}`);
    const fields = {
      title: a.title,
      slug: a.slug,
      meta_title: a.metaTitle,
      meta_description: a.metaDescription,
      excerpt: a.excerpt,
      target_keyword: a.targetKeyword,
      language: a.language,
      direction: dir,
    };
    reply.header("content-disposition", `attachment; filename*=UTF-8''${fileName}`);
    if (q.data.format === "md") {
      reply.type("text/markdown; charset=utf-8");
      return frontMatter(fields) + htmlToMarkdown(current.html);
    }
    const esc = (s: string) =>
      s
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
    const metas = Object.entries(fields)
      .map(([k, v]) => `<meta name="scp:${k}" content="${esc(v)}">`)
      .join("\n");
    reply.type("text/html; charset=utf-8");
    return `<!DOCTYPE html>
<html lang="${esc(a.language)}" dir="${dir}">
<head>
<meta charset="utf-8">
<title>${esc(a.metaTitle || a.title)}</title>
<meta name="description" content="${esc(a.metaDescription)}">
${metas}
</head>
<body>
<article>
<h1>${esc(a.title)}</h1>
${current.html}
</article>
</body>
</html>
`;
  });
}

function commentView(c: typeof articleComments.$inferSelect) {
  const a = anchorOf(c.anchor);
  return {
    id: c.id,
    section_key: a.section_key,
    quote: a.quote ?? null,
    body: c.body,
    status: c.status,
    version_id: c.versionId,
    created_by: c.createdBy,
    created_at: c.createdAt.toISOString(),
    updated_at: c.updatedAt.toISOString(),
  };
}

function suggestionView(s: typeof suggestions.$inferSelect) {
  return {
    id: s.id,
    section_key: s.sectionKey,
    original_html: s.originalHtml,
    proposed_html: s.proposedHtml,
    summary: s.summary,
    instruction: s.instruction,
    comment_id: s.commentId,
    base_version_id: s.baseVersionId,
    status: s.status,
    created_at: s.createdAt.toISOString(),
  };
}

const mod: AppModule = {
  name: "articles",
  registerRoutes,
  registerJobs(ctx) {
    registerHandler(WRITE_JOB, {
      payloadSchema: writePayloadSchema,
      handler: (job) => runWrite(ctx, job),
    });
    registerHandler(REWRITE_JOB, {
      payloadSchema: rewritePayloadSchema,
      handler: (job) => runRewrite(ctx, job),
    });
  },
};

export default mod;
