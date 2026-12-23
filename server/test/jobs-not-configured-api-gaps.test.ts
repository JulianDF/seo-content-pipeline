import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobs } from "../src/db/schema.js";
import { ingestImage } from "../src/modules/images/service.js";
import { setSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";
import { generate, installFakes, objectRequests, plan, seedCluster } from "./ideas-helpers.js";
import { png, uniquePng } from "./images-helpers.js";

let t: TestApp;
let off: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  off = await createTestApp({ providerKeys: false });
});
afterAll(async () => {
  await t.cleanup();
  await off.cleanup();
});

async function runOne(app: TestApp, type: string, payload: Record<string, unknown> = {}) {
  app.registerJobs();
  const job = await app.ctx.enqueue({ siteId: app.siteId, type, payload });
  await app.runJobs();
  const [row] = await app.db.select().from(jobs).where(eq(jobs.id, job.id));
  if (!row) throw new Error("job vanished");
  return row;
}

describe("jobs without a usable model are refused, not silently successful", () => {
  const cases: [string, string, string, string][] = [
    ["POST", "/api/playbook/research", "research_not_configured", "research"],
    ["POST", "/api/playbook/sources", "research_not_configured", "research"],
    ["POST", "/api/voice/distill", "writing_not_configured", "writing"],
    ["POST", "/api/ideas/generate", "writing_not_configured", "writing"],
  ];
  for (const [method, url, code, role] of cases) {
    it(`${url} answers 409 ${code}`, async () => {
      const res = await off.request("admin", method as "POST", url);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: code, role });
      expect(typeof res.json().message).toBe("string");
      const queued = await off.db.select().from(jobs).where(eq(jobs.siteId, off.siteId));
      expect(queued).toHaveLength(0);
    });
  }

  it("the handlers fail permanently when enqueued directly (as schedules do)", async () => {
    const research = await runOne(off, "playbook.research");
    expect(research.status).toBe("failed");
    expect(JSON.stringify(research.error)).toContain("research_not_configured");
    const voice = await runOne(off, "voice.distill");
    expect(voice.status).toBe("failed");
    expect(JSON.stringify(voice.error)).toContain("writing_not_configured");
    await seedCluster(off, { name: "Yoga", score: 0.9, terms: ["yoga"] });
    const ideas = await runOne(off, "ideas.generate", { count: 2 });
    expect(ideas.status).toBe("failed");
    expect(JSON.stringify(ideas.error)).toContain("writing_not_configured");
    // Permanent: no second attempt is scheduled.
    expect(ideas.attempts).toBe(1);
  });

  it("the daily top-up only skips instead of enqueueing a job that must fail", async () => {
    const topup = await runOne(off, "ideas.topup");
    expect(topup.status).toBe("succeeded");
    expect(topup.result).toMatchObject({ skipped: "no_writing_model" });
  });

  it("recatalogue is refused without a vision model; plain upload cataloguing still succeeds", async () => {
    const img = await ingestImage(off.ctx, off.siteId, {
      bytes: await uniquePng(),
      origin: "upload",
    });
    off.registerJobs();
    await off.runJobs();
    const res = await off.request("admin", "POST", `/api/images/${img.id}/recatalogue`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "vision_not_configured", role: "vision" });
    const direct = await runOne(off, "images.catalogue", { imageId: img.id, requireVision: true });
    expect(direct.status).toBe("failed");
    expect(JSON.stringify(direct.error)).toContain("vision_not_configured");
  });
});

describe("GET /api/schedules for editors", () => {
  it("lets an editor read, but not change or run", async () => {
    await t.syncSchedules();
    const list = await t.request("editor", "GET", "/api/schedules");
    expect(list.statusCode).toBe(200);
    expect(list.json().schedules.length).toBeGreaterThan(0);
    expect(list.json().schedules[0]).toHaveProperty("interval_seconds");
    expect((await t.request("anon", "GET", "/api/schedules")).statusCode).toBe(401);
    const key = list.json().schedules[0].key as string;
    expect(
      (await t.request("editor", "PATCH", `/api/schedules/${key}`, { enabled: false })).statusCode,
    ).toBe(403);
    expect((await t.request("editor", "POST", `/api/schedules/${key}/run`)).statusCode).toBe(403);
  });
});

describe("idea guidance reaches the model prompt", () => {
  it("puts the learning notes into the user message of the ideas call", async () => {
    installFakes(t);
    t.registerJobs();
    await seedCluster(t, { name: "Wellness", score: 0.8, terms: ["yoga"] });
    await setSetting(t.db, t.siteId, "learning_notes", [
      {
        id: "0c1f9d3e-5a6b-4c7d-8e9f-0123456789ab",
        text: "Editors reject ideas about expensive gear",
        counts: { rejections: 3, decisions: 8 },
        created_at: new Date().toISOString(),
        status: "approved",
      },
    ]);
    plan.items = [{ title: "Yoga for desk workers", keyword: "yoga", cluster: "Wellness" }];
    await generate(t, 2);
    const call = objectRequests(t, "article_ideas")[0];
    if (call?.op !== "object") throw new Error("no ideas call");
    const user = call.req.messages[0]?.content as string;
    expect(user).toContain("Editors reject ideas about expensive gear");
    expect(call.req.system).toContain("learned patterns");
    await setSetting(t.db, t.siteId, "learning_notes", []);
  });
});

describe("image generation result carries the new image id", () => {
  it("returns image_id and proposal_id in the job result", async () => {
    t.registerJobs();
    const res = await t.request("admin", "POST", "/api/images/generate", { prompt: "a red door" });
    expect(res.statusCode).toBe(202);
    const jobId = (res.json() as { job: { id: string } }).job.id;
    t.fake.openai.enqueue({
      image: {
        bytes: await png([200, 20, 20], 80),
        mediaType: "image/png",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    });
    await t.runJobs();
    const [done] = await t.db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(done?.status).toBe("succeeded");
    const result = done?.result as { image_id: string; proposal_id: string; imageId: string };
    expect(result.image_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.proposal_id).toBe(result.image_id);
    expect(result.imageId).toBe(result.image_id);
    const viaApi = (await t.request("editor", "GET", `/api/images/generate/${jobId}`)).json();
    expect(viaApi).toMatchObject({
      image_id: result.image_id,
      proposal_id: result.image_id,
      job: { id: jobId, status: "succeeded" },
      image: { id: result.image_id },
    });
    expect(
      (await t.request("editor", "GET", `/api/images/generate/${result.image_id}`)).statusCode,
    ).toBe(404);
    const list = (await t.request("admin", "GET", "/api/images?status=proposal")).json() as {
      items: { id: string }[];
    };
    expect(list.items.some((i) => i.id === result.proposal_id)).toBe(true);
  });
});
