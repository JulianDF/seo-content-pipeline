import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { ListPostsOptions, WpPost, WpTerm } from "../../connectors/wordpress/client.js";
import type { Db } from "../../db/client.js";
import { articles, documents, ideas, jobs, searchMetrics, wpPosts } from "../../db/schema.js";
import type { JobContext } from "../../jobs/runner.js";
import { embeddingsAvailable, upsertEmbeddings } from "../../lib/embeddings.js";
import { recordEvent } from "../../lib/events.js";
import {
  countWords,
  htmlToText,
  isReadableHtml,
  resolveRelativeUrls,
  sanitizeArticleHtml,
} from "../../lib/html.js";
import { roleUsable } from "../../lib/roles.js";
import type { AppContext } from "../types.js";
import { DISTILL_JOB, MIN_POST_WORDS, MIN_VOICE_POSTS } from "../voice/distill.js";
import { getWordPressClient } from "./service.js";
import { getSiteCheck, runSiteCheck } from "./site-check.js";

export const SYNC_JOB = "wordpress.sync";
export const syncPayloadSchema = z.object({ full: z.boolean().optional() });
type SyncPayload = z.infer<typeof syncPayloadSchema>;

/** A full run also happens when the last one is older than this. It finds unpublished posts. */
const FULL_SYNC_EVERY_MS = 7 * 24 * 3600 * 1000;
/** Overlap for clock differences between the site and this server. */
const CURSOR_OVERLAP_MS = 5 * 60 * 1000;
/** Rendered HTML above this size is not stored (the plain text always is). */
const MAX_CONTENT_HTML_BYTES = 300 * 1024;
/** Posts per request, also when asking for posts by id. WordPress allows at most 100. */
const PER_PAGE = 100;
/** What a sync stores. SEO plugins add large fields to every post that are not needed here. */
const POST_FIELDS = [
  "id",
  "status",
  "slug",
  "link",
  "title",
  "content",
  "excerpt",
  "date_gmt",
  "modified_gmt",
  "categories",
  "tags",
];

type SyncState = { cursor: string | null; lastFullAt: string | null };

/**
 * The cursor and the last full run come from the latest successful sync job of the connected
 * address. Results from before the address was recorded count for any address.
 */
async function readSyncState(db: Db, siteId: string, baseUrl: string): Promise<SyncState> {
  const rows = await db
    .select({ result: jobs.result })
    .from(jobs)
    .where(and(eq(jobs.siteId, siteId), eq(jobs.type, SYNC_JOB), eq(jobs.status, "succeeded")))
    .orderBy(desc(jobs.finishedAt))
    .limit(20);
  let cursor: string | null = null;
  let lastFullAt: string | null = null;
  for (const r of rows) {
    const res = r.result as {
      cursor?: unknown;
      full?: unknown;
      finished_at?: unknown;
      base_url?: unknown;
    } | null;
    if (!res || typeof res.cursor !== "string") continue;
    if (res.base_url !== undefined && res.base_url !== baseUrl) continue;
    cursor ??= res.cursor;
    if (res.full === true && typeof res.finished_at === "string") {
      lastFullAt = res.finished_at;
      break;
    }
  }
  return { cursor, lastFullAt };
}

