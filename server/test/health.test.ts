import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { buildApp } from "../src/http/app.js";
import { createTestDb } from "./db.js";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

describe("GET /api/health", () => {
  it("reports ok and db true", async () => {
    const config = parseConfig({
      DATABASE_URL: t.url,
      APP_SECRET: "x".repeat(32),
      ADMIN_PASSWORD: "a-long-enough-password",
      LOG_LEVEL: "silent",
    });
    const app = await buildApp({ config, db: t.db });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, db: true });
    await app.close();
  });
});
