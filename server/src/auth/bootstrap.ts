import { eq } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import { hashPassword, verifyPassword } from "./password.js";

/**
 * Ensures the admin account from the environment exists. The environment is the source of
 * truth for this one account: a changed ADMIN_PASSWORD replaces the stored hash and revokes
 * that account's sessions. The account is also re-enabled when an admin had disabled it, so a
 * locked-out install can always be recovered by restarting with the environment. Safe to call
 * repeatedly.
 */
export async function ensureAdminUser(
  db: Db,
  config: Pick<Config, "adminUsername" | "adminPassword">,
): Promise<{ created: boolean; passwordUpdated: boolean }> {
  const [existing] = await db
    .select()
    .from(users)
    .where(eq(users.username, config.adminUsername))
    .limit(1);
  if (!existing) {
    const passwordHash = await hashPassword(config.adminPassword);
    await db
      .insert(users)
      .values({ username: config.adminUsername, passwordHash, role: "admin" })
      .onConflictDoNothing();
    return { created: true, passwordUpdated: false };
  }
  const matches = await verifyPassword(config.adminPassword, existing.passwordHash);
  if (matches && existing.role === "admin" && existing.disabledAt === null) {
    return { created: false, passwordUpdated: false };
  }
  const passwordHash = matches ? existing.passwordHash : await hashPassword(config.adminPassword);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash, role: "admin", disabledAt: null, updatedAt: new Date() })
      .where(eq(users.id, existing.id));
    if (!matches) await tx.delete(sessions).where(eq(sessions.userId, existing.id));
  });
  return { created: false, passwordUpdated: !matches };
}
