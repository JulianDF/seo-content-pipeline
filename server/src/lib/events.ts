import type { Db } from "../db/client.js";
import { events } from "../db/schema.js";

export type RecordEventInput = {
  siteId: string;
  /** Dotted name such as "idea.accepted". */
  type: string;
  subjectType?: string | null;
  subjectId?: string | null;
  actorUserId?: string | null;
  /** Never put passwords, hashes, keys or tokens here. */
  data?: Record<string, unknown>;
};

/** Writes one row to the audit log. */
export async function recordEvent(db: Pick<Db, "insert">, e: RecordEventInput): Promise<void> {
  await db.insert(events).values({
    siteId: e.siteId,
    type: e.type,
    subjectType: e.subjectType ?? null,
    subjectId: e.subjectId ?? null,
    actorUserId: e.actorUserId ?? null,
    data: e.data ?? {},
  });
}
