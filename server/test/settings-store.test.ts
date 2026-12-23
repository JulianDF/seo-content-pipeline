import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { providerCredentials } from "../src/db/schema.js";
import { deleteKey, listKeys, resolveKey, storeKey } from "../src/settings/credentials.js";
import {
  getSetting,
  InvalidSettingError,
  setSetting,
  UnknownSettingError,
} from "../src/settings/store.js";
import { createTestDb } from "./db.js";
import { insertSite, testConfig } from "./llm-helpers.js";

let t: Awaited<ReturnType<typeof createTestDb>>;
let siteId: string;
beforeAll(async () => {
  t = await createTestDb();
  siteId = await insertSite(t.db);
});
afterAll(async () => {
  await t.cleanup();
});

describe("settings store", () => {
  it("returns defaults when nothing is stored", async () => {
    expect(await getSetting(t.db, siteId, "outline_review")).toEqual({ enabled: false });
    expect(await getSetting(t.db, siteId, "usage_limit")).toEqual({ monthly_usd: null });
    expect(await getSetting(t.db, siteId, "pricing")).toEqual({});
  });

  it("validates and stores values", async () => {
    await setSetting(t.db, siteId, "outline_review", { enabled: true });
    expect(await getSetting(t.db, siteId, "outline_review")).toEqual({ enabled: true });
    await setSetting(t.db, siteId, "pricing", {
      m1: { input_per_mtok: 1, output_per_mtok: 2, cached_input_per_mtok: 0.1 },
    });
    expect((await getSetting(t.db, siteId, "pricing")).m1?.output_per_mtok).toBe(2);
  });

  it("rejects bad values and unknown keys", async () => {
    await expect(
      setSetting(t.db, siteId, "usage_limit", { monthly_usd: -1 }),
    ).rejects.toBeInstanceOf(InvalidSettingError);
    await expect(
      setSetting(t.db, siteId, "outline_review", { enabled: "yes" }),
    ).rejects.toBeInstanceOf(InvalidSettingError);
    await expect(setSetting(t.db, siteId, "nope", {})).rejects.toBeInstanceOf(UnknownSettingError);
  });
});

describe("credentials", () => {
  const ENV_KEY = "sk-env-key-aaaa1111";
  const SETTINGS_KEY = "sk-settings-key-bbbb2222";

  it("uses the env key when no Settings key exists, and Settings wins once set", async () => {
    const deps = { db: t.db, config: testConfig(t.url, { ANTHROPIC_API_KEY: ENV_KEY }) };
    expect(await resolveKey(deps, siteId, "anthropic")).toEqual({ key: ENV_KEY, source: "env" });
    expect(await resolveKey(deps, siteId, "openai")).toBeNull();

    await storeKey(deps, siteId, "anthropic", SETTINGS_KEY);
    expect(await resolveKey(deps, siteId, "anthropic")).toEqual({
      key: SETTINGS_KEY,
      source: "settings",
    });

    // Replace
    await storeKey(deps, siteId, "anthropic", "sk-replaced-cccc3333");
    expect((await resolveKey(deps, siteId, "anthropic"))?.key).toBe("sk-replaced-cccc3333");

    // Stored encrypted
    const rows = await t.db.select().from(providerCredentials);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ciphertext).not.toContain("replaced");
    expect(rows[0]?.last4).toBe("3333");

    // Delete returns to env
    expect(await deleteKey(deps, siteId, "anthropic")).toBe(true);
    expect(await deleteKey(deps, siteId, "anthropic")).toBe(false);
    expect(await resolveKey(deps, siteId, "anthropic")).toEqual({ key: ENV_KEY, source: "env" });
  });

  it("listing never contains a key or ciphertext", async () => {
    const deps = { db: t.db, config: testConfig(t.url, { OPENAI_API_KEY: ENV_KEY }) };
    await storeKey(deps, siteId, "anthropic", SETTINGS_KEY);
    const list = await listKeys(deps, siteId);
    expect(list).toEqual([
      {
        provider: "anthropic",
        source: "settings",
        last4: "2222",
        updated_at: expect.any(String),
        problem: null,
      },
      { provider: "openai", source: "env", last4: "1111", updated_at: null, problem: null },
    ]);
    const [row] = await t.db.select().from(providerCredentials);
    const text = JSON.stringify(list);
    expect(text).not.toContain(SETTINGS_KEY);
    expect(text).not.toContain(ENV_KEY);
    expect(text).not.toContain(row?.ciphertext ?? "missing");
  });
});
