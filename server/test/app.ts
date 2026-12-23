import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { pino } from "pino";
import { ensureAdminUser } from "../src/auth/bootstrap.js";
import { hashPassword } from "../src/auth/password.js";
import { type Config, parseConfig } from "../src/config.js";
import type { Db } from "../src/db/client.js";
import { ensureDefaultSite } from "../src/db/ensure-site.js";
import { sites, users } from "../src/db/schema.js";
import { buildApp } from "../src/http/app.js";
import { claimNext } from "../src/jobs/queue.js";
import { resetHandlers, runJob } from "../src/jobs/runner.js";
import { createFakeAdapter, type FakeAdapter } from "../src/llm/providers/fake.js";
import type { AdapterMap } from "../src/llm/types.js";
import { createAppContext } from "../src/modules/context.js";
import { loadModules } from "../src/modules/loader.js";
import type { AppContext, AppModule } from "../src/modules/types.js";
import { syncSchedules } from "../src/scheduler/scheduler.js";
import { createTestDb } from "./db.js";

export const TEST_ADMIN_PASSWORD = "correct-horse-battery";
export const TEST_EDITOR_USERNAME = "editor";
export const TEST_EDITOR_PASSWORD = "editor-battery-staple";

export type Role = "admin" | "editor" | "anon";

export type TestAppOptions = {
  /** Extra environment values for parseConfig (for example `MEDIA_DIR`). */
  env?: Record<string, string>;
  /** Use these modules instead of every folder in `src/modules/`. */
  modules?: AppModule[];
  /** Set false to start with no provider keys, so no model role is usable. Default true. */
  providerKeys?: boolean;
};

export type TestApp = {
  app: FastifyInstance;
  db: Db;
  config: Config;
  ctx: AppContext;
  siteId: string;
  modules: AppModule[];
  /** Fake adapters. `anthropic` serves text, `openai` serves text, embeddings and images. */
  fake: { anthropic: FakeAdapter; openai: FakeAdapter };
  admin: { cookie: string; userId: string; username: string };
  editor: { cookie: string; userId: string; username: string };
  /**
   * Sends a JSON request as admin, editor or anonymous. Non-GET requests without a payload send
   * `{}` so the CSRF hook sees a JSON content type.
   */
  request(
    as: Role,
    method: InjectOptions["method"],
    url: string,
    payload?: unknown,
  ): Promise<LightMyRequestResponse>;
  /** Like `request`, for full control (multipart bodies, custom headers). Adds the session cookie. */
  inject(as: Role, opts: InjectOptions): Promise<LightMyRequestResponse>;
  /** Registers every module's job handlers (resets earlier registrations first). */
  registerJobs(): void;
  /** Claims and runs queued jobs until none is due. Call `registerJobs()` first. */
  runJobs(types?: readonly string[]): Promise<number>;
  /** Creates the schedules from every module's definitions, as the worker does at start. */
  syncSchedules(): Promise<void>;
  /** Folder used as MEDIA_DIR. Removed by cleanup. */
  mediaDir: string;
  /** Closes the app and drops the database and media folder. Call in afterAll. */
  cleanup(): Promise<void>;
};

function fakeAdapters(): { adapters: AdapterMap; anthropic: FakeAdapter; openai: FakeAdapter } {
  const anthropic = createFakeAdapter({
    provider: "anthropic",
    capabilities: { embeddings: false, image: false },
  });
  const openai = createFakeAdapter({ provider: "openai" });
  const google = createFakeAdapter({
    provider: "google",
    capabilities: {
      text: false,
      structured: false,
      webSearch: false,
      vision: false,
      embeddings: false,
      image: false,
    },
  });
  return { adapters: { anthropic, openai, google }, anthropic, openai };
}

async function loginCookie(app: FastifyInstance, username: string, password: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
  });
  if (res.statusCode !== 200)
    throw new Error(`test login failed for ${username}: ${res.statusCode}`);
  const raw = res.headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== "string") throw new Error("no session cookie");
  return (first.split(";")[0] ?? "").trim();
}

/**
 * Builds a migrated throwaway database, an app with every module loaded, a logged-in admin and
 * a logged-in editor, and fake model adapters. Needs TEST_DATABASE_URL (set by vitest config).
 * No real network call is made. Pair with `await t.cleanup()` in afterAll.
 */
