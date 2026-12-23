import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Db } from "./client.js";

const here = dirname(fileURLToPath(import.meta.url));
/** server/drizzle, whether running from src (tsx, vitest) or dist (compiled). */
export const MIGRATIONS_FOLDER = resolve(here, "../../drizzle");

export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
