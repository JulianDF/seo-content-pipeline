import type { Db } from "../db/client.js";
import { sites } from "../db/schema.js";

const cache = new WeakMap<Db, string>();

/** Returns the id of the single site. Cached per database handle after the first read. */
export async function getSiteId(db: Db): Promise<string> {
  const cached = cache.get(db);
  if (cached) return cached;
  const [row] = await db.select({ id: sites.id }).from(sites).limit(1);
  if (!row) {
    throw new Error("No site row exists. Run migrations and ensureDefaultSite before using auth.");
  }
  cache.set(db, row.id);
  return row.id;
}
