import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

export type Db = ReturnType<typeof createDb>["db"];

/**
 * Opens the connection pool. `onConnectionError` hears about connections that Postgres dropped,
 * for example in a restart. Without these listeners Node would end the process; the pool opens a
 * new connection for the next query, and a query that was running fails on its own.
 */
export function createDb(
  databaseUrl: string,
  onConnectionError: (err: Error) => void = (err) =>
    console.error(`Database connection lost: ${err.message}`),
) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  // The pool itself listens only while a connection is idle, not during a transaction.
  pool.on("connect", (client) => client.on("error", onConnectionError));
  // Emitted for idle connections as well. Already reported by the listener above.
  pool.on("error", () => {});
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export { schema };
