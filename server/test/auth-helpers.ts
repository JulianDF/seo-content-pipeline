import type { FastifyInstance } from "fastify";
import { ensureAdminUser } from "../src/auth/bootstrap.js";
import { type Config, parseConfig } from "../src/config.js";
import { ensureDefaultSite } from "../src/db/ensure-site.js";
import { buildApp } from "../src/http/app.js";
import type { createTestDb } from "./db.js";

export type TestDb = Awaited<ReturnType<typeof createTestDb>>;
export const ADMIN_PASSWORD = "correct-horse-battery";

export function testConfig(t: TestDb, extra: Record<string, string> = {}): Config {
  return parseConfig({
    DATABASE_URL: t.url,
    APP_SECRET: "x".repeat(32),
    ADMIN_PASSWORD,
    LOG_LEVEL: "silent",
    ...extra,
  });
}

export async function setupApp(
  t: TestDb,
  extra: Record<string, string> = {},
): Promise<{ app: FastifyInstance; config: Config }> {
  const config = testConfig(t, extra);
  await ensureDefaultSite(t.db);
  await ensureAdminUser(t.db, config);
  const app = await buildApp({ config, db: t.db });
  return { app, config };
}

export function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== "string") throw new Error("no set-cookie header");
  return (first.split(";")[0] ?? "").trim();
}

export async function login(app: FastifyInstance, username: string, password: string, ip?: string) {
  return app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
    remoteAddress: ip,
  });
}

export async function loginCookie(app: FastifyInstance, username: string, password: string) {
  const res = await login(app, username, password);
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.statusCode}`);
  return cookieFrom(res);
}
