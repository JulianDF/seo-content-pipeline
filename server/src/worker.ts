import { hostname } from "node:os";
import { pino } from "pino";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { waitForDatabase } from "./db/migrate.js";
import { createWorker } from "./jobs/worker.js";
import { describeUnknownError } from "./log-safe.js";
import { createAppContext } from "./modules/context.js";
import { loadModules } from "./modules/loader.js";
import { startScheduler, syncSchedules } from "./scheduler/scheduler.js";

const config = loadConfig();
const log = pino({ level: config.logLevel });
const { db, pool } = createDb(config.databaseUrl, (err) =>
  log.error({ err: describeUnknownError(err) }, "database connection lost"),
);

// Only the app migrates the database. Nothing below may touch it before that is done.
const stopWaiting = new AbortController();
const stopEarly = () => stopWaiting.abort();
process.on("SIGTERM", stopEarly);
process.on("SIGINT", stopEarly);
try {
  await waitForDatabase(db, {
    signal: stopWaiting.signal,
    onWaiting: () => log.info("waiting for the app to finish the database migrations"),
  });
} catch (err) {
  if (!stopWaiting.signal.aborted) throw err;
  await pool.end();
  process.exit(0);
}

const ctx = createAppContext({ db, config, log });
const modules = await loadModules();
for (const mod of modules) mod.registerJobs?.(ctx);
log.info({ modules: modules.map((m) => m.name) }, "modules loaded");

const siteId = await ctx.getSiteId();
await syncSchedules(db, siteId, modules);
const scheduler = startScheduler(ctx, ctx.getSiteId);

const worker = createWorker({
  db,
  workerId: `${hostname()}:${process.pid}`,
  concurrency: config.workerConcurrency,
  pollMs: config.workerPollMs,
  log,
  // Shutdown budget: 25s waiting for running jobs + 10s for aborted handlers to return = 35s.
  // docker-compose.yml gives the worker stop_grace_period: 40s. Keep the sum below that.
  shutdownGraceMs: 25_000,
  abortGraceMs: 10_000,
});

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, "worker stopping");
  scheduler.stop();
  await worker.stop();
  await pool.end();
  process.exit(0);
};
process.off("SIGTERM", stopEarly);
process.off("SIGINT", stopEarly);
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
// A signal that came in between the wait and the handlers above.
if (stopWaiting.signal.aborted) await shutdown("SIGTERM");

await worker.start();
