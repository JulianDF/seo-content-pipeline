import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionCookieName } from "../src/auth/sessions.js";
import { parseConfig } from "../src/config.js";
import { sessions, users } from "../src/db/schema.js";
import { ADMIN_PASSWORD, login, loginCookie, setupApp, type TestDb } from "./auth-helpers.js";
import { createTestDb } from "./db.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

describe("disable and enable users", () => {
  it("disables a user, drops sessions, blocks login, and re-enables", async () => {
    const { app } = await setupApp(t);
    const admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const made = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: admin },
      payload: { username: "ed9", password: "editor-password-1", role: "editor" },
    });
    const id = (made.json() as { user: { id: string } }).user.id;
    const edCookie = await loginCookie(app, "ed9", "editor-password-1");
    const me = () =>
      app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: edCookie } });
    expect((await me()).statusCode).toBe(200);

    const post = (cookie: string, path: string) =>
      app.inject({ method: "POST", url: path, headers: { cookie }, payload: {} });

    expect((await post(edCookie, `/api/users/${id}/disable`)).statusCode).toBe(403);
    const dis = await post(admin, `/api/users/${id}/disable`);
    expect(dis.statusCode).toBe(200);
    expect(dis.json()).toMatchObject({ user: { id, disabled: true } });
    expect(await t.db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);
    expect((await me()).statusCode).toBe(401);

    const bad = await login(app, "ed9", "editor-password-1");
    const unknown = await login(app, "nobody-here", "editor-password-1");
    expect(bad.statusCode).toBe(401);
    expect(bad.json()).toEqual(unknown.json());

    const list = await app.inject({ method: "GET", url: "/api/users", headers: { cookie: admin } });
    const users1 = (list.json() as { users: { username: string; disabled: boolean }[] }).users;
    expect(users1.find((u) => u.username === "ed9")?.disabled).toBe(true);
    expect(users1.find((u) => u.username === "admin")?.disabled).toBe(false);

    const en = await post(admin, `/api/users/${id}/enable`);
    expect(en.statusCode).toBe(200);
    expect(en.json()).toMatchObject({ user: { id, disabled: false } });
    expect((await login(app, "ed9", "editor-password-1")).statusCode).toBe(200);
  });

  it("rejects an existing session when the user is disabled directly in the database", async () => {
    const { app } = await setupApp(t);
    const admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
    await app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: admin },
      payload: { username: "ed10", password: "editor-password-1", role: "editor" },
    });
    const cookie = await loginCookie(app, "ed10", "editor-password-1");
    await t.db.update(users).set({ disabledAt: new Date() }).where(eq(users.username, "ed10"));
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it("refuses to disable yourself, and 404/400 on bad ids", async () => {
    const { app } = await setupApp(t);
    const admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const [self] = await t.db.select().from(users).where(eq(users.username, "admin"));
    const post = (path: string) =>
      app.inject({ method: "POST", url: path, headers: { cookie: admin }, payload: {} });
    const res = await post(`/api/users/${self?.id}/disable`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "cannot_disable_self" });
    expect((await post("/api/users/00000000-0000-4000-8000-000000000000/disable")).statusCode).toBe(
      404,
    );
    expect((await post("/api/users/00000000-0000-4000-8000-000000000000/enable")).statusCode).toBe(
      404,
    );
    expect((await post("/api/users/not-a-uuid/disable")).statusCode).toBe(400);
  });
});

describe("session cookie name", () => {
  const base = { DATABASE_URL: "postgres://x", APP_SECRET: "x".repeat(32), ADMIN_PASSWORD };

  it("uses the plain name in production and test", () => {
    expect(sessionCookieName(parseConfig({ ...base, APP_PORT: "4000" }))).toBe("scp_session");
    expect(sessionCookieName(parseConfig({ ...base, NODE_ENV: "test", APP_PORT: "4000" }))).toBe(
      "scp_session",
    );
  });

  it("adds the port in development, and the app uses it end to end", async () => {
    expect(
      sessionCookieName(parseConfig({ ...base, NODE_ENV: "development", APP_PORT: "4000" })),
    ).toBe("scp_session_4000");
    const { app } = await setupApp(t, { NODE_ENV: "development", APP_PORT: "4123" });
    const res = await login(app, "admin", ADMIN_PASSWORD);
    expect(String(res.headers["set-cookie"])).toMatch(/^scp_session_4123=/);
    const cookie = String(res.headers["set-cookie"]).split(";")[0] ?? "";
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    const plain = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookie.replace("scp_session_4123", "scp_session") },
    });
    expect(plain.statusCode).toBe(401);
  });
});
