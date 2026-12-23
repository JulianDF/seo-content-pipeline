import { hostname } from "node:os";
import { pino } from "pino";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { createWorker } from "./jobs/worker.js";
import { createAppContext } from "./modules/context.js";
import { loadModules } from "./modules/loader.js";
import { startScheduler, syncSchedules } from "./scheduler/scheduler.js";

const config = loadConfig();
const log = pino({ level: config.logLevel });
const { db, pool } = createDb(config.databaseUrl);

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
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await worker.start();
