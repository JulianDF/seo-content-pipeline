import type { Db } from "../db/client.js";
import { recordEvent as recordEventLib } from "../lib/events.js";
import { getSiteId } from "./site.js";

export type AuthEventType =
  | "auth.login_succeeded"
  | "auth.login_failed"
  | "auth.logout"
  | "user.created"
  | "user.deleted"
  | "user.password_changed"
  | "user.disabled"
  | "user.enabled";

/** Auth-specific wrapper around lib/events.ts. Never pass passwords, hashes or tokens in `data`. */
export async function recordEvent(
  db: Db,
  e: {
    type: AuthEventType;
    actorUserId?: string | null;
    subjectId?: string | null;
    data?: Record<string, unknown>;
  },
): Promise<void> {
  await recordEventLib(db, {
    siteId: await getSiteId(db),
    type: e.type,
    subjectType: e.subjectId ? "user" : null,
    subjectId: e.subjectId ?? null,
    actorUserId: e.actorUserId ?? null,
    ...(e.data ? { data: e.data } : {}),
  });
}
