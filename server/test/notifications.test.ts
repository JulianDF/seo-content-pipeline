import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connections, jobs, notifications, playbookProposals, settings } from "../src/db/schema.js";
import { getConnection } from "../src/lib/connections.js";
import {
  createWebhookPoster,
  type MailMessage,
  setDeliveryDeps,
  type WebhookRequest,
} from "../src/modules/notifications/deps.js";
import {
  BACKOFF_SECONDS,
  MAX_ATTEMPTS,
  notify,
  processDeliveries,
} from "../src/modules/notifications/service.js";
import { signWebhook, verifyWebhook } from "../src/modules/notifications/signing.js";
import { runWatch } from "../src/modules/notifications/watch.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
const sent: MailMessage[] = [];
const posted: WebhookRequest[] = [];
let mailFails = false;
let hookStatus = 200;
let hookThrows = false;

beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  setDeliveryDeps(null);
  await t.cleanup();
});
afterEach(async () => {
  sent.length = 0;
  posted.length = 0;
  mailFails = false;
  hookStatus = 200;
  hookThrows = false;
  await t.db.delete(notifications);
  await t.db.delete(connections);
  await t.db.delete(settings);
  await t.db.delete(jobs);
  setDeliveryDeps({
    createTransport: () => ({
      async sendMail(m) {
        if (mailFails) throw new Error("connect ECONNREFUSED 10.0.0.9:587");
        sent.push(m);
      },
    }),
    postWebhook: async (req) => {
      if (hookThrows) throw new Error("socket hang up");
      posted.push(req);
      return { status: hookStatus };
    },
  });
});

const smtpBody = {
  host: "smtp.example.com",
  port: 587,
  secure: "starttls",
  from: "pipeline@example.com",
  to: ["me@example.com"],
  username: "user",
  password: "hunter2-secret",
};

async function setupEmail() {
  const r = await t.request("admin", "PUT", "/api/notifications/email", smtpBody);
  expect(r.statusCode).toBe(200);
}
async function setupWebhook(extra: Record<string, unknown> = {}) {
  const r = await t.request("admin", "PUT", "/api/notifications/webhook", {
    url: "https://hooks.example.com/in",
    ...extra,
  });
  expect(r.statusCode).toBe(200);
  return r.json() as { signing_secret?: string };
}
const rowsOf = (channel: string) =>
  t.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.siteId, t.siteId), eq(notifications.channel, channel)));
const setSettings = (value: unknown) =>
  t.request("admin", "PUT", "/api/notifications/settings", value);
const ctx = () => ({ db: t.db, config: t.config, log: t.ctx.log });

describe("signature", () => {
  it("matches a known HMAC-SHA256 vector", () => {
    const sig = signWebhook("whsec_test", "1700000000", '{"a":1}');
    expect(sig).toBe("sha256=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789");
    expect(verifyWebhook("whsec_test", "1700000000", '{"a":1}', sig)).toBe(true);
    expect(verifyWebhook("whsec_test", "1700000001", '{"a":1}', sig)).toBe(false);
    expect(verifyWebhook("other", "1700000000", '{"a":1}', sig)).toBe(false);
  });
});

