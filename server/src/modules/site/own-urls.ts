import { eq } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { wpPosts } from "../../db/schema.js";
import { describeConnection } from "../../lib/connections.js";

/**
 * Every address the app knows for the site's own web presence: the site profile URL, the
 * connected WordPress base URL and the origins of synced posts. Used to tell internal links from
 * external ones. Only the ones that exist are returned.
 */
export async function ownSiteUrls(
  db: Db,
  siteId: string,
  profile: { site_url?: string | null },
): Promise<string[]> {
  const urls = new Set<string>();
  const add = (raw: unknown) => {
    if (typeof raw !== "string" || raw.trim() === "") return;
    try {
      const u = new URL(raw.trim());
      if (u.protocol === "http:" || u.protocol === "https:") urls.add(u.origin);
    } catch {
      // Not a URL: ignored.
    }
  };
  add(profile.site_url);
  const wp = await describeConnection({ db }, siteId, "wordpress");
  add(wp?.config.base_url);
  const rows = await db
    .select({ url: wpPosts.url })
    .from(wpPosts)
    .where(eq(wpPosts.siteId, siteId));
  for (const r of rows) add(r.url);
  return [...urls];
}
