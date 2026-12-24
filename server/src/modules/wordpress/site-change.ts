import { and, asc, eq, gt, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { WordPressClient } from "../../connectors/wordpress/client.js";
import type { Db } from "../../db/client.js";
import {
  articles,
  embeddings,
  ideas,
  images,
  jobs,
  searchMetrics,
  wpPosts,
} from "../../db/schema.js";
import { PUSH_JOB } from "../articles/edit-lock.js";
import { MEDIA_IMPORT_JOB } from "./media-import.js";
import { SYNC_JOB } from "./sync.js";

/** Stored posts looked up on the new address to tell whether it is the same site. */
const COMPARE_POSTS = 5;

/** Articles with a push that started and did not finish. */
const unfinishedPush = sql`${articles.pushState}->>'phase' <> 'finalized'`;

/** True when WordPress ids are stored. They belong to the site they were read from. */
export async function hasWordPressIds(db: Db, siteId: string): Promise<boolean> {
  const [post] = await db
    .select({ id: wpPosts.id })
    .from(wpPosts)
    .where(eq(wpPosts.siteId, siteId))
    .limit(1);
  if (post) return true;
  const [image] = await db
    .select({ id: images.id })
    .from(images)
    .where(and(eq(images.siteId, siteId), isNotNull(images.wpMediaId)))
    .limit(1);
  if (image) return true;
  const [article] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.siteId, siteId), or(isNotNull(articles.wpPostId), unfinishedPush)))
    .limit(1);
  return article !== undefined;
}

/** True while a job that reads or writes WordPress ids is queued or running. */
export async function wordpressBusy(db: Db, siteId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.siteId, siteId),
        inArray(jobs.type, [PUSH_JOB, SYNC_JOB, MEDIA_IMPORT_JOB]),
        inArray(jobs.status, ["queued", "running"]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether the address of `client` serves the site whose posts are stored (a domain move, staging
 * to live): most of the oldest stored posts have the same id and slug there. Throws
 * WordPressError when WordPress does not answer the lookup.
 */
export async function isSameSite(
  db: Db,
  siteId: string,
  client: WordPressClient,
): Promise<boolean> {
  const stored = await db
    .select({ wpId: wpPosts.wpId, slug: wpPosts.slug })
    .from(wpPosts)
    // Post 1 is the sample post of every new WordPress site, so it proves nothing.
    .where(and(eq(wpPosts.siteId, siteId), eq(wpPosts.status, "publish"), gt(wpPosts.wpId, 1)))
    .orderBy(asc(wpPosts.wpId))
    .limit(COMPARE_POSTS);
  if (stored.length === 0) return false;
  const { posts } = await client.listPosts({
    status: "publish",
    include: stored.map((p) => p.wpId),
    perPage: COMPARE_POSTS,
    fields: ["id", "slug"],
  });
  const slugs = new Map(posts.map((p) => [p.id, p.slug]));
  const matches = stored.filter((p) => slugs.get(p.wpId) === p.slug).length;
  return matches * 2 > stored.length;
}

/**
 * Forgets everything that refers to ids of the site connected before. Pushed articles keep
 * their links, which still point to the right place. Search metrics are linked again by address
 * at the next Search Console sync. Call it in the transaction that saves the new connection.
 */
export async function forgetWordPressIds(db: Db, siteId: string): Promise<void> {
  const now = new Date();
  await db.update(images).set({ wpMediaId: null }).where(eq(images.siteId, siteId));
  await db
    .update(articles)
    .set({ pushState: null })
    .where(and(eq(articles.siteId, siteId), unfinishedPush));
  await db
    .update(articles)
    .set({ wpPostId: null, refreshPostId: null })
    .where(eq(articles.siteId, siteId));
  // Their post is gone, so nobody can write them any more.
  await db
    .update(ideas)
    .set({ status: "archived", updatedAt: now })
    .where(and(eq(ideas.siteId, siteId), eq(ideas.kind, "refresh"), eq(ideas.status, "open")));
  await db.update(ideas).set({ refreshPostId: null }).where(eq(ideas.siteId, siteId));
  await db.update(searchMetrics).set({ wpPostId: null }).where(eq(searchMetrics.siteId, siteId));
  await db
    .delete(embeddings)
    .where(and(eq(embeddings.siteId, siteId), eq(embeddings.subjectType, "wp_post")));
  await db.delete(wpPosts).where(eq(wpPosts.siteId, siteId));
  // A failed job can be started again and would reuse its finished steps, which hold old ids.
  await db
    .update(jobs)
    .set({ steps: [] })
    .where(
      and(
        eq(jobs.siteId, siteId),
        inArray(jobs.type, [PUSH_JOB, MEDIA_IMPORT_JOB]),
        inArray(jobs.status, ["failed", "cancelled"]),
      ),
    );
}