describe("fan-out", () => {
  it("makes only an in-app row when nothing is configured", async () => {
    await notify(t.db, { siteId: t.siteId, kind: "draft_ready", payload: { title: "A" } });
    expect((await rowsOf("in_app")).length).toBe(1);
    expect((await rowsOf("email")).length).toBe(0);
    expect((await rowsOf("webhook")).length).toBe(0);
  });

  it("follows the kinds in the settings", async () => {
    await setupEmail();
    await setupWebhook();
    await setSettings({
      email_kinds: ["job_failed"],
      webhook_kinds: ["draft_ready"],
      digest: "immediate",
    });
    await notify(t.db, { siteId: t.siteId, kind: "draft_ready", payload: { title: "A" } });
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: { error: "x" } });
    expect((await rowsOf("email")).map((r) => r.kind)).toEqual(["job_failed"]);
    expect((await rowsOf("webhook")).map((r) => r.kind)).toEqual(["draft_ready"]);
    expect((await rowsOf("in_app")).length).toBe(2);
  });

  it("respects the events filter of the webhook", async () => {
    await setupWebhook({ events: ["job_failed"] });
    await notify(t.db, { siteId: t.siteId, kind: "draft_ready", payload: {} });
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: {} });
    expect((await rowsOf("webhook")).map((r) => r.kind)).toEqual(["job_failed"]);
  });

  it("queues one send job for several notifications", async () => {
    await setupEmail();
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: {} });
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: {} });
    const queued = await t.db.select().from(jobs).where(eq(jobs.type, "notifications.send"));
    expect(queued.length).toBe(1);
  });

  it("fans out rows that other modules inserted directly", async () => {
    await setupEmail();
    await t.db.insert(notifications).values({
      siteId: t.siteId,
      kind: "draft_ready",
      subjectType: "article",
      subjectId: crypto.randomUUID(),
      payload: { title: "Direct" },
      channel: "in_app",
    });
    const r = await processDeliveries(ctx(), t.siteId);
    expect(r.sent).toBe(1);
    expect(sent[0]?.subject).toBe("Draft ready: Direct");
    // Not fanned out twice.
    await processDeliveries(ctx(), t.siteId);
    expect(sent.length).toBe(1);
  });
});

describe("email delivery", () => {
  it("sends through the job and marks the row sent", async () => {
    await setupEmail();
    await notify(t.db, { siteId: t.siteId, kind: "draft_ready", payload: { title: "Hello" } });
    await t.runJobs(["notifications.send"]);
    expect(sent.length).toBe(1);
    expect(sent[0]?.to).toEqual(["me@example.com"]);
    expect(sent[0]?.text).toContain("/drafts");
    const [row] = await rowsOf("email");
    expect(row?.status).toBe("sent");
    expect(row?.sentAt).not.toBeNull();
    const c = await getConnection(t.ctx, t.siteId, "smtp");
    expect(c?.status).toBe("ok");
  });

  it("combines rows into one message with the hourly digest, only in a sweep", async () => {
    await setupEmail();
    await setSettings({
      email_kinds: ["draft_ready", "job_failed"],
      webhook_kinds: [],
      digest: "hourly",
    });
    await notify(t.db, { siteId: t.siteId, kind: "draft_ready", payload: { title: "One" } });
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: { error: "boom" } });
    await processDeliveries(ctx(), t.siteId);
    expect(sent.length).toBe(0);
    const r = await processDeliveries(ctx(), t.siteId, { sweep: true });
    expect(r.sent).toBe(2);
    expect(sent.length).toBe(1);
    expect(sent[0]?.subject).toContain("2 updates");
    expect(sent[0]?.text).toContain("One");
    expect(sent[0]?.text).toContain("boom");
  });

  it("retries with backoff, sets the connection to error and fails after 5 attempts", async () => {
    await setupEmail();
    mailFails = true;
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: { error: "x" } });
    let now = new Date();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const r = await processDeliveries(ctx(), t.siteId, { now });
      expect(r.sent).toBe(0);
      const [row] = await rowsOf("email");
      expect(row?.error).toContain("ECONNREFUSED");
      if (attempt < MAX_ATTEMPTS) {
        expect(row?.status).toBe("pending");
        const delivery = (row?.payload?._delivery ?? {}) as { next_attempt_at?: string };
        const next = Date.parse(delivery.next_attempt_at ?? "");
        expect(next - now.getTime()).toBe((BACKOFF_SECONDS[attempt - 1] ?? 0) * 1000);
        // Not due yet: nothing happens.
        const early = await processDeliveries(ctx(), t.siteId, { now: new Date(next - 1000) });
        expect(early).toEqual({ sent: 0, failed: 0, retrying: 0 });
        now = new Date(next + 1000);
      } else {
        expect(row?.status).toBe("failed");
      }
    }
    const c = await getConnection(t.ctx, t.siteId, "smtp");
    expect(c?.status).toBe("error");
    expect(c?.lastError).toContain("ECONNREFUSED");
    const view = await t.request("admin", "GET", "/api/notifications/email");
    expect(JSON.stringify(view.json())).not.toContain("hunter2");
  });

  it("a failing channel does not block another", async () => {
    await setupEmail();
    await setupWebhook();
    mailFails = true;
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: { error: "x" } });
    const r = await processDeliveries(ctx(), t.siteId);
    expect(r.sent).toBe(1);
    expect(posted.length).toBe(1);
  });
});