/** WordPress sends GMT times without a zone designator. */
function parseGmt(v: string | null): Date | null {
  if (!v) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function termRefs(ids: number[], terms: Map<number, WpTerm>) {
  return ids.map((id) => {
    const t = terms.get(id);
    return t ? { id, name: t.name, slug: t.slug } : { id, name: String(id), slug: "" };
  });
}

export async function runSync(
  ctx: AppContext,
  job: JobContext<SyncPayload>,
): Promise<Record<string, unknown>> {
  const { siteId, db } = job;
  const client = await getWordPressClient(ctx, siteId);
  if (!client) return { skipped: "not_connected" };

  const state = await readSyncState(db, siteId, client.baseUrl);
  const [anyRow] = await db
    .select({ id: wpPosts.id })
    .from(wpPosts)
    .where(eq(wpPosts.siteId, siteId))
    .limit(1);
  const lastFull = state.lastFullAt ? Date.parse(state.lastFullAt) : 0;
  const full =
    job.payload.full === true ||
    state.cursor === null ||
    !anyRow ||
    Date.now() - lastFull > FULL_SYNC_EVERY_MS;
  const startedAt = new Date();

  // Not a job step: the terms of a large site do not fit in a step result.
  const [categories, tags] = await Promise.all([client.listCategories(), client.listTags()]);
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const tagMap = new Map(tags.map((t) => [t.id, t]));

  const modifiedAfter =
    !full && state.cursor
      ? new Date(Date.parse(state.cursor) - CURSOR_OVERLAP_MS).toISOString()
      : undefined;

  const seen = new Set<number>();
  const touched: { id: string; title: string; text: string }[] = [];
  const warnings: string[] = [];
  let skippedNoUrl = 0;
  let maxModified = state.cursor ? Date.parse(state.cursor) : 0;

  /** Stores the posts of one listing. Ordered by id, so an edit during the run moves nothing. */
  const pull = async (query: Pick<ListPostsOptions, "modifiedAfter" | "include">) => {
    for await (const batch of client.iteratePosts({
      status: "publish",
      perPage: PER_PAGE,
      orderby: "id",
      order: "asc",
      context: "view",
      fields: POST_FIELDS,
      onTooLarge: (p) => {
        seen.add(p.id);
        warnings.push(`Post ${p.id} (${p.link ?? p.slug}) was skipped because it is too large.`);
      },
      ...query,
    })) {
      job.signal.throwIfAborted();
      for (const p of batch) {
        // A post published during the run can move the pages, so one is listed twice.
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        if (!p.link) {
          // Posts without a usable address cannot be linked to, so they are not stored.
          skippedNoUrl += 1;
          continue;
        }
        if (!isReadableHtml(p.content)) {
          warnings.push(
            `Post ${p.id} (${p.link}) was skipped because it is too large or too deeply nested to read.`,
          );
          continue;
        }
        const row = await upsertPost(db, siteId, { ...p, link: p.link }, catMap, tagMap);
        touched.push({ id: row.id, title: row.title, text: row.contentText });
        const m = parseGmt(p.modifiedGmt)?.getTime() ?? 0;
        if (m > maxModified) maxModified = m;
      }
    }
  };
  await pull(modifiedAfter ? { modifiedAfter } : {});

  let removed = 0;
  if (full) {
    let skipRemoval = false;
    if (seen.size === 0) {
      // An empty listing next to stored rows is more likely a broken answer than a site with
      // no posts. Delete only when WordPress's own total header says zero.
      const [stored] = await db
        .select({ id: wpPosts.id })
        .from(wpPosts)
        .where(eq(wpPosts.siteId, siteId))
        .limit(1);
      if (stored) {
        const check = await client.listPosts({ status: "publish", perPage: 1, context: "view" });
        if (check.totalHeader !== 0 || check.posts.length > 0) {
          skipRemoval = true;
          warnings.push(
            "WordPress listed no posts, but posts are stored here and WordPress did not confirm that there are none. Nothing was removed.",
          );
        }
      }
    }
    if (!skipRemoval) {
      const stored = await db
        .select({ id: wpPosts.id, wpId: wpPosts.wpId, status: wpPosts.status })
        .from(wpPosts)
        .where(eq(wpPosts.siteId, siteId));
      const unseen = stored.filter((r) => !seen.has(r.wpId));
      // The listing can miss posts that still exist, so WordPress is asked for exactly these.
      for (let i = 0; i < unseen.length; i += PER_PAGE) {
        await pull({ include: unseen.slice(i, i + PER_PAGE).map((r) => r.wpId) });
      }
      removed = await removeMissing(
        db,
        unseen.filter((r) => !seen.has(r.wpId)),
      );
    }
  }

  if (skippedNoUrl > 0) {
    warnings.push(
      `${skippedNoUrl} post${skippedNoUrl === 1 ? " was" : "s were"} skipped because WordPress sent no http or https address for ${skippedNoUrl === 1 ? "it" : "them"}.`,
    );
  }

  const embeddingResult: Record<string, unknown> = { available: false };
  if (touched.length > 0 && (await embeddingsAvailable(ctx, siteId))) {
    try {
      const r = await upsertEmbeddings(
        ctx,
        siteId,
        touched.map((t) => ({
          subjectType: "wp_post",
          subjectId: t.id,
          text: `${t.title}\n\n${t.text}`,
        })),
      );
      Object.assign(embeddingResult, { available: true, embedded: r.embedded, skipped: r.skipped });
    } catch (err) {
      // Posts are stored. Say so in the result and let the next sync retry the embeddings.
      Object.assign(embeddingResult, {
        available: true,
        error: err instanceof Error ? err.message.slice(0, 300) : "embedding failed",
      });
    }
  } else if (touched.length > 0) {
    embeddingResult.reason = "embeddings_unavailable";
  }

  const voice = await maybeDistillVoice(ctx, siteId);

  // Once per connected site. Later checks are started by an admin.
  if (!(await getSiteCheck(db, siteId))) await runSiteCheck(db, siteId);

  await recordEvent(db, {
    siteId,
    type: "wordpress.synced",
    data: { full, upserted: touched.length, removed },
  });
  return {
    ...(warnings.length > 0 ? { warnings } : {}),
    voice_distill: voice,
    full,
    upserted: touched.length,
    removed,
    base_url: client.baseUrl,
    // Never later than the start: a post edited during the run may have been read before the edit.
    cursor: new Date(Math.min(maxModified || Infinity, startedAt.getTime())).toISOString(),
    finished_at: new Date().toISOString(),
    embeddings: embeddingResult,
  };
}

async function upsertPost(
  db: Db,
  siteId: string,
  p: WpPost & { link: string },
  catMap: Map<number, WpTerm>,
  tagMap: Map<number, WpTerm>,
) {
  const contentText = htmlToText(p.content);
  const cleaned = sanitizeArticleHtml(resolveRelativeUrls(p.content, p.link));
  const contentHtml =
    cleaned.trim() !== "" && Buffer.byteLength(cleaned, "utf8") <= MAX_CONTENT_HTML_BYTES
      ? cleaned
      : null;
  const values = {
    siteId,
    wpId: p.id,
    url: p.link,
    slug: p.slug,
    title: htmlToText(p.title) || p.slug,
    excerpt: htmlToText(p.excerpt),
    contentText,
    contentHtml,
    wordCount: countWords(contentText),
    status: p.status,
    publishedAt: parseGmt(p.dateGmt),
    modifiedAt: parseGmt(p.modifiedGmt),
    categories: termRefs(p.categories, catMap),
    tags: termRefs(p.tags, tagMap),
    syncedAt: new Date(),
  };
  const [row] = await db
    .insert(wpPosts)
    .values(values)
    .onConflictDoUpdate({
      target: [wpPosts.siteId, wpPosts.wpId],
      set: { ...values, siteId: undefined, wpId: undefined },
    })
    .returning();
  if (!row) throw new Error("wp_posts upsert returned no row");
  return row;
}

/**
 * After a full listing, rows that were not seen no longer exist as published posts. Rows that
 * ideas, articles or search metrics point to are kept with status `removed` (they are foreign
 * keys); the rest are deleted. Returns how many were not marked as removed before.
 */
async function removeMissing(
  db: Db,
  missing: { id: string; wpId: number; status: string }[],
): Promise<number> {
  if (missing.length === 0) return 0;
  const ids = missing.map((m) => m.id);
  const referenced = new Set<string>();
  for (const r of await db
    .select({ id: ideas.refreshPostId })
    .from(ideas)
    .where(inArray(ideas.refreshPostId, ids))) {
    if (r.id) referenced.add(r.id);
  }
  for (const r of await db
    .select({ id: articles.refreshPostId })
    .from(articles)
    .where(inArray(articles.refreshPostId, ids))) {
    if (r.id) referenced.add(r.id);
  }
  for (const r of await db
    .selectDistinct({ id: searchMetrics.wpPostId })
    .from(searchMetrics)
    .where(inArray(searchMetrics.wpPostId, ids))) {
    if (r.id) referenced.add(r.id);
  }
  const deletable = ids.filter((id) => !referenced.has(id));
  if (deletable.length > 0) await db.delete(wpPosts).where(inArray(wpPosts.id, deletable));
  if (referenced.size > 0) {
    await db
      .update(wpPosts)
      .set({ status: "removed" })
      .where(inArray(wpPosts.id, [...referenced]));
  }
  return missing.filter((m) => m.status !== "removed").length;
}

/**
 * After the first sync that leaves enough usable material (the voice module's rule: at least
 * MIN_VOICE_POSTS published posts of MIN_POST_WORDS words or more), queue one voice distillation.
 * Later syncs queue it again only while no voice profile exists (for example after a failure).
 */
async function maybeDistillVoice(ctx: AppContext, siteId: string): Promise<string> {
  const { db } = ctx;
  const [posts] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(wpPosts)
    .where(
      and(
        eq(wpPosts.siteId, siteId),
        eq(wpPosts.status, "publish"),
        gte(wpPosts.wordCount, MIN_POST_WORDS),
      ),
    );
  if ((posts?.n ?? 0) < MIN_VOICE_POSTS) return "too_few_posts";
  const [profile] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.siteId, siteId), eq(documents.kind, "voice_profile")))
    .limit(1);
  if (profile) return "profile_exists";
  if (!(await roleUsable(ctx, siteId, "writing"))) return "no_model";
  await ctx.enqueue({
    siteId,
    type: DISTILL_JOB,
    payload: {},
    subjectType: "site",
    subjectId: siteId,
    dedupe: true,
  });
  return "enqueued";
}