export async function createTestApp(opts: TestAppOptions = {}): Promise<TestApp> {
  const t = await createTestDb();
  const mediaDir = await mkdtemp(join(tmpdir(), "scp-media-"));
  const keys =
    opts.providerKeys === false
      ? {}
      : { ANTHROPIC_API_KEY: "test-anthropic-key", OPENAI_API_KEY: "test-openai-key" };
  const config = parseConfig({
    DATABASE_URL: t.url,
    APP_SECRET: "x".repeat(32),
    ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    LOG_LEVEL: "silent",
    MEDIA_DIR: mediaDir,
    ...keys,
    ...opts.env,
  });
  await ensureDefaultSite(t.db);
  await ensureAdminUser(t.db, config);
  const [site] = await t.db.select({ id: sites.id }).from(sites).limit(1);
  if (!site) throw new Error("no site");
  const siteId = site.id;

  const editorId = randomUUID();
  await t.db.insert(users).values({
    id: editorId,
    username: TEST_EDITOR_USERNAME,
    passwordHash: await hashPassword(TEST_EDITOR_PASSWORD),
    role: "editor",
  });

  const fakes = fakeAdapters();
  const modules = opts.modules ?? (await loadModules());
  const log = pino({ level: "silent" });
  const app = await buildApp({ config, db: t.db, adapters: fakes.adapters, modules, log });
  const ctx = createAppContext({ db: t.db, config, log, adapters: fakes.adapters });

  const adminCookie = await loginCookie(app, config.adminUsername, TEST_ADMIN_PASSWORD);
  const editorCookie = await loginCookie(app, TEST_EDITOR_USERNAME, TEST_EDITOR_PASSWORD);
  const adminRow = await t.pool.query<{ id: string }>("select id from users where username = $1", [
    config.adminUsername,
  ]);

  const cookies: Record<Role, string | undefined> = {
    admin: adminCookie,
    editor: editorCookie,
    anon: undefined,
  };

  return {
    app,
    db: t.db,
    config,
    ctx,
    siteId,
    modules,
    fake: { anthropic: fakes.anthropic, openai: fakes.openai },
    admin: {
      cookie: adminCookie,
      userId: adminRow.rows[0]?.id ?? "",
      username: config.adminUsername,
    },
    editor: { cookie: editorCookie, userId: editorId, username: TEST_EDITOR_USERNAME },
    mediaDir,
    request(as, method, url, payload) {
      const cookie = cookies[as];
      return app.inject({
        method,
        url,
        // The CSRF hook wants a JSON content type on every state-changing request.
        ...(payload !== undefined || (method !== "GET" && method !== "HEAD")
          ? { payload: (payload ?? {}) as InjectOptions["payload"] }
          : {}),
        ...(cookie ? { headers: { cookie } } : {}),
      });
    },
    inject(as, o) {
      const cookie = cookies[as];
      return app.inject({
        ...o,
        headers: { ...(o.headers ?? {}), ...(cookie ? { cookie } : {}) },
      });
    },
    registerJobs() {
      resetHandlers();
      for (const m of modules) m.registerJobs?.(ctx);
    },
    async runJobs(types) {
      let n = 0;
      for (;;) {
        const job = await claimNext(t.db, "test-worker", types);
        if (!job) return n;
        await runJob({ db: t.db, log, lockId: "test-worker" }, job);
        n += 1;
      }
    },
    syncSchedules: () => syncSchedules(t.db, siteId, modules),
    async cleanup() {
      await app.close();
      resetHandlers();
      await t.cleanup();
      await rm(mediaDir, { recursive: true, force: true });
    },
  };
}

/**
 * Builds a multipart/form-data body for `t.inject(...)`. Text fields come first, then the file,
 * so the server sees the fields before the file part.
 */
export function multipartBody(
  fields: Record<string, string>,
  file?: { name: string; filename: string; data: Buffer | string; contentType?: string },
): { payload: Buffer; headers: { "content-type": string } } {
  const boundary = `----scptest${randomUUID().replaceAll("-", "")}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`),
    );
  }
  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType ?? "application/octet-stream"}\r\n\r\n`,
      ),
      Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data),
      Buffer.from("\r\n"),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}
