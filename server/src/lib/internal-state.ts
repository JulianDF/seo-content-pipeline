import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";

/**
 * Small pieces of state a module keeps for itself (the last watch run, a computed health table).
 * They live in the `settings` table under a key that starts with `internal.`. They are not in the
 * settings registry, so `/api/settings` neither lists nor accepts them.
 */
const PREFIX = "internal.";

export async function getInternalState<S extends z.ZodType>(
  db: Db,
  siteId: string,
  key: string,
  schema: S,
): Promise<z.infer<S> | null> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.siteId, siteId), eq(settings.key, `${PREFIX}${key}`)))
    .limit(1);
  if (!row) return null;
  const parsed = schema.safeParse(row.value);
  // A value that no longer matches is treated as missing: it is derived state, recomputed later.
  return parsed.success ? parsed.data : null;
}

export async function setInternalState(
  db: Db,
  siteId: string,
  key: string,
  value: unknown,
): Promise<void> {
  const now = new Date();
  await db
    .insert(settings)
    .values({ siteId, key: `${PREFIX}${key}`, value, updatedAt: now })
    .onConflictDoUpdate({
      target: [settings.siteId, settings.key],
      set: { value, updatedAt: now },
    });
}
