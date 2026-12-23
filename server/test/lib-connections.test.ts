import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connections } from "../src/db/schema.js";
import {
  deleteConnection,
  describeConnection,
  getConnection,
  setConnection,
  setConnectionStatus,
} from "../src/lib/connections.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

describe("connections", () => {
  it("returns null when absent", async () => {
    expect(await getConnection(t.ctx, t.siteId, "wordpress")).toBeNull();
    expect(await describeConnection(t.ctx, t.siteId, "wordpress")).toBeNull();
  });

  it("stores the secret encrypted and decrypts it for server use", async () => {
    await setConnection(t.ctx, t.siteId, "wordpress", {
      config: { url: "https://wp.example", user: "bot" },
      secret: "app-password-123",
    });
    const [row] = await t.db.select().from(connections).where(eq(connections.kind, "wordpress"));
    expect(row?.secretCiphertext).toBeTruthy();
    expect(row?.secretCiphertext).not.toContain("app-password-123");
    expect(JSON.stringify(row?.config)).not.toContain("app-password-123");

    const full = await getConnection(t.ctx, t.siteId, "wordpress");
    expect(full?.secret).toBe("app-password-123");
    expect(full?.config).toEqual({ url: "https://wp.example", user: "bot" });
    expect(full?.status).toBe("unknown");
  });

  it("describe never includes the secret", async () => {
    const d = await describeConnection(t.ctx, t.siteId, "wordpress");
    expect(d?.hasSecret).toBe(true);
    expect(JSON.stringify(d)).not.toContain("app-password-123");
    expect(d).not.toHaveProperty("secret");
  });

  it("keeps, replaces and removes the secret, resetting status on change", async () => {
    await setConnectionStatus(t.db, t.siteId, "wordpress", { ok: true });
    expect((await describeConnection(t.ctx, t.siteId, "wordpress"))?.status).toBe("ok");

    await setConnection(t.ctx, t.siteId, "wordpress", { config: { url: "https://wp2.example" } });
    const kept = await getConnection(t.ctx, t.siteId, "wordpress");
    expect(kept?.secret).toBe("app-password-123");
    expect(kept?.status).toBe("unknown");

    await setConnection(t.ctx, t.siteId, "wordpress", { config: {}, secret: "new-secret" });
    expect((await getConnection(t.ctx, t.siteId, "wordpress"))?.secret).toBe("new-secret");

    await setConnection(t.ctx, t.siteId, "wordpress", { config: {}, secret: null });
    expect((await getConnection(t.ctx, t.siteId, "wordpress"))?.secret).toBeNull();
    expect((await describeConnection(t.ctx, t.siteId, "wordpress"))?.hasSecret).toBe(false);
  });

  it("records a failed test and clears the error on success", async () => {
    await setConnectionStatus(t.db, t.siteId, "wordpress", { ok: false, error: "401 from server" });
    let d = await describeConnection(t.ctx, t.siteId, "wordpress");
    expect(d).toMatchObject({ status: "error", lastError: "401 from server" });
    expect(d?.lastCheckedAt).toBeTruthy();
    await setConnectionStatus(t.db, t.siteId, "wordpress", { ok: true });
    d = await describeConnection(t.ctx, t.siteId, "wordpress");
    expect(d).toMatchObject({ status: "ok", lastError: null });
  });

  it("is unique per kind and deletable", async () => {
    await setConnection(t.ctx, t.siteId, "webhook", { config: { a: 1 } });
    await setConnection(t.ctx, t.siteId, "webhook", { config: { a: 2 } });
    const rows = await t.db.select().from(connections).where(eq(connections.kind, "webhook"));
    expect(rows).toHaveLength(1);
    expect(await deleteConnection(t.db, t.siteId, "webhook")).toBe(true);
    expect(await deleteConnection(t.db, t.siteId, "webhook")).toBe(false);
  });
});
