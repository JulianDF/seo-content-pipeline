import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_NOTIFICATION_SETTINGS } from "@scp/shared/notifications";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobs, notifications, settings } from "../src/db/schema.js";
import { hasHandler, registeredTypes } from "../src/jobs/runner.js";
import { notify as notifyArticle } from "../src/modules/articles/service.js";
import { loadModules } from "../src/modules/loader.js";
import {
  getNotificationSettings,
  setNotificationSettings,
} from "../src/modules/notifications/settings.js";
import { runWatch } from "../src/modules/notifications/watch.js";
import { getSetting, InvalidSettingError, isSettingKey } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";
import { articleRow, jobRow, queueWrite, scripted } from "./articles-helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});

// ---- static scan of enqueue() calls ----

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsFiles(p);
    return p.endsWith(".ts") ? [p] : [];
  });
}

/** The string value of a constant, following relative imports, re-exports and aliases. */
function resolveConst(file: string, name: string, seen = new Set<string>()): string | null {
  const key = `${file}#${name}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const text = readFileSync(file, "utf8");
  const def = new RegExp(String.raw`\bconst\s+${name}\s*(?::[^=]+)?=\s*"([^"]+)"`).exec(text);
  if (def?.[1]) return def[1];
  const imports = text.matchAll(
    /(?:import|export)\s*(?:type\s+)?\{([^}]*)\}\s*from\s*"(\.[^"]+)"/g,
  );
  for (const m of imports) {
    for (const part of (m[1] ?? "").split(",")) {
      const [orig, alias] = part
        .replace(/\btype\s+/, "")
        .split(/\s+as\s+/)
        .map((s) => s.trim());
      if ((alias ?? orig) !== name || !orig) continue;
      const target = resolve(dirname(file), (m[2] ?? "").replace(/\.js$/, ".ts"));
      const v = resolveConst(target, orig, seen);
      if (v) return v;
    }
  }
  return null;
}

function enqueuedTypes(): { type: string; where: string }[] {
  const out: { type: string; where: string }[] = [];
  for (const file of tsFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\benqueue\(/g)) {
      const window = text.slice(m.index, m.index + 600);
      const tm = /\btype:\s*(?:"([^"]+)"|([A-Z][A-Z0-9_]*))/.exec(window);
      if (!tm) continue;
      const where = `${file.slice(SRC.length + 1)}:${text.slice(0, m.index).split("\n").length}`;
      const type = tm[1] ?? (tm[2] ? resolveConst(file, tm[2]) : null);
      out.push({ type: type ?? `<unresolved ${tm[2]}>`, where });
    }
  }
  return out;
}

describe("modules and the worker", () => {
  it("has a registered handler for every job type that any module enqueues", () => {
    const found = enqueuedTypes();
    // The scan must see the known enqueue sites, or it proves nothing.
    expect(found.length).toBeGreaterThanOrEqual(15);
    const missing = found.filter((f) => !hasHandler(f.type));
    expect(missing).toEqual([]);
  });

  it("registers a handler for every schedule's job type, and lists each schedule once", async () => {
    const modules = await loadModules();
    const defs = modules.flatMap((m) => m.schedules ?? []);
    expect(defs.length).toBeGreaterThan(0);
    for (const d of defs) {
      expect(registeredTypes()).toContain(d.jobType);
      expect(d.intervalSeconds).toBeGreaterThanOrEqual(3600);
    }
    expect(new Set(defs.map((d) => d.key)).size).toBe(defs.length);

    await t.syncSchedules();
    await t.syncSchedules();
    const res = await t.request("admin", "GET", "/api/schedules");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { schedules?: { key: string }[] } | { key: string }[];
    const listed = Array.isArray(body) ? body : (body.schedules ?? []);
    const keys = listed.map((s) => s.key).sort();
    expect(keys).toEqual(defs.map((d) => d.key).sort());
  });
});

// ---- notification settings in the registry ----