describe("webhook delivery", () => {
  it("shows the secret once, signs the raw body and sends the documented fields", async () => {
    const created = await setupWebhook();
    const secret = created.signing_secret;
    expect(secret).toMatch(/^whsec_/);
    expect(
      JSON.stringify((await t.request("admin", "GET", "/api/notifications/webhook")).json()),
    ).not.toContain(secret ?? "?");
    const again = await setupWebhook();
    expect(again.signing_secret).toBeUndefined();

    const articleId = crypto.randomUUID();
    await notify(t.db, {
      siteId: t.siteId,
      kind: "draft_ready",
      subjectType: "article",
      subjectId: articleId,
      payload: { title: "My post" },
    });
    await processDeliveries(ctx(), t.siteId);
    const req = posted[0];
    expect(req).toBeDefined();
    if (!req || !secret) return;
    expect(req.timeoutMs).toBe(10_000);
    expect(req.allowPrivate).toBe(false);
    const body = JSON.parse(req.body);
    expect(Object.keys(body).sort()).toEqual([
      "created_at",
      "id",
      "kind",
      "site",
      "subject",
      "url",
    ]);
    expect(body.kind).toBe("draft_ready");
    expect(body.subject).toEqual({ type: "article", id: articleId, title: "My post" });
    expect(body.url).toBe(`${t.config.baseUrl.replace(/\/$/, "")}/drafts/${articleId}`);
    const ts = req.headers["x-scp-timestamp"] ?? "";
    expect(verifyWebhook(secret, ts, req.body, req.headers["x-scp-signature"] ?? "")).toBe(true);
  });

  it("rotation returns a new secret once and the old one stops matching", async () => {
    const created = await setupWebhook();
    const rotated = (
      await t.request("admin", "POST", "/api/notifications/webhook/rotate-secret")
    ).json() as {
      signing_secret: string;
    };
    expect(rotated.signing_secret).not.toBe(created.signing_secret);
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: {} });
    await processDeliveries(ctx(), t.siteId);
    const req = posted[0];
    const ts = req?.headers["x-scp-timestamp"] ?? "";
    const sig = req?.headers["x-scp-signature"] ?? "";
    expect(verifyWebhook(rotated.signing_secret, ts, req?.body ?? "", sig)).toBe(true);
    expect(verifyWebhook(created.signing_secret ?? "", ts, req?.body ?? "", sig)).toBe(false);
  });

  it("retries a failing receiver and a thrown error, and marks the connection", async () => {
    await setupWebhook();
    hookStatus = 500;
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: {} });
    await processDeliveries(ctx(), t.siteId);
    let [row] = await rowsOf("webhook");
    expect(row?.status).toBe("pending");
    expect(row?.error).toContain("HTTP 500");
    expect((await getConnection(t.ctx, t.siteId, "webhook"))?.status).toBe("error");
    hookThrows = true;
    await processDeliveries(ctx(), t.siteId, { now: new Date(Date.now() + 120_000) });
    [row] = await rowsOf("webhook");
    expect(row?.error).toContain("socket hang up");
    expect((row?.payload?._delivery as { attempts: number } | undefined)?.attempts).toBe(2);
    hookThrows = false;
    hookStatus = 204;
    await processDeliveries(ctx(), t.siteId, { now: new Date(Date.now() + 3600_000) });
    [row] = await rowsOf("webhook");
    expect(row?.status).toBe("sent");
    expect((await getConnection(t.ctx, t.siteId, "webhook"))?.status).toBe("ok");
  });

  it("refuses private addresses by default and allows them with the opt-in", async () => {
    const refused = await t.request("admin", "PUT", "/api/notifications/webhook", {
      url: "http://127.0.0.1:9000/x",
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe("private_address");
    const ok = await t.request("admin", "PUT", "/api/notifications/webhook", {
      url: "http://10.0.0.5:9000/x",
      allow_private: true,
    });
    expect(ok.statusCode).toBe(200);

    let reached = 0;
    const base = {
      url: "http://hook.internal.example/x",
      headers: {},
      body: "{}",
      timeoutMs: 1000,
    };
    const post = createWebhookPoster({
      resolver: async () => [{ address: "10.0.0.5", family: 4 }],
      request: async () => {
        reached += 1;
        return { status: 200, destroy() {} };
      },
    });
    await expect(post({ ...base, allowPrivate: false })).rejects.toMatchObject({
      code: "blocked_address",
    });
    expect(reached).toBe(0);
    await expect(post({ ...base, allowPrivate: true })).resolves.toEqual({ status: 200 });
    // Cloud metadata stays blocked even with the opt-in.
    const meta = createWebhookPoster({
      resolver: async () => [{ address: "169.254.169.254", family: 4 }],
      request: async () => ({ status: 200, destroy() {} }),
    });
    await expect(meta({ ...base, allowPrivate: true })).rejects.toMatchObject({
      code: "blocked_address",
    });
  });

  it("test endpoint reports a failing receiver", async () => {
    await setupWebhook();
    hookStatus = 503;
    const r = await t.request("admin", "POST", "/api/notifications/webhook/test");
    expect(r.statusCode).toBe(502);
    hookStatus = 200;
    expect((await t.request("admin", "POST", "/api/notifications/webhook/test")).statusCode).toBe(
      200,
    );
    expect(JSON.parse(posted[0]?.body ?? "{}").kind).toBe("test");
  });
});

