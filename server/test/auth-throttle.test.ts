import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { events } from "../src/db/schema.js";
import { ADMIN_PASSWORD, setupApp, type TestDb } from "./auth-helpers.js";
import { createTestDb } from "./db.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

const failedEvents = async () =>
  (await t.db.select().from(events).where(eq(events.type, "auth.login_failed"))).length;

async function attempt(
  app: Awaited<ReturnType<typeof setupApp>>["app"],
  username: string,
  password: string,
  ip: string,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
    remoteAddress: ip,
    headers,
  });
}

describe("login throttle", () => {
  it("counts parallel attempts, so most of a burst is refused without hashing", async () => {
    const { app } = await setupApp(t);
    const before = await failedEvents();
    const results = await Promise.all(
      Array.from({ length: 40 }, () => attempt(app, "admin", "wrong-password-xx", "10.1.1.1")),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(35);
    // Rejected attempts write no events row.
    expect((await failedEvents()) - before).toBe(5);
    await app.close();
  });

  it("limits one IP across usernames", async () => {
    const { app } = await setupApp(t);
    const before = await failedEvents();
    const results = await Promise.all(
      Array.from({ length: 35 }, (_, i) =>
        attempt(app, `user${i}`, "wrong-password-xx", "10.2.2.2"),
      ),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(30);
    expect(codes.filter((c) => c === 429)).toHaveLength(5);
    expect((await failedEvents()) - before).toBe(30);
    // Even the real admin is refused from that IP, and fine from another.
    expect((await attempt(app, "admin", ADMIN_PASSWORD, "10.2.2.2")).statusCode).toBe(429);
    expect((await attempt(app, "admin", ADMIN_PASSWORD, "10.2.2.3")).statusCode).toBe(200);
    await app.close();
  });

  it("releases the slot on success, so correct logins never lock the user out", async () => {
    const { app } = await setupApp(t);
    for (let i = 0; i < 8; i++) {
      expect((await attempt(app, "admin", ADMIN_PASSWORD, "10.3.3.3")).statusCode).toBe(200);
    }
    await app.close();
  });

  it("ignores X-Forwarded-For unless TRUST_PROXY is set", async () => {
    const { app } = await setupApp(t);
    for (let i = 0; i < 5; i++) {
      await attempt(app, "admin", "wrong-password-xx", "10.4.4.4", {
        "x-forwarded-for": `9.9.9.${i}`,
      });
    }
    const res = await attempt(app, "admin", ADMIN_PASSWORD, "10.4.4.4", {
      "x-forwarded-for": "9.9.9.99",
    });
    expect(res.statusCode).toBe(429);
    await app.close();
  });

  it("uses the forwarded client IP when TRUST_PROXY is a hop count", async () => {
    const { app } = await setupApp(t, { TRUST_PROXY: "1" });
    for (let i = 0; i < 5; i++) {
      await attempt(app, "admin", "wrong-password-xx", "10.5.5.5", {
        "x-forwarded-for": "7.7.7.7",
      });
    }
    const blocked = await attempt(app, "admin", ADMIN_PASSWORD, "10.5.5.5", {
      "x-forwarded-for": "7.7.7.7",
    });
    expect(blocked.statusCode).toBe(429);
    const other = await attempt(app, "admin", ADMIN_PASSWORD, "10.5.5.5", {
      "x-forwarded-for": "7.7.7.8",
    });
    expect(other.statusCode).toBe(200);
    await app.close();
  });
});
