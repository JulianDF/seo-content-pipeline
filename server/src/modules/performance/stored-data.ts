import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { searchMetrics, searchQueries, wpPosts } from "../../db/schema.js";
import { PermanentJobError } from "../../jobs/runner.js";
import { getInternalState, setInternalState } from "../../lib/internal-state.js";
import { normalizePageUrl, type PostIndex } from "./urls.js";

/**
 * Which Search Console property the stored rows came from, and which addresses each post has
 * had. Two properties report different numbers for the same page, so their rows are never mixed.
 */

const PROPERTY_KEY = "performance_data_property";
const propertySchema = z.object({ property: z.string() });
/** Stored when rows exist and nothing says where they came from. It equals no property. */
const UNKNOWN = "";

const ADDRESSES_KEY = "performance_former_addresses";
/** Comparison key of an address to post id. */
const addressesSchema = z.record(z.string(), z.string());

async function hasRows(db: Db, siteId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: searchMetrics.id })
    .from(searchMetrics)
    .where(eq(searchMetrics.siteId, siteId))
    .limit(1);
  return row !== undefined;
}

/**
 * The property the stored rows came from: null when nothing is stored, "" when it is not known.
 * Rows from before the property was recorded belong to the saved connection.
 */
export async function getDataProperty(
  db: Db,
  siteId: string,
  connected: string | null,
): Promise<string | null> {
  if (!(await hasRows(db, siteId))) return null;
  const marker = await getInternalState(db, siteId, PROPERTY_KEY, propertySchema);
  return marker?.property ?? connected ?? UNKNOWN;
}

export async function setDataProperty(db: Db, siteId: string, property: string): Promise<void> {
  await setInternalState(db, siteId, PROPERTY_KEY, { property });
}

/** Removes the rows of another property. The addresses the posts have had are kept. */
export async function switchDataProperty(db: Db, siteId: string, property: string): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    // Taken first: it waits for writers holding the marker (see `writeForProperty`).
    await setDataProperty(tx, siteId, property);
    const addresses = Object.fromEntries(await formerAddresses(tx, siteId));
    await setInternalState(tx, siteId, ADDRESSES_KEY, addresses);
    await tx.delete(searchMetrics).where(eq(searchMetrics.siteId, siteId));
    await tx.delete(searchQueries).where(eq(searchQueries.siteId, siteId));
  });
}

/** Runs a write of rows of `property`, and refuses it when the stored data moved to another one. */
export async function writeForProperty<T>(
  db: Db,
  siteId: string,
  property: string,
  write: (tx: Db) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const res = await tx.execute<{ property: string | null }>(sql`
      select value->>'property' as property from settings
      where site_id = ${siteId} and key = ${`internal.${PROPERTY_KEY}`} for share
    `);
    if (res.rows[0]?.property !== property) throw propertyChanged();
    return write(tx as unknown as Db);
  });
}

export function propertyChanged(): PermanentJobError {
  return new PermanentJobError(
    "The Search Console property was changed while this sync was running. Start a new sync.",
  );
}

/**
 * Every address search data was stored under for a post, the current one included. A post keeps
 * its history when its address changes, because Google reports the old address for some time.
 */
export async function formerAddresses(db: Db, siteId: string): Promise<PostIndex> {
  const index: PostIndex = new Map();
  const saved = await getInternalState(db, siteId, ADDRESSES_KEY, addressesSchema);
  if (saved) {
    // Posts of a site that was disconnected are gone.
    const known = await db
      .select({ id: wpPosts.id })
      .from(wpPosts)
      .where(eq(wpPosts.siteId, siteId));
    const ids = new Set(known.map((p) => p.id));
    for (const [key, id] of Object.entries(saved)) if (ids.has(id)) index.set(key, id);
  }
  const linked = await db
    .select({ url: searchMetrics.pageUrl, id: searchMetrics.wpPostId })
    .from(searchMetrics)
    .where(and(eq(searchMetrics.siteId, siteId), isNotNull(searchMetrics.wpPostId)))
    .groupBy(searchMetrics.pageUrl, searchMetrics.wpPostId)
    .orderBy(desc(sql`max(${searchMetrics.date})`));
  const seen = new Set<string>();
  for (const l of linked) {
    const key = normalizePageUrl(l.url);
    // Newest first: an address used by two posts belongs to the one it was linked to last.
    if (!key || !l.id || seen.has(key)) continue;
    seen.add(key);
    index.set(key, l.id);
  }
  return index;
}
