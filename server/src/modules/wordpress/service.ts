import { and, desc, eq } from "drizzle-orm";
import type { Config } from "../../config.js";
import { WordPressClient, type WordPressClientOptions } from "../../connectors/wordpress/client.js";
import type { Db } from "../../db/client.js";
import { wpPosts } from "../../db/schema.js";
import { getConnection } from "../../lib/connections.js";

type ClientDeps = { db: Db; config: Pick<Config, "appSecret"> };

/**
 * The WordPress client for the site's stored connection, or null when none is configured.
 * `overrides` is for tests (timeouts, retry delays, a fake fetch).
 */
export async function getWordPressClient(
  ctx: ClientDeps,
  siteId: string,
  overrides: Partial<WordPressClientOptions> = {},
): Promise<WordPressClient | null> {
  const conn = await getConnection(ctx, siteId, "wordpress");
  if (!conn?.secret) return null;
  const baseUrl = conn.config.base_url;
  const username = conn.config.username;
  if (typeof baseUrl !== "string" || typeof username !== "string") return null;
  return new WordPressClient({
    baseUrl,
    username,
    applicationPassword: conn.secret,
    restRoute: conn.config.rest_route === true,
    ...overrides,
  });
}

export type SyncedPost = typeof wpPosts.$inferSelect;

/** Synced published posts, newest first. For duplicate checks and internal links. */
export async function listSyncedPosts(
  db: Db,
  siteId: string,
  opts: { limit?: number } = {},
): Promise<SyncedPost[]> {
  const q = db
    .select()
    .from(wpPosts)
    .where(and(eq(wpPosts.siteId, siteId), eq(wpPosts.status, "publish")))
    .orderBy(desc(wpPosts.publishedAt));
  return opts.limit ? q.limit(opts.limit) : q;
}
