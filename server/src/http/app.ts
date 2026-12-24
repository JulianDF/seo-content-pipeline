import { existsSync } from "node:fs";
import fastifyCookie from "@fastify/cookie";
import fastifyHelmet from "@fastify/helmet";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { registerCsrfHook } from "../auth/csrf.js";
import { createGuards } from "../auth/guards.js";
import { getSiteId } from "../auth/site.js";
import { LoginThrottle } from "../auth/throttle.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { registerMediaRoute } from "../lib/media.js";
import { registerUpload } from "../lib/upload.js";
import { registerUsageLimitGuard } from "../llm/limit-guard.js";
import type { AdapterMap } from "../llm/types.js";
import { createAppContext } from "../modules/context.js";
import { loadModules } from "../modules/loader.js";
import type { AppModule } from "../modules/types.js";
import { registerErrorHandler } from "./error-handler.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerHealthRoute } from "./routes/health.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerSettingsRoutes } from "./routes/settings.js";
import { registerUserRoutes } from "./routes/users.js";

export type AppDeps = {
  config: Config;
  db: Db;
  /** Absolute path of the built web folder. Omit in tests to skip static serving. */
  webDir?: string;
  /** Replace the real provider adapters (tests). */
  adapters?: AdapterMap;
  /** Replace the discovered modules (tests). Default: every folder in `modules/`. */
  modules?: AppModule[];
  log?: Logger;
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db, webDir } = deps;
  const app: FastifyInstance = Fastify({
    // A number means that many proxy hops. Fastify's types only list the function form.
    trustProxy:
      typeof config.trustProxy === "number"
        ? (_address: string, hop: number) => hop < (config.trustProxy as number)
        : config.trustProxy,
    // Fastify sets no limit on how long a client may take to send its request.
    requestTimeout: 300_000,
    logger: {
      level: config.logLevel,
      redact: ["req.headers.authorization", "req.headers.cookie", "res.headers['set-cookie']"],
    },
  });

  registerErrorHandler(app);
  registerUsageLimitGuard(app, { db, getSiteId });

  await app.register(fastifyCookie);

  const https = config.baseUrl.startsWith("https:");
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        // Only upgrade when the app itself is served over https.
        upgradeInsecureRequests: https ? [] : null,
      },
    },
    strictTransportSecurity: https,
  });
  registerCsrfHook(app, config);
  // API answers hold private data. A route that may be cached sets its own header.
  app.addHook("onRequest", async (req, reply) => {
    if (req.routeOptions.url?.startsWith("/api/")) reply.header("Cache-Control", "no-store");
  });
  allowEmptyJsonDelete(app);

  await registerUpload(app);
  const guards = createGuards({ db, config });
  const ctx = createAppContext({
    db,
    config,
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.adapters ? { adapters: deps.adapters } : {}),
  });

  registerHealthRoute(app, db);
  const throttle = new LoginThrottle();
  registerAuthRoutes(app, { db, config, guards, throttle });
  registerUserRoutes(app, { db, config, guards, throttle });
  registerJobRoutes(app, { db, config, guards, getSiteId });
  registerSettingsRoutes(app, {
    db,
    config,
    guards,
    getSiteId,
    ...(deps.adapters ? { adapters: deps.adapters } : {}),
  });
  registerMediaRoute(app, { config, guards });

  const modules = deps.modules ?? (await loadModules());
  for (const mod of modules) {
    await mod.registerRoutes?.(app, { ...ctx, guards });
  }

  if (webDir) {
    if (!existsSync(webDir)) {
      throw new Error(`Web build folder not found: ${webDir}. Run "npm run build" first.`);
    }
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    // Single page app fallback. API paths never fall back to index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) {
        return reply.sendFile("index.html");
      }
      return reply.code(404).send({ error: "not_found" });
    });
  }

  return app;
}

/**
 * The CSRF hook requires a JSON content type on every state-changing call, and Fastify's JSON
 * parser rejects an empty body. A DELETE has nothing to send, so an empty JSON body is accepted
 * there (as no body). Every other method keeps the default parser and its error.
 */
function allowEmptyJsonDelete(app: FastifyInstance): void {
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    if (req.method === "DELETE" && (body as string).trim() === "") {
      done(null, undefined);
      return;
    }
    parseJson(req, body as string, done);
  });
}
