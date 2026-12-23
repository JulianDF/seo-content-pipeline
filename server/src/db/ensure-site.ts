import { count } from "drizzle-orm";
import type { Db } from "./client.js";
import { sites } from "./schema.js";

/** Inserts the default site when the table is empty. Safe to call repeatedly. */
export async function ensureDefaultSite(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(`select pg_advisory_xact_lock(727001)`);
    const [row] = await tx.select({ n: count() }).from(sites);
    if ((row?.n ?? 0) === 0) {
      await tx.insert(sites).values({ name: "My site" });
    }
  });
}
