import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureAdminUser } from "./auth/bootstrap.js";
import { getSiteId } from "./auth/site.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { ensureDefaultSite } from "./db/ensure-site.js";
import { runMigrations } from "./db/migrate.js";
import { buildApp } from "./http/app.js";
import { loadModules } from "./modules/loader.js";
import { syncSchedules } from "./scheduler/scheduler.js";

const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl);

await runMigrations(db);
await ensureDefaultSite(db);
const admin = await ensureAdminUser(db, config);
if (admin.created) console.info(`Created admin user "${config.adminUsername}".`);
if (admin.passwordUpdated) console.info("Admin password updated from ADMIN_PASSWORD.");

const here = dirname(fileURLToPath(import.meta.url));
// Only the built web folder is ever served, never the project root.
const webDir = resolve(here, "../../web/dist");

const modules = await loadModules();
// Idempotent. Also done by the worker. Doing it here lets the schedule list show before the worker starts.
await syncSchedules(db, await getSiteId(db), modules);

const app = await buildApp({ config, db, webDir, modules });
app.log.info({ modules: modules.map((m) => m.name) }, "modules loaded");

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: config.port, host: "0.0.0.0" });