describe("email connection rules", () => {
  it("refuses unencrypted SMTP to a remote host unless allowed", async () => {
    const plain = { ...smtpBody, secure: "none" };
    const r = await t.request("admin", "PUT", "/api/notifications/email", plain);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("insecure_smtp");
    expect(r.json().message).toContain("clear text");
    expect(
      (await t.request("admin", "PUT", "/api/notifications/email", { ...plain, host: "localhost" }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await t.request("admin", "PUT", "/api/notifications/email", {
          ...plain,
          allow_private: true,
        })
      ).statusCode,
    ).toBe(200);
  });

  it("test endpoint sends, reports a failing transport and keeps the login private", async () => {
    await setupEmail();
    expect((await t.request("admin", "POST", "/api/notifications/email/test")).statusCode).toBe(
      200,
    );
    expect(sent.length).toBe(1);
    mailFails = true;
    const bad = await t.request("admin", "POST", "/api/notifications/email/test");
    expect(bad.statusCode).toBe(502);
    expect(
      JSON.stringify((await t.request("admin", "GET", "/api/notifications/email")).json()),
    ).not.toContain("hunter2");
    expect(
      (await t.request("admin", "GET", "/api/notifications/email")).json().connection.status,
    ).toBe("error");
  });
});

describe("watch job", () => {
  it("raises notifications once for old events", async () => {
    const now = new Date();
    const [job] = await t.db
      .insert(jobs)
      .values({
        siteId: t.siteId,
        type: "ideas.generate",
        status: "failed",
        error: { message: "provider said no", retryable: false },
        finishedAt: new Date(now.getTime() - 60_000),
      })
      .returning();
    await t.db.insert(jobs).values({
      siteId: t.siteId,
      type: "notifications.send",
      status: "failed",
      finishedAt: new Date(now.getTime() - 60_000),
    });
    await t.db.insert(playbookProposals).values({
      siteId: t.siteId,
      source: "research",
      summary: "Shorter intros",
      createdAt: new Date(now.getTime() - 3 * 86400_000),
    });
    await t.db.insert(playbookProposals).values({ siteId: t.siteId, source: "research" });
    await t.request("admin", "PUT", "/api/settings/usage_limit", { value: { monthly_usd: 0 } });

    expect((await runWatch(t.db, t.siteId, now)).created).toBe(3);
    expect((await runWatch(t.db, t.siteId, now)).created).toBe(0);
    const list = (await t.request("admin", "GET", "/api/notifications")).json();
    const kinds = list.items.map((i: { kind: string }) => i.kind).sort();
    expect(kinds).toEqual(["job_failed", "playbook_proposal_pending", "usage_limit_reached"]);
    expect(JSON.stringify(list)).toContain("provider said no");
    expect(job?.id).toBeDefined();
  });
});

describe("watch look-back", () => {
  beforeEach(async () => {
    // Pending proposals from other tests would raise reminders and change the counts.
    await t.db.delete(playbookProposals);
  });

  const failedJob = (finishedAt: Date) =>
    t.db
      .insert(jobs)
      .values({
        siteId: t.siteId,
        type: "ideas.generate",
        status: "failed",
        error: { message: "boom", retryable: false },
        finishedAt,
      })
      .returning();

  it("looks back 3 hours when no run is stored", async () => {
    const now = new Date();
    await failedJob(new Date(now.getTime() - 2 * 3600_000));
    await failedJob(new Date(now.getTime() - 5 * 3600_000));
    expect((await runWatch(t.db, t.siteId, now)).created).toBe(1);
  });

  it("looks back to the last successful run, up to 48 hours", async () => {
    const now = new Date();
    await runWatch(t.db, t.siteId, new Date(now.getTime() - 10 * 3600_000));
    // A failure in the gap between runs, 6 hours ago: an hourly look-back would miss it.
    await failedJob(new Date(now.getTime() - 6 * 3600_000));
    // One older than the whole gap is not raised.
    await failedJob(new Date(now.getTime() - 11 * 3600_000));
    expect((await runWatch(t.db, t.siteId, now)).created).toBe(1);

    // After a very long gap the look-back stops at 48 hours.
    await t.db.delete(jobs);
    const later = new Date(now.getTime() + 20 * 86400_000);
    await failedJob(new Date(later.getTime() - 40 * 3600_000));
    await failedJob(new Date(later.getTime() - 60 * 3600_000));
    expect((await runWatch(t.db, t.siteId, later)).created).toBe(1);
  });

  it("does not move the stored time when a run fails", async () => {
    const now = new Date();
    const earlier = new Date(now.getTime() - 10 * 3600_000);
    await runWatch(t.db, t.siteId, earlier);
    const stored = () =>
      t.db
        .select()
        .from(settings)
        .where(
          and(eq(settings.siteId, t.siteId), eq(settings.key, "internal.notifications_watch")),
        );
    expect((await stored())[0]?.value).toEqual({ last_success_at: earlier.toISOString() });
    // Break the run part-way with an invalid setting value.
    await t.db
      .insert(settings)
      .values({ siteId: t.siteId, key: "usage_limit", value: { monthly_usd: "x" } });
    await expect(runWatch(t.db, t.siteId, now)).rejects.toBeTruthy();
    expect((await stored())[0]?.value).toEqual({ last_success_at: earlier.toISOString() });
    await t.db.delete(settings).where(eq(settings.key, "usage_limit"));
    await runWatch(t.db, t.siteId, now);
    expect((await stored())[0]?.value).toEqual({ last_success_at: now.toISOString() });
  });
});

describe("retry wake-up", () => {
  const sendJobs = () =>
    t.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, "notifications.send"), eq(jobs.status, "queued")));

  it("wakes up at the earliest future retry, not at an overdue row", async () => {
    await setupEmail();
    await setupWebhook();
    await setSettings({
      email_kinds: ["job_failed"],
      webhook_kinds: ["job_failed"],
      digest: "hourly",
    });
    await notify(t.db, { siteId: t.siteId, kind: "job_failed", payload: { error: "x" } });
    await t.db.delete(jobs);
    // The email row waits for the hourly sweep and its retry time is long past.
    const [mail] = await rowsOf("email");
    await t.db
      .update(notifications)
      .set({
        payload: {
          ...(mail?.payload ?? {}),
          _delivery: {
            attempts: 1,
            next_attempt_at: new Date(Date.now() - 3600_000).toISOString(),
          },
        },
      })
      .where(eq(notifications.id, mail?.id as string));
    hookStatus = 500;
    const now = new Date();
    await processDeliveries(ctx(), t.siteId, { now });
    const queued = await sendJobs();
    expect(queued).toHaveLength(1);
    expect(Math.abs((queued[0]?.runAfter.getTime() ?? 0) - (now.getTime() + 60_000))).toBeLessThan(
      1500,
    );
  });

  it("queues another send at once when due rows are left after a full batch", async () => {
    await setupWebhook();
    await t.db.insert(notifications).values(
      Array.from({ length: 205 }, () => ({
        siteId: t.siteId,
        kind: "job_failed",
        payload: { _fanout: true },
        channel: "webhook" as const,
      })),
    );
    const r = await processDeliveries(ctx(), t.siteId);
    expect(r.sent).toBe(200);
    const queued = await sendJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.runAfter.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    const again = await processDeliveries(ctx(), t.siteId);
    expect(again.sent).toBe(5);
  });

  it("is not starved by retrying rows ahead of it in the queue", async () => {
    await setupWebhook();
    const future = new Date(Date.now() + 3600_000).toISOString();
    await t.db.insert(notifications).values(
      Array.from({ length: 200 }, () => ({
        siteId: t.siteId,
        kind: "job_failed",
        payload: { _fanout: true, _delivery: { attempts: 1, next_attempt_at: future } },
        channel: "webhook" as const,
        createdAt: new Date(Date.now() - 86_400_000),
      })),
    );
    await t.db.insert(notifications).values({
      siteId: t.siteId,
      kind: "job_failed",
      payload: { _fanout: true },
      channel: "webhook" as const,
    });
    const r = await processDeliveries(ctx(), t.siteId);
    expect(r.sent).toBe(1);
  });
});

