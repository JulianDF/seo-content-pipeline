import type { RefreshOptions, StartRefreshBody } from "@scp/shared/articles";
import { ideaEvidenceSchema } from "@scp/shared/ideas";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { articles, ideas, wpPosts } from "../../db/schema.js";
import { recordEvent } from "../../lib/events.js";
import { sanitizeArticleHtml } from "../../lib/html.js";
import { roleUsable } from "../../lib/roles.js";
import { getSetting } from "../../settings/store.js";
import { ideaAttributes } from "../ideas/service.js";
import { getCurrentVersion } from "../playbook/store.js";
import { getSiteProfile } from "../site/profile.js";
import type { RouteContext } from "../types.js";
import {
  type ArticleRow,
  addVersion,
  getArticle,
  getCurrentVersionRow,
  requestedWordsOf,
  startingWords,
} from "./service.js";

/** A refresh is asked for from a pushed article, or from any synced post. */
export type RefreshTarget = { by: "article" | "post"; id: string };

export const WRITING_NOT_CONFIGURED = {
  error: "writing_not_configured",
  role: "writing",
  message: "No model is ready for writing. Choose one in Settings and add its API key.",
} as const;

/** A refresh draft in one of these is still being worked on. */
const OPEN_STATUSES = ["queued", "working", "outline_review", "review", "failed"] as const;

type Post = typeof wpPosts.$inferSelect;
type Found = {
  /** The pushed article whose text the refresh copies; null: the writer imports the post. */
  source: ArticleRow | null;
  post: Post | null;
  blocked: "not_pushed" | "post_not_synced" | "post_not_published" | null;
};

async function findTarget(db: Db, siteId: string, target: RefreshTarget): Promise<Found | null> {
  let source: ArticleRow | null = null;
  if (target.by === "article") {
    source = await getArticle(db, siteId, target.id);
    if (!source) return null;
    if (source.status !== "pushed" || source.wpPostId === null) {
      return { source, post: null, blocked: "not_pushed" };
    }
  }
  // A refresh pushed as a separate draft points at its original post, not at that draft.
  const match = !source
    ? eq(wpPosts.id, target.id)
    : source.refreshPostId
      ? eq(wpPosts.id, source.refreshPostId)
      : eq(wpPosts.wpId, source.wpPostId as number);
  const [post] = await db
    .select()
    .from(wpPosts)
    .where(and(eq(wpPosts.siteId, siteId), match))
    .limit(1);
  if (!post) return source ? { source, post: null, blocked: "post_not_synced" } : null;
  return { source, post, blocked: post.status === "publish" ? null : "post_not_published" };
}

/** The refresh idea waiting for this post, if any. Inside a transaction, `lock` holds it. */
async function openIdea(db: Db, siteId: string, postId: string, lock = false) {
  const query = db
    .select()
    .from(ideas)
    .where(
      and(
        eq(ideas.siteId, siteId),
        eq(ideas.kind, "refresh"),
        eq(ideas.refreshPostId, postId),
        eq(ideas.status, "open"),
      ),
    )
    .orderBy(desc(ideas.createdAt))
    .limit(1);
  const [idea] = await (lock ? query.for("update") : query);
  return idea ?? null;
}

async function openRefresh(db: Db, siteId: string, postId: string) {
  const [row] = await db
    .select({ id: articles.id, status: articles.status })
    .from(articles)
    .where(
      and(
        eq(articles.siteId, siteId),
        eq(articles.kind, "refresh"),
        eq(articles.refreshPostId, postId),
        inArray(articles.status, [...OPEN_STATUSES]),
      ),
    )
    .limit(1);
  return row ?? null;
}

type Idea = Awaited<ReturnType<typeof openIdea>>;

async function defaultsOf(db: Db, siteId: string, found: Found, idea: Idea) {
  const { default_words } = await getSetting(db, siteId, "writer_settings");
  const attrs = idea ? ideaAttributes(idea) : {};
  const asked = idea ? ideaEvidenceSchema.parse(idea.evidence).editor_inputs?.target_words : null;
  return {
    words:
      asked ??
      startingWords(
        (found.source && requestedWordsOf(found.source)) ?? default_words,
        found.post?.wordCount,
      ),
    notes: typeof attrs.writer_notes === "string" ? attrs.writer_notes : "",
  };
}

export async function refreshOptions(
  ctx: RouteContext,
  siteId: string,
  target: RefreshTarget,
): Promise<RefreshOptions | null> {
  const { db } = ctx;
  const found = await findTarget(db, siteId, target);
  if (!found) return null;
  const { post } = found;
  const open = post ? await openRefresh(db, siteId, post.id) : null;
  const idea = post ? await openIdea(db, siteId, post.id) : null;
  const defaults = await defaultsOf(db, siteId, found, idea);
  return {
    state: open ? "open" : (found.blocked ?? "ready"),
    writer_ready: await roleUsable(ctx, siteId, "writing"),
    open_article_id: open?.id ?? null,
    default_words: defaults.words,
    notes: defaults.notes,
  };
}

