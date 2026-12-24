import type { Db } from "../db/client.js";
import { recordEvent as recordEventLib } from "../lib/events.js";
import { getSiteId } from "./site.js";

export type AuthEventType =
  | "auth.login_succeeded"
  | "auth.login_failed"
  | "auth.logout"
  | "auth.logout_everywhere"
  | "user.created"
  | "user.deleted"
  | "user.password_changed"
  | "user.password_change_failed"
  | "user.disabled"
  | "user.enabled";

/**
 * Auth-specific wrapper around lib/events.ts. Never pass passwords, hashes or tokens in `data`.
 * Pass a transaction as `tx` to write the event together with the change it describes.
 */
export async function recordEvent(
  db: Db,
  e: {
    type: AuthEventType;
    actorUserId?: string | null;
    subjectId?: string | null;
    data?: Record<string, unknown>;
  },
  tx: Pick<Db, "insert"> = db,
): Promise<void> {
  await recordEventLib(tx, {
    siteId: await getSiteId(db),
    type: e.type,
    subjectType: e.subjectId ? "user" : null,
    subjectId: e.subjectId ?? null,
    actorUserId: e.actorUserId ?? null,
    ...(e.data ? { data: e.data } : {}),
  });
}