describe("routes", () => {
  it("lists, reads and read-all (read state is per site)", async () => {
    await notify(t.db, { siteId: t.siteId, kind: "draft_ready", payload: { title: "A" } });
    await notify(t.db, { siteId: t.siteId, kind: "outline_ready", payload: { title: "B" } });
    const list = (await t.request("editor", "GET", "/api/notifications?unread=1")).json();
    expect(list.unread_count).toBe(2);
    expect(list.items[0].link).toContain(t.config.baseUrl.replace(/\/$/, ""));
    await t.request("editor", "POST", `/api/notifications/${list.items[0].id}/read`);
    const after = (await t.request("admin", "GET", "/api/notifications?unread=1")).json();
    expect(after.items.length).toBe(1);
    await t.request("admin", "POST", "/api/notifications/read-all");
    expect(
      (await t.request("admin", "GET", "/api/notifications?unread=1")).json().items.length,
    ).toBe(0);
    expect((await t.request("admin", "GET", "/api/notifications")).json().items.length).toBe(2);
  });

  it("admin-only routes refuse editors and anonymous users", async () => {
    const calls: [string, string][] = [
      ["GET", "/api/notifications/email"],
      ["PUT", "/api/notifications/email"],
      ["DELETE", "/api/notifications/email"],
      ["POST", "/api/notifications/email/test"],
      ["GET", "/api/notifications/webhook"],
      ["PUT", "/api/notifications/webhook"],
      ["DELETE", "/api/notifications/webhook"],
      ["POST", "/api/notifications/webhook/test"],
      ["POST", "/api/notifications/webhook/rotate-secret"],
      ["GET", "/api/notifications/settings"],
      ["PUT", "/api/notifications/settings"],
    ];
    for (const [m, u] of calls) {
      expect((await t.request("editor", m as "GET", u)).statusCode, `${m} ${u} editor`).toBe(403);
      expect((await t.request("anon", m as "GET", u)).statusCode, `${m} ${u} anon`).toBe(401);
    }
    expect((await t.request("anon", "GET", "/api/notifications")).statusCode).toBe(401);
  });

  it("settings default and validate", async () => {
    const d = (await t.request("admin", "GET", "/api/notifications/settings")).json().settings;
    expect(d.digest).toBe("immediate");
    expect(d.email_kinds).toContain("job_failed");
    expect(
      (await setSettings({ email_kinds: ["nope"], webhook_kinds: [], digest: "immediate" }))
        .statusCode,
    ).toBe(400);
  });
});
