import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pino } from "pino";
import { ensureAdminUser } from "./auth/bootstrap.js";
import { getSiteId } from "./auth/site.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { ensureDefaultSite } from "./db/ensure-site.js";
import { runMigrations } from "./db/migrate.js";
import { buildApp } from "./http/app.js";
import { describeUnknownError } from "./log-safe.js";
import { loadModules } from "./modules/loader.js";
import { syncSchedules } from "./scheduler/scheduler.js";

const config = loadConfig();
const log = pino({ level: config.logLevel });
const { db, pool } = createDb(config.databaseUrl, (err) =>
  log.error({ err: describeUnknownError(err) }, "database connection lost"),
);

await runMigrations(db);
await ensureDefaultSite(db);
const admin = await ensureAdminUser(db, config);
if (admin.created) console.info(`Created admin user "${config.adminUsername}".`);
if (admin.passwordUpdated) console.info("Admin password updated from ADMIN_PASSWORD.");
if (admin.reEnabled) console.info(`Admin user "${config.adminUsername}" was enabled again.`);
if (admin.stillDisabled) {
  console.warn(
    `Admin user "${config.adminUsername}" is disabled. An admin can enable it in Settings, Users, ` +
      "or change ADMIN_PASSWORD and restart.",
  );
}
const baseHost = new URL(config.baseUrl).hostname;
if (config.baseUrl.startsWith("http:") && !["localhost", "127.0.0.1", "[::1]"].includes(baseHost)) {
  console.warn(
    "APP_BASE_URL is not https, so passwords and session cookies cross the network unprotected. " +
      "Put a TLS reverse proxy in front of the app before you expose it.",
  );
}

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
