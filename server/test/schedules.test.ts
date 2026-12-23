import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jobs, schedules } from "../src/db/schema.js";
import { registerHandler } from "../src/jobs/runner.js";
import schedulesModule from "../src/modules/schedules/index.js";
import type { AppModule } from "../src/modules/types.js";
import { claimDueSchedules, syncSchedules, tickSchedules } from "../src/scheduler/scheduler.js";
import { createTestApp, type TestApp } from "./app.js";

const probe: AppModule = {
  name: "probe",
  registerJobs() {
    registerHandler("probe.run", {
      payloadSchema: z.object({}).passthrough(),
      handler: async () => "done",
    });
  },
  schedules: [
    {
      key: "probe.daily",
      jobType: "probe.run",
      payload: { a: 1 },
      intervalSeconds: 86400,
      enabledByDefault: true,
    },
    { key: "probe.off", jobType: "probe.run", intervalSeconds: 7200, enabledByDefault: false },
  ],
};

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ modules: [schedulesModule, probe] });
  await t.syncSchedules();
});
afterAll(async () => {
  await t.cleanup();
});

describe("schedule sync", () => {
  it("creates schedules with the defaults and the first run one interval away", async () => {
    const rows = await t.db.select().from(schedules).where(eq(schedules.siteId, t.siteId));
    const daily = rows.find((r) => r.key === "probe.daily");
    expect(daily?.enabled).toBe(true);
    expect(daily?.payload).toEqual({ a: 1 });
    expect(daily?.nextRunAt.getTime()).toBeGreaterThan(Date.now() + 80_000_000);
    expect(rows.find((r) => r.key === "probe.off")?.enabled).toBe(false);
  });

  it("does not overwrite a user's interval or enabled flag", async () => {
    await t.db
      .update(schedules)
      .set({ intervalSeconds: 5000, enabled: false })
      .where(eq(schedules.key, "probe.daily"));
    await syncSchedules(t.db, t.siteId, t.modules);
    const [row] = await t.db.select().from(schedules).where(eq(schedules.key, "probe.daily"));
    expect(row?.intervalSeconds).toBe(5000);
    expect(row?.enabled).toBe(false);
    await t.db
      .update(schedules)
      .set({ intervalSeconds: 86400, enabled: true })
      .where(eq(schedules.key, "probe.daily"));
  });
});

describe("tick", () => {
  it("enqueues due enabled schedules once and moves next_run_at forward", async () => {
    await t.db
      .update(schedules)
      .set({ nextRunAt: new Date(Date.now() - 1000) })
      .where(eq(schedules.siteId, t.siteId));
    const done = await tickSchedules(t.ctx, t.siteId);
    expect(done).toEqual(["probe.daily"]);
    const queued = await t.db.select().from(jobs).where(eq(jobs.type, "probe.run"));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.payload).toEqual({ a: 1 });
    expect(await tickSchedules(t.ctx, t.siteId)).toEqual([]);
    const [row] = await t.db.select().from(schedules).where(eq(schedules.key, "probe.daily"));
    expect(row?.lastJobId).toBe(queued[0]?.id);
    expect(row?.nextRunAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("claims each due schedule once under concurrent ticks", async () => {
    await t.db
      .update(schedules)
      .set({ nextRunAt: new Date(Date.now() - 1000) })
      .where(eq(schedules.key, "probe.daily"));
    const results = await Promise.all([
      claimDueSchedules(t.db, t.siteId),
      claimDueSchedules(t.db, t.siteId),
      claimDueSchedules(t.db, t.siteId),
    ]);
    expect(results.flat().map((r) => r.key)).toEqual(["probe.daily"]);
  });

  it("does not enqueue a second job while the first is still queued", async () => {
    await t.db
      .update(schedules)
      .set({ nextRunAt: new Date(Date.now() - 1000) })
      .where(eq(schedules.key, "probe.daily"));
    await tickSchedules(t.ctx, t.siteId);
    const queued = await t.db.select().from(jobs).where(eq(jobs.type, "probe.run"));
    expect(queued).toHaveLength(1);
  });
});

describe("schedule routes", () => {
  it("lists schedules for admins and editors", async () => {
    expect((await t.request("anon", "GET", "/api/schedules")).statusCode).toBe(401);
    expect((await t.request("editor", "GET", "/api/schedules")).statusCode).toBe(200);
    const res = await t.request("admin", "GET", "/api/schedules");
    expect(res.statusCode).toBe(200);
    const keys = res.json().schedules.map((s: { key: string }) => s.key);
    expect(keys).toEqual(["probe.daily", "probe.off"]);
  });

  it("patches enabled and interval, enforcing the minimum", async () => {
    const bad = await t.request("admin", "PATCH", "/api/schedules/probe.off", {
      interval_seconds: 60,
    });
    expect(bad.statusCode).toBe(400);
    const empty = await t.request("admin", "PATCH", "/api/schedules/probe.off", {});
    expect(empty.statusCode).toBe(400);
    const ok = await t.request("admin", "PATCH", "/api/schedules/probe.off", {
      enabled: true,
      interval_seconds: 3600,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().schedule).toMatchObject({
      key: "probe.off",
      enabled: true,
      interval_seconds: 3600,
    });
    expect(
      (await t.request("admin", "PATCH", "/api/schedules/missing", { enabled: true })).statusCode,
    ).toBe(404);
    expect(
      (await t.request("editor", "PATCH", "/api/schedules/probe.off", { enabled: false }))
        .statusCode,
    ).toBe(403);
  });

  it("runs a schedule now", async () => {
    const res = await t.request("admin", "POST", "/api/schedules/probe.off/run", {});
    expect(res.statusCode).toBe(202);
    const jobId = res.json().job_id as string;
    const [job] = await t.db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job?.type).toBe("probe.run");
    expect((await t.request("admin", "POST", "/api/schedules/missing/run", {})).statusCode).toBe(
      404,
    );
  });
});
