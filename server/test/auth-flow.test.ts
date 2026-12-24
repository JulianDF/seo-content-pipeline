import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureAdminUser } from "../src/auth/bootstrap.js";
import { verifyPassword } from "../src/auth/password.js";
import { hashToken, SESSION_TTL_MS } from "../src/auth/sessions.js";
import { events, sessions, users } from "../src/db/schema.js";
import {
  ADMIN_PASSWORD,
  cookieFrom,
  login,
  loginCookie,
  setupApp,
  type TestDb,
} from "./auth-helpers.js";
import { createTestDb } from "./db.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

describe("admin bootstrap", () => {
  it("is idempotent and rotates the password from the environment", async () => {
    const { app, config } = await setupApp(t);
    const first = await t.db.select().from(users).where(eq(users.username, "admin"));
    expect(first).toHaveLength(1);
    expect(first[0]?.role).toBe("admin");
    expect(await ensureAdminUser(t.db, config)).toMatchObject({
      created: false,
      passwordUpdated: false,
    });
    const same = await t.db.select().from(users).where(eq(users.username, "admin"));
    expect(same[0]?.passwordHash).toBe(first[0]?.passwordHash);

    const cookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const res = await ensureAdminUser(t.db, { ...config, adminPassword: "a-brand-new-password" });
    expect(res.passwordUpdated).toBe(true);
    const [row] = await t.db.select().from(users).where(eq(users.username, "admin"));
    expect(await verifyPassword("a-brand-new-password", row?.passwordHash ?? "")).toBe(true);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
    await ensureAdminUser(t.db, config);
    await app.close();
  });
});

describe("login, session and logout", () => {
  it("sets a hardened cookie and stores only the token hash", async () => {
    const { app } = await setupApp(t);
    const res = await login(app, "admin", ADMIN_PASSWORD);
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ username: "admin", role: "admin" });
    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).not.toMatch(/Secure/i);
    const token = cookieFrom(res).split("=")[1] ?? "";
    const stored = await t.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, hashToken(token)));
    expect(stored).toHaveLength(1);
    expect(await t.db.select().from(sessions).where(eq(sessions.id, token))).toHaveLength(0);
    await app.close();
  });

  it("marks the cookie Secure for https base URLs", async () => {
    const { app } = await setupApp(t, {
      APP_BASE_URL: "https://example.test",
      TRUST_PROXY: "1",
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: ADMIN_PASSWORD },
      headers: { origin: "https://example.test" },
    });
    expect(String(res.headers["set-cookie"])).toMatch(/Secure/i);
    await app.close();
  });

  it("answers wrong password and unknown user identically", async () => {
    const { app } = await setupApp(t);
    const a = await login(app, "admin", "wrong-password-xx", "10.0.0.1");
    const b = await login(app, "nobody", "wrong-password-xx", "10.0.0.2");
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.body).toBe(b.body);
    expect(a.json()).toEqual({ error: "invalid_credentials" });
    await app.close();
  });

  it("slides expiry on use at most once a minute and rejects expired sessions", async () => {
    const { app } = await setupApp(t);
    const cookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const id = hashToken(cookie.split("=")[1] ?? "");
    const old = new Date(Date.now() - 5 * 60 * 1000);
    await t.db
      .update(sessions)
      .set({ lastSeenAt: old, expiresAt: new Date(Date.now() + 1000 * 3600) })
      .where(eq(sessions.id, id));
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.headers["set-cookie"]).toBeDefined();
    const [renewed] = await t.db.select().from(sessions).where(eq(sessions.id, id));
    expect(renewed?.expiresAt.getTime()).toBeGreaterThan(Date.now() + SESSION_TTL_MS - 5000);
    const seen = renewed?.lastSeenAt.getTime();
    const again = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(again.headers["set-cookie"]).toBeUndefined();
    const [unchanged] = await t.db.select().from(sessions).where(eq(sessions.id, id));
    expect(unchanged?.lastSeenAt.getTime()).toBe(seen);

    await t.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, id));
    const expired = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(expired.statusCode).toBe(401);
    expect(await t.db.select().from(sessions).where(eq(sessions.id, id))).toHaveLength(0);
    await app.close();
  });

  it("deletes expired rows at login", async () => {
    const { app } = await setupApp(t);
    const [admin] = await t.db.select().from(users).where(eq(users.username, "admin"));
    await t.db.insert(sessions).values({
      id: "stale-session-row",
      userId: admin?.id ?? "",
      expiresAt: new Date(Date.now() - 1000),
    });
    await loginCookie(app, "admin", ADMIN_PASSWORD);
    expect(
      await t.db.select().from(sessions).where(eq(sessions.id, "stale-session-row")),
    ).toHaveLength(0);
    await app.close();
  });

  it("logout removes the session and records events", async () => {
    const { app } = await setupApp(t);
    const cookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const out = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie },
      payload: {},
    });
    expect(out.statusCode).toBe(204);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
    const types = (await t.db.select().from(events)).map((e) => e.type);
    expect(types).toEqual(
      expect.arrayContaining(["auth.login_succeeded", "auth.login_failed", "auth.logout"]),
    );
    const failed = (await t.db.select().from(events)).filter((e) => e.type === "auth.login_failed");
    expect(JSON.stringify(failed)).not.toContain("wrong-password");
    // A password typed into the username field must not end up in the audit log.
    await login(app, "my-secret-typed-here", "x", "10.9.9.8");
    const all = await t.db.select().from(events);
    expect(JSON.stringify(all)).not.toContain("my-secret-typed-here");
    await app.close();
  });
});

describe("login throttling", () => {
  it("blocks after 5 failures for the same username and IP only", async () => {
    const { app } = await setupApp(t);
    for (let i = 0; i < 5; i++) {
      expect((await login(app, "admin", "wrong-password-xx", "10.9.9.9")).statusCode).toBe(401);
    }
    const blocked = await login(app, "admin", ADMIN_PASSWORD, "10.9.9.9");
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect((await login(app, "admin", ADMIN_PASSWORD, "10.9.9.10")).statusCode).toBe(200);
    await app.close();
  });
});

describe("guards and CSRF", () => {
  it("returns 401 without a session", async () => {
    const { app } = await setupApp(t);
    const res = await app.inject({ method: "GET", url: "/api/users" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthenticated" });
    await app.close();
  });

  it("rejects bad Origin, missing content type and cross-site fetches", async () => {
    const { app } = await setupApp(t);
    const base = {
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "a", password: "b" },
    } as const;
    const evil = await app.inject({ ...base, headers: { origin: "https://evil.test" } });
    expect(evil.statusCode).toBe(403);
    expect(evil.json()).toEqual({ error: "bad_origin" });
    const noType = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: "a=b",
      headers: { "content-type": "text/plain" },
    });
    expect(noType.statusCode).toBe(403);
    const form = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      payload: "a=b",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(form.statusCode).toBe(403);
    const cross = await app.inject({ ...base, headers: { "sec-fetch-site": "cross-site" } });
    expect(cross.statusCode).toBe(403);
    const same = await app.inject({
      ...base,
      headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" },
    });
    expect(same.statusCode).toBe(401);
    await app.close();
  });

  it("sets security headers including a same-origin CSP", async () => {
    const { app } = await setupApp(t);
    const res = await app.inject({ method: "GET", url: "/api/health" });
    const csp = String(res.headers["content-security-policy"]);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    await app.close();
  });
});
