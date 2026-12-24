import type { HealthResponse } from "@scp/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Db } from "../../db/client.js";
import { describeUnknownError } from "../../log-safe.js";
import { VERSION } from "../../version.js";

export function registerHealthRoute(app: FastifyInstance, db: Db): void {
  app.get("/api/health", async (_req, reply): Promise<HealthResponse> => {
    let dbOk = false;
    try {
      await db.execute(sql`select 1`);
      dbOk = true;
    } catch (err) {
      app.log.error({ err: describeUnknownError(err) }, "health check: database unreachable");
    }
    // Same body either way; the status is for monitors that look at nothing else.
    if (!dbOk) reply.code(503);
    return { ok: true, db: dbOk, version: VERSION };
  });
}