/**
 * Starts writing a refresh of a published post. One open refresh per post: the post row is
 * locked, so two requests cannot both pass. A refresh idea waiting for the post is used and
 * marked accepted.
 */
export async function startRefresh(
  ctx: RouteContext,
  siteId: string,
  target: RefreshTarget,
  body: StartRefreshBody,
  run: {
    enqueueWrite: (
      siteId: string,
      articleId: string,
      userId: string | undefined,
      exec: Db,
    ) => Promise<{ id: string }>;
    userId: string | undefined;
  },
): Promise<{ statusCode: 202 | 404 | 409; body: Record<string, unknown> }> {
  const { db } = ctx;
  const refuse = (error: string, more: Record<string, unknown> = {}) => ({
    statusCode: 409 as const,
    body: { error, ...more },
  });
  const found = await findTarget(db, siteId, target);
  if (!found) return { statusCode: 404, body: { error: "not_found" } };
  const { post, source } = found;
  if (found.blocked || !post) return refuse(found.blocked ?? "post_not_synced");
  const current = source ? await getCurrentVersionRow(db, source) : null;
  if (source && !current) return refuse("no_content");
  if (!(await roleUsable(ctx, siteId, "writing"))) {
    return { statusCode: 409, body: { ...WRITING_NOT_CONFIGURED } };
  }
  const profile = await getSiteProfile(db, siteId);

  const created = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    await tx
      .select({ id: wpPosts.id })
      .from(wpPosts)
      .where(and(eq(wpPosts.id, post.id), eq(wpPosts.siteId, siteId)))
      .for("update");
    // The idea is locked before the check: accepting it elsewhere creates its draft first.
    const idea = await openIdea(tx, siteId, post.id, true);
    const open = await openRefresh(tx, siteId, post.id);
    if (open) return { open };
    const pv = await getCurrentVersion(tx, siteId);
    const defaults = await defaultsOf(tx, siteId, found, idea);
    const notes = body.notes ?? defaults.notes;
    const { writer_notes: _ideaNotes, ...fromIdea } = idea ? ideaAttributes(idea) : {};
    const keywords = idea?.secondaryKeywords.length
      ? idea.secondaryKeywords
      : source?.attributes?.secondary_keywords;
    const [row] = await tx
      .insert(articles)
      .values({
        siteId,
        kind: "refresh",
        refreshPostId: post.id,
        ideaId: idea?.id ?? source?.ideaId ?? null,
        title: source?.title ?? idea?.title ?? post.title,
        slug: source?.slug ?? "",
        targetKeyword: idea?.targetKeyword || source?.targetKeyword || "",
        language: idea?.language ?? source?.language ?? profile.language,
        excerpt: source?.excerpt ?? "",
        metaTitle: source?.metaTitle ?? "",
        metaDescription: source?.metaDescription ?? "",
        playbookVersionId: pv.id,
        attributes: {
          ...fromIdea,
          ...(source ? { refresh_of_article_id: source.id } : {}),
          ...(Array.isArray(keywords) ? { secondary_keywords: keywords } : {}),
          ...(notes ? { writer_notes: notes } : {}),
          target_word_count: body.target_words ?? defaults.words,
        },
      })
      .returning();
    if (!row) throw new Error("article insert returned no row");
    // Pre-filled from the current text, so the writer does not import the post again and the
    // diff shows what the refresh changed.
    if (current) {
      await addVersion(tx, {
        siteId,
        articleId: row.id,
        html: sanitizeArticleHtml(current.html),
        source: "import",
        note: `Copied from the pushed article (version ${current.number})`,
        createdBy: run.userId ?? null,
      });
    }
    if (idea) {
      const now = new Date();
      await tx
        .update(ideas)
        .set({ status: "accepted", decidedBy: run.userId ?? null, decidedAt: now, updatedAt: now })
        .where(and(eq(ideas.id, idea.id), eq(ideas.siteId, siteId)));
    }
    const job = await run.enqueueWrite(siteId, row.id, run.userId, tx);
    if (idea) {
      await recordEvent(tx, {
        siteId,
        type: "idea.accepted",
        subjectType: "idea",
        subjectId: idea.id,
        actorUserId: run.userId ?? null,
        data: { article_id: row.id, title: idea.title },
      });
    }
    await recordEvent(tx, {
      siteId,
      type: "article.created",
      subjectType: "article",
      subjectId: row.id,
      actorUserId: run.userId ?? null,
      data: {
        source: "refresh",
        ...(source ? { refresh_of_article_id: source.id } : {}),
        wp_post_id: post.wpId,
        job_id: job.id,
      },
    });
    return { articleId: row.id, jobId: job.id };
  });
  if (created.open) {
    return refuse("refresh_open", {
      article_id: created.open.id,
      status: created.open.status,
    });
  }
  return { statusCode: 202, body: { id: created.articleId, job_id: created.jobId } };
}
