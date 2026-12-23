import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeUnknownError } from "../src/log-safe.js";
import { ADMIN_PASSWORD, loginCookie, setupApp, type TestDb } from "./auth-helpers.js";
import { createTestDb } from "./db.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

describe("error handler", () => {
  it("returns a fixed 500 body that never carries SQL or parameters", async () => {
    const { app } = await setupApp(t);
    app.get("/api/test/boom", async () => {
      // A NUL character makes Postgres reject the bound parameter.
      await t.db.execute(sql`select ${"secret\u0000value"}::text`);
      return {};
    });
    const res = await app.inject({ method: "GET", url: "/api/test/boom" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal" });
    expect(res.body).not.toContain("select");
    expect(res.body).not.toContain("secret");
    await app.close();
  });

  it("accepts a DELETE with a JSON content type and no body, but not an empty POST", async () => {
    const { app } = await setupApp(t);
    app.delete("/api/test/thing", async (req) => ({ body: req.body ?? null }));
    app.post("/api/test/thing", async () => ({}));
    const del = await app.inject({
      method: "DELETE",
      url: "/api/test/thing",
      headers: { "content-type": "application/json" },
    });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ body: null });
    const delWithBody = await app.inject({
      method: "DELETE",
      url: "/api/test/thing",
      headers: { "content-type": "application/json" },
      payload: "{}",
    });
    expect(delWithBody.json()).toEqual({ body: {} });
    const post = await app.inject({
      method: "POST",
      url: "/api/test/thing",
      headers: { "content-type": "application/json" },
    });
    expect(post.statusCode).toBe(400);
    await app.close();
  });

  it("keeps the status of 4xx errors with a safe body", async () => {
    const { app } = await setupApp(t);
    const badJson = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json()).toEqual({ error: "invalid_request" });
    await app.close();
  });

  it("rejects NUL characters in login and user creation with 400", async () => {
    const { app } = await setupApp(t);
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "a\u0000b", password: "whatever-long-password" },
    });
    expect(res.statusCode).toBe(400);
    const cookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const made = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie },
      payload: { username: "nul-user", password: "long-password\u0000-1", role: "editor" },
    });
    expect(made.statusCode).toBe(400);
    await app.close();
  });

  it("never puts query parameters into what is logged", () => {
    const err = Object.assign(
      new Error("Failed query: select * from users where username = $1\nparams: hunter2-secret"),
      { params: ["hunter2-secret"], query: "select 1", code: "22021" },
    );
    const logged = JSON.stringify(describeUnknownError(err));
    expect(logged).not.toContain("hunter2-secret");
    expect(logged).toContain("Failed query");
    expect(logged).toContain("22021");
    const wrapped = new Error("outer", { cause: err });
    expect(JSON.stringify(describeUnknownError(wrapped))).not.toContain("hunter2-secret");
  });
});

describe("usage dates", () => {
  it("rejects out-of-range dates with 400", async () => {
    const { app } = await setupApp(t);
    const cookie = await loginCookie(app, "admin", ADMIN_PASSWORD);
    for (const q of ["from=99999-01-01", "to=99999-01-01", "from=not-a-date"]) {
      const res = await app.inject({ method: "GET", url: `/api/usage?${q}`, headers: { cookie } });
      expect(res.statusCode, q).toBe(400);
    }
    const ok = await app.inject({
      method: "GET",
      url: "/api/usage?from=2026-01-01&to=2026-02-01",
      headers: { cookie },
    });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });
});
