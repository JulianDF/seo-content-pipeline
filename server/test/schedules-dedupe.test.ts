import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobs, schedules, settings, signalSources } from "../src/db/schema.js";
import { RESEARCH_JOB } from "../src/modules/playbook/research.js";
import { enqueueFollowUpRebuild, REBUILD_JOB } from "../src/modules/signals/service.js";
import { tickSchedules } from "../src/scheduler/scheduler.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  await t.syncSchedules();
});
afterAll(async () => {
  await t.cleanup();
});

async function jobsOf(type: string) {
  return t.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.siteId, t.siteId), eq(jobs.type, type)));
}

describe("scheduled and manual runs share one subject", () => {
  for (const [key, type, manual] of [
    ["playbook.research", RESEARCH_JOB, "/api/playbook/research"],
    ["signals.rebuild", REBUILD_JOB, "/api/signals/rebuild"],
  ] as const) {
    it(`${key}: run now during a scheduled run returns the running job`, async () => {
      await t.db.delete(jobs).where(eq(jobs.siteId, t.siteId));
      await t.db
        .update(schedules)
        .set({ nextRunAt: new Date(Date.now() - 1000), enabled: true })
        .where(and(eq(schedules.siteId, t.siteId), eq(schedules.key, key)));
      expect(await tickSchedules(t.ctx, t.siteId)).toContain(key);
      const [scheduled] = await jobsOf(type);
      expect(scheduled).toMatchObject({ subjectType: "site", subjectId: t.siteId });
      // The job is running, not just queued.
      await t.db
        .update(jobs)
        .set({ status: "running" })
        .where(eq(jobs.id, scheduled?.id ?? ""));

      const viaSchedule = await t.request("admin", "POST", `/api/schedules/${key}/run`);
      expect(viaSchedule.statusCode).toBe(202);
      expect(viaSchedule.json().job_id).toBe(scheduled?.id);
      const viaRoute = await t.request("admin", "POST", manual);
      expect(viaRoute.statusCode).toBe(202);
      expect(viaRoute.json().job_id).toBe(scheduled?.id);
      expect(await jobsOf(type)).toHaveLength(1);

      const [row] = await t.db
        .select()
        .from(schedules)
        .where(and(eq(schedules.siteId, t.siteId), eq(schedules.key, key)));
      expect(row?.lastJobId).toBe(scheduled?.id);
      await t.db.delete(jobs).where(eq(jobs.siteId, t.siteId));
    });
  }
});

describe("signals dirty marker", () => {
  it("a change during a running rebuild queues exactly one follow-up", async () => {
    await t.db.delete(jobs).where(eq(jobs.siteId, t.siteId));
    t.registerJobs();
    const first = await t.request("admin", "POST", "/api/signals/rebuild");
    const jobId = first.json().job_id as string;
    await t.db.update(jobs).set({ status: "running" }).where(eq(jobs.id, jobId));

    // A source is added while the rebuild runs: the enqueue is de-duplicated onto the running job.
    const dup = await t.request("admin", "POST", "/api/signals/rebuild");
    expect(dup.json().job_id).toBe(jobId);
    expect(await jobsOf(REBUILD_JOB)).toHaveLength(1);

    // The rebuild finishes: one follow-up is queued, and a second check queues no more.
    const followUp = await enqueueFollowUpRebuild(t.ctx, t.siteId);
    expect(followUp).not.toBeNull();
    expect(followUp).not.toBe(jobId);
    expect(await enqueueFollowUpRebuild(t.ctx, t.siteId)).toBe(followUp);
    expect(await jobsOf(REBUILD_JOB)).toHaveLength(2);
  });

  it("the marker is cleared at the start of a rebuild and no follow-up is queued without a change", async () => {
    await t.db.delete(jobs).where(eq(jobs.siteId, t.siteId));
    await t.db.insert(signalSources).values({ siteId: t.siteId, name: "s", format: "csv" });
    const queued = await t.request("admin", "POST", "/api/signals/rebuild");
    expect(queued.statusCode).toBe(202);
    const dirty = () =>
      t.db
        .select()
        .from(settings)
        .where(and(eq(settings.siteId, t.siteId), eq(settings.key, "signals.dirty")));
    expect(await dirty()).toHaveLength(1);
    await t.runJobs();
    expect(await dirty()).toHaveLength(0);
    expect(await jobsOf(REBUILD_JOB)).toHaveLength(1);
    await t.db.delete(signalSources).where(eq(signalSources.siteId, t.siteId));
  });
});
