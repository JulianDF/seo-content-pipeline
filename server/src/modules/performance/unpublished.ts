import type { UnpublishedArticles, UnpublishedState } from "@scp/shared/performance";
import { and, desc, eq, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { articles, wpPosts } from "../../db/schema.js";

/**
 * Pushed articles that are not live: no synced post, or one that is not published.
 *
 * A refresh saved as a revision points at the published post itself, so the post's status says
 * nothing about it. Saving a revision does not change the post's modified time, so a post not
 * modified since the push certainly still lacks the refresh. A post modified later may or may not
 * include it (any edit moves that time), so such a refresh is left out.
 *
 * Not paged: the list must be complete.
 */
export async function getUnpublishedArticles(
  db: Db,
  siteId: string,
): Promise<UnpublishedArticles["articles"]> {
  const rows = await db
    .select({
      id: articles.id,
      title: articles.title,
      kind: articles.kind,
      refreshPostId: articles.refreshPostId,
      wpPostId: articles.wpPostId,
      wpUrl: articles.wpUrl,
      wpEditUrl: articles.wpEditUrl,
      pushedAt: articles.pushedAt,
      postId: wpPosts.id,
      postStatus: wpPosts.status,
    })
    .from(articles)
    .leftJoin(wpPosts, and(eq(wpPosts.siteId, siteId), eq(wpPosts.wpId, articles.wpPostId)))
    .where(
      and(
        eq(articles.siteId, siteId),
        eq(articles.status, "pushed"),
        // Pushed to a site that is no longer connected: nothing is known about it.
        isNotNull(articles.wpPostId),
        or(
          isNull(wpPosts.id),
          ne(wpPosts.status, "publish"),
          and(
            eq(articles.kind, "refresh"),
            eq(wpPosts.id, articles.refreshPostId),
            lte(wpPosts.modifiedAt, articles.pushedAt),
          ),
        ),
      ),
    )
    .orderBy(sql`${articles.pushedAt} desc nulls last`, desc(articles.id));

  // A newer refresh of the same post overwrites the saved revision: list only the newest.
  const revisions = new Set<number>();
  return rows.flatMap((r) => {
    let state: UnpublishedState = r.kind === "refresh" ? "refresh_draft" : "not_published";
    if (r.postStatus === "removed") state = "removed";
    else if (r.postStatus === "publish") {
      if (r.wpPostId === null || revisions.has(r.wpPostId)) return [];
      revisions.add(r.wpPostId);
      state = "refresh_waiting";
    }
    return [
      {
        id: r.id,
        title: r.title,
        pushed_at: r.pushedAt?.toISOString() ?? null,
        url: r.wpEditUrl ?? r.wpUrl,
        state,
      },
    ];
  });
}