describe("notification settings", () => {
  it("is a registered setting with the shared defaults", async () => {
    expect(isSettingKey("notification_settings")).toBe(true);
    expect(await getSetting(t.db, t.siteId, "notification_settings")).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS,
    );
    const res = await t.request("admin", "GET", "/api/settings/notification_settings");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      key: "notification_settings",
      value: DEFAULT_NOTIFICATION_SETTINGS,
    });
  });

  it("the notifications module reads and writes through the registry", async () => {
    const value = {
      email_kinds: [],
      webhook_kinds: ["draft_ready" as const],
      digest: "hourly" as const,
    };
    await setNotificationSettings(t.db, t.siteId, value);
    expect(await getSetting(t.db, t.siteId, "notification_settings")).toEqual(value);
    const res = await t.request("admin", "GET", "/api/notifications/settings");
    expect(res.json()).toEqual({ settings: value });

    await t.db
      .update(settings)
      .set({ value: { email_kinds: "all" } })
      .where(and(eq(settings.siteId, t.siteId), eq(settings.key, "notification_settings")));
    await expect(getNotificationSettings(t.db, t.siteId)).rejects.toBeInstanceOf(
      InvalidSettingError,
    );
    await setNotificationSettings(t.db, t.siteId, DEFAULT_NOTIFICATION_SETTINGS);
  });
});

// ---- notifications raised by modules ----

const rowsOf = (kind: string) =>
  t.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.siteId, t.siteId), eq(notifications.kind, kind)));

describe("article notifications", () => {
  it("fan out to an external channel at once", async () => {
    const r = await t.request("admin", "PUT", "/api/notifications/webhook", {
      url: "https://hooks.example.com/in",
    });
    expect(r.statusCode).toBe(200);
    await t.db.delete(jobs).where(eq(jobs.siteId, t.siteId));
    const articleId = "3f1d2c4b-5a6e-4f70-8a9b-0c1d2e3f4a5b";
    await notifyArticle(t.db, {
      siteId: t.siteId,
      kind: "draft_ready",
      articleId,
      payload: { title: "Compost bins" },
    });
    const rows = await rowsOf("draft_ready");
    expect(rows.map((x) => x.channel).sort()).toEqual(["in_app", "webhook"]);
    const inApp = rows.find((x) => x.channel === "in_app");
    expect(inApp).toMatchObject({
      subjectType: "article",
      subjectId: articleId,
      status: "pending",
    });
    expect(inApp?.payload).toMatchObject({ title: "Compost bins" });
    const send = await t.db.select().from(jobs).where(eq(jobs.type, "notifications.send"));
    expect(send).toHaveLength(1);

    const list = await t.request("admin", "GET", "/api/notifications");
    const items = (list.json() as { items: { kind: string; link: string; read: boolean }[] }).items;
    expect(items.find((i) => i.kind === "draft_ready")).toMatchObject({
      read: false,
      link: expect.stringContaining(`/drafts/${articleId}`),
    });
    await t.request("admin", "DELETE", "/api/notifications/webhook");
  });

  it("a write job that fails for good raises job_failed once, linked to the article", async () => {
    const s = scripted(t);
    s.set({ draft: { error: new Error("overloaded") } });
    const { article, job } = await queueWrite(t, {}, { maxAttempts: 1 });
    await t.runJobs();
    expect((await jobRow(t, job.id)).status).toBe("failed");
    expect((await articleRow(t, article.id)).status).toBe("failed");
    const rows = (await rowsOf("job_failed")).filter((x) => x.subjectId === job.id);
    expect(rows.map((x) => [x.channel, x.subjectType])).toEqual([["in_app", "job"]]);
    expect(rows[0]?.payload).toMatchObject({ job_type: "article.write", article_id: article.id });

    await runWatch(t.db, t.siteId);
    expect((await rowsOf("job_failed")).filter((x) => x.subjectId === job.id)).toHaveLength(1);
  });
});
