import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureAdminUser } from "../src/auth/bootstrap.js";
import { users } from "../src/db/schema.js";
import { ADMIN_PASSWORD, loginCookie, setupApp, type TestDb, testConfig } from "./auth-helpers.js";
import { createTestDb } from "./db.js";
import { until } from "./jobs-helpers.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

describe("last enabled admin", () => {
  it("refuses to disable the last enabled admin when two admins disable each other at once", async () => {
    const { app } = await setupApp(t);
    const admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const made = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: admin },
      payload: { username: "admin2", password: "editor-password-1", role: "admin" },
    });
    const id2 = (made.json() as { user: { id: string } }).user.id;
    const admin2 = await loginCookie(app, "admin2", "editor-password-1");
    const [first] = await t.db.select().from(users).where(eq(users.username, "admin"));
    const id1 = first?.id as string;

    const post = (cookie: string, id: string) =>
      app.inject({
        method: "POST",
        url: `/api/users/${id}/disable`,
        headers: { cookie },
        payload: {},
      });
    // Hold the admin lock so both requests pass their guards and then queue behind it.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const locked = t.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('users.admins', 0))`);
      await held;
    });
    await until(async () => {
      const r = await t.pool.query(
        "select count(*)::int as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and granted",
      );
      return (r.rows[0]?.n ?? 0) >= 1;
    });
    const pending = Promise.all([post(admin, id2), post(admin2, id1)]);
    await until(async () => {
      const r = await t.pool.query(
        "select count(*)::int as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and not granted",
      );
      return (r.rows[0]?.n ?? 0) >= 2;
    }, 15000);
    release();
    await locked;
    const results = await pending;
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    const refused = results.find((r) => r.statusCode === 409);
    expect(refused?.json()).toEqual({ error: "last_admin" });
    const enabled = await t.db.select().from(users).where(eq(users.role, "admin"));
    expect(enabled.filter((u) => u.disabledAt === null)).toHaveLength(1);
  });

  it("re-enables a disabled bootstrap admin at start when no other admin is left", async () => {
    await setupApp(t);
    await t.db.update(users).set({ disabledAt: new Date() }).where(eq(users.role, "admin"));
    const res = await ensureAdminUser(t.db, testConfig(t));
    expect(res.created).toBe(false);
    const [row] = await t.db.select().from(users).where(eq(users.username, "admin"));
    expect(row?.disabledAt).toBeNull();
    expect(row?.role).toBe("admin");
  });
});
