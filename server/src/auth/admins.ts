import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";

type Tx = Pick<Db, "execute" | "select">;

/**
 * Locks the set of admins until the transaction ends and returns the ids of the enabled ones.
 * Everything that enables, disables or deletes an admin takes this lock first, so two such
 * changes at once cannot leave the site without an enabled admin.
 */
export async function lockEnabledAdmins(tx: Tx): Promise<string[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('users.admins', 0))`);
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.disabledAt)))
    .for("update");
  return rows.map((r) => r.id);
}

/** Locks as above and tells whether this user is the only enabled admin left. */
export async function isLastEnabledAdmin(tx: Tx, userId: string): Promise<boolean> {
  const ids = await lockEnabledAdmins(tx);
  return ids.length === 1 && ids[0] === userId;
}
