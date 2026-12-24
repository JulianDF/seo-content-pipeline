import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Db } from "./client.js";

const here = dirname(fileURLToPath(import.meta.url));
/** server/drizzle, whether running from src (tsx, vitest) or dist (compiled). */
export const MIGRATIONS_FOLDER = resolve(here, "../../drizzle");

export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}

/**
 * True when the database has every migration of this version and the site row that the app
 * creates right after them. The migrator applies all missing migrations in one transaction, so
 * seeing the newest one means all of them are in.
 */
export async function databaseReady(db: Db): Promise<boolean> {
  const newest = Math.max(
    ...readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).map((m) => m.folderMillis),
  );
  // Ask for the tables first: on a new install they do not exist yet.
  const tables = await db.execute<{ ready: boolean }>(
    sql`select to_regclass('drizzle.__drizzle_migrations') is not null
        and to_regclass('public.sites') is not null as ready`,
  );
  if (!tables.rows[0]?.ready) return false;
  const state = await db.execute<{ ready: boolean }>(
    sql`select coalesce((select max(created_at) from drizzle.__drizzle_migrations), 0) >= ${newest}
        and exists (select 1 from sites) as ready`,
  );
  return state.rows[0]?.ready === true;
}

/**
 * Waits until the app has migrated the database. The worker calls this before it does anything
 * else, because only the app runs migrations and both start at the same time.
 */
export async function waitForDatabase(
  db: Db,
  opts: { onWaiting: () => void; signal?: AbortSignal; pollMs?: number; reportEveryMs?: number },
): Promise<void> {
  const pollMs = opts.pollMs ?? 1000;
  const reportEveryMs = opts.reportEveryMs ?? 30_000;
  let nextReport = 0;
  while (!(await databaseReady(db))) {
    if (Date.now() >= nextReport) {
      opts.onWaiting();
      nextReport = Date.now() + reportEveryMs;
    }
    await sleep(pollMs, undefined, { signal: opts.signal });
  }
}
