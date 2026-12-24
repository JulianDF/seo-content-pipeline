import type { ArticleStatus } from "@scp/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { articles, jobs } from "../../db/schema.js";

/**
 * The one place that decides whether an article may change now. Kept free of imports from other
 * modules, so the images and wordpress modules can use it too.
 */

type ArticleRow = typeof articles.$inferSelect;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const PUSH_JOB = "wordpress.push";
export const PUSH_RUNNING = { error: "push_running" } as const;

/** Reads the article and holds its row lock until the transaction ends. */
export async function lockArticle(tx: Tx, siteId: string, id: string): Promise<ArticleRow | null> {
  await tx.execute(
    sql`select id from articles where id = ${id} and site_id = ${siteId} for update`,
  );
  const [row] = await tx
    .select()
    .from(articles)
    .where(and(eq(articles.siteId, siteId), eq(articles.id, id)))
    .limit(1);
  return row ?? null;
}

/** The queued or running push job of an article. Call it after `lockArticle`. */
export async function activePushJob(
  tx: Tx,
  siteId: string,
  articleId: string,
): Promise<{ id: string } | null> {
  const [row] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.siteId, siteId),
        eq(jobs.type, PUSH_JOB),
        eq(jobs.subjectType, "article"),
        eq(jobs.subjectId, articleId),
        inArray(jobs.status, ["queued", "running"]),
      ),
    )
    .limit(1);
  return row ?? null;
}

export type EditLock =
  | { ok: true; article: ArticleRow }
  | { ok: false; code: 404 | 409; body: { error: string; status?: ArticleStatus } };

/**
 * Locks an article for a change to what a push sends: text, details, images or status. Refuses
 * with `push_running` while a push is queued or running, because the push would send the text
 * from before the change and then close the article for editing. The push route takes the same
 * lock before it queues the job, so a change is either in the push or refused.
 */
export async function lockForEdit(
  tx: Tx,
  siteId: string,
  articleId: string,
  allowed?: readonly ArticleStatus[],
): Promise<EditLock> {
  const article = await lockArticle(tx, siteId, articleId);
  if (!article) return { ok: false, code: 404, body: { error: "not_found" } };
  if (await activePushJob(tx, siteId, articleId)) {
    return { ok: false, code: 409, body: PUSH_RUNNING };
  }
  if (allowed && !allowed.includes(article.status)) {
    return { ok: false, code: 409, body: { error: "not_editable", status: article.status } };
  }
  return { ok: true, article };
}
