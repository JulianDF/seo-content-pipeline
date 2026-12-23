import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessions, users } from "../src/db/schema.js";
import { ADMIN_PASSWORD, loginCookie, setupApp, type TestDb } from "./auth-helpers.js";
import { createTestDb } from "./db.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

async function create(
  app: Awaited<ReturnType<typeof setupApp>>["app"],
  cookie: string,
  username: string,
  role: "admin" | "editor" = "editor",
) {
  return app.inject({
    method: "POST",
    url: "/api/users",
    headers: { cookie },
    payload: { username, password: "editor-password-1", role },
  });
}

describe("user management", () => {
  it("enforces admin-only access and never leaks hashes", async () => {
    const { app } = await setupApp(t);
    const admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const made = await create(app, admin, "ed1");
    expect(made.statusCode).toBe(201);
    const dup = await create(app, admin, "ed1");
    expect(dup.statusCode).toBe(409);
    const short = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: admin },
      payload: { username: "x1", password: "short", role: "editor" },
    });
    expect(short.statusCode).toBe(400);

    const list = await app.inject({ method: "GET", url: "/api/users", headers: { cookie: admin } });
    expect(list.statusCode).toBe(200);
    expect(list.json().users.map((u: { username: string }) => u.username)).toEqual(
      expect.arrayContaining(["admin", "ed1"]),
    );
    for (const body of [list.body, made.body]) {
      expect(body).not.toContain("password_hash");
      expect(body).not.toContain("passwordHash");
      expect(body).not.toContain("scrypt$");
    }

    const editor = await loginCookie(app, "ed1", "editor-password-1");
    const forbidden = await app.inject({
      method: "GET",
      url: "/api/users",
      headers: { cookie: editor },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ error: "forbidden" });
    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: editor },
    });
    expect(me.body).not.toContain("scrypt$");
    await app.close();
  });

  it("deletes users with their sessions, but not self or the bootstrap admin", async () => {
    const { app } = await setupApp(t);
    const admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const made = await create(app, admin, "ed2");
    const id = made.json().user.id as string;
    const editor = await loginCookie(app, "ed2", "editor-password-1");
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: editor } }))
        .statusCode,
    ).toBe(200);

    const del = await app.inject({
      method: "DELETE",
      url: `/api/users/${id}`,
      headers: { cookie: admin },
      payload: {},
    });
    expect(del.statusCode).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: editor } }))
        .statusCode,
    ).toBe(401);
    expect(await t.db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);

    const [adminRow] = await t.db.select().from(users).where(eq(users.username, "admin"));
    const self = await app.inject({
      method: "DELETE",
      url: `/api/users/${adminRow?.id}`,
      headers: { cookie: admin },
      payload: {},
    });
    expect(self.statusCode).toBe(409);

    await create(app, admin, "admin2", "admin");
    const second = await loginCookie(app, "admin2", "editor-password-1");
    const boot = await app.inject({
      method: "DELETE",
      url: `/api/users/${adminRow?.id}`,
      headers: { cookie: second },
      payload: {},
    });
    expect(boot.statusCode).toBe(409);
    expect(boot.json()).toEqual({ error: "cannot_delete_bootstrap_admin" });
    await app.close();
  });

  it("changes passwords with the right rules and revokes sessions", async () => {
    const { app } = await setupApp(t);
    const admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const made = await create(app, admin, "ed3");
    const id = made.json().user.id as string;
    const editor = await loginCookie(app, "ed3", "editor-password-1");
    const other = await loginCookie(app, "ed3", "editor-password-1");

    const noCurrent = await app.inject({
      method: "POST",
      url: `/api/users/${id}/password`,
      headers: { cookie: editor },
      payload: { password: "another-password-2" },
    });
    expect(noCurrent.statusCode).toBe(403);
    const wrong = await app.inject({
      method: "POST",
      url: `/api/users/${id}/password`,
      headers: { cookie: editor },
      payload: { password: "another-password-2", currentPassword: "nope-nope-nope" },
    });
    expect(wrong.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: `/api/users/${id}/password`,
      headers: { cookie: editor },
      payload: { password: "another-password-2", currentPassword: "editor-password-1" },
    });
    expect(ok.statusCode).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: other } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: editor } }))
        .statusCode,
    ).toBe(200);

    const peer = await create(app, admin, "ed4");
    const peerCookie = await loginCookie(app, "ed4", "editor-password-1");
    const cross = await app.inject({
      method: "POST",
      url: `/api/users/${peer.json().user.id}/password`,
      headers: { cookie: editor },
      payload: { password: "another-password-3", currentPassword: "another-password-2" },
    });
    expect(cross.statusCode).toBe(403);
    const byAdmin = await app.inject({
      method: "POST",
      url: `/api/users/${peer.json().user.id}/password`,
      headers: { cookie: admin },
      payload: { password: "another-password-3" },
    });
    expect(byAdmin.statusCode).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: peerCookie } }))
        .statusCode,
    ).toBe(401);

    const [adminRow] = await t.db.select().from(users).where(eq(users.username, "admin"));
    const env = await app.inject({
      method: "POST",
      url: `/api/users/${adminRow?.id}/password`,
      headers: { cookie: admin },
      payload: { password: "another-password-9", currentPassword: ADMIN_PASSWORD },
    });
    expect(env.statusCode).toBe(409);
    await app.close();
  });
});
