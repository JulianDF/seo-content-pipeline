import { eq } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { lockEnabledAdmins } from "./admins.js";
import { recordEvent } from "./events.js";
import { hashPassword, verifyPassword } from "./password.js";
import { deleteUserSessions } from "./sessions.js";

export type AdminBootstrap = {
  created: boolean;
  passwordUpdated: boolean;
  reEnabled: boolean;
  /** An admin disabled the account and that was left as it is. */
  stillDisabled: boolean;
};

/**
 * Ensures the admin account from the environment exists. The environment is the source of
 * truth for this one account: a changed ADMIN_PASSWORD replaces the stored hash and revokes
 * that account's sessions. An account that an admin disabled stays disabled, unless
 * ADMIN_PASSWORD changed or no enabled admin is left. So a locked-out install can always be
 * recovered with the environment, and a restart does not undo a decision. Safe to call
 * repeatedly. Needs the site row (ensureDefaultSite) for its audit events.
 */
export async function ensureAdminUser(
  db: Db,
  config: Pick<Config, "adminUsername" | "adminPassword">,
): Promise<AdminBootstrap> {
  const result = { created: false, passwordUpdated: false, reEnabled: false, stillDisabled: false };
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
    return { ...result, created: true };
  }
  const matches = await verifyPassword(config.adminPassword, existing.passwordHash);
  if (matches && existing.role === "admin" && existing.disabledAt === null) return result;

  const passwordHash = matches ? existing.passwordHash : await hashPassword(config.adminPassword);
  return db.transaction(async (tx) => {
    const enabledAdmins = await lockEnabledAdmins(tx);
    const enable = !matches || enabledAdmins.length === 0;
    const stillDisabled = !enable && existing.disabledAt !== null;
    if (stillDisabled && existing.role === "admin") return { ...result, stillDisabled };
    await tx
      .update(users)
      .set({
        passwordHash,
        role: "admin",
        ...(enable ? { disabledAt: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, existing.id));
    const reEnabled = enable && existing.disabledAt !== null;
    const about = {
      subjectId: existing.id,
      data: { username: existing.username, source: "environment" },
    };
    if (!matches) {
      await deleteUserSessions(tx, existing.id);
      await recordEvent(db, { type: "user.password_changed", ...about }, tx);
    }
    if (reEnabled) await recordEvent(db, { type: "user.enabled", ...about }, tx);
    return { created: false, passwordUpdated: !matches, reEnabled, stillDisabled };
  });
}
