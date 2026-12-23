import { randomUUID } from "node:crypto";
import type { NotificationSettings } from "@scp/shared/notifications";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { connections, jobs, notifications, sites } from "../../db/schema.js";
import { enqueue, sanitizeErrorMessage } from "../../jobs/queue.js";
import { type Connection, getConnection, setConnectionStatus } from "../../lib/connections.js";
import { render, subjectTitle } from "./content.js";
import {
  type DeliveryDeps as Deps,
  getDeliveryDeps,
  type MailMessage,
  type MailOptions,
} from "./deps.js";
import { getNotificationSettings } from "./settings.js";
import { signWebhook } from "./signing.js";

export const SEND_JOB = "notifications.send";
export const MAX_ATTEMPTS = 5;
/** Seconds to wait after failed attempt 1, 2, 3 and 4. */
export const BACKOFF_SECONDS = [60, 300, 1800, 7200] as const;
const CLAIM_STALE_MS = 10 * 60_000;
const BATCH = 200;
/** Rows raised by other modules are fanned out only while they are this young. */
const FANOUT_WINDOW_MS = 24 * 3600_000;

type Delivery = { attempts?: number; next_attempt_at?: string; claimed_at?: string };
type Row = typeof notifications.$inferSelect;
type Ctx = { db: Db; config: Pick<Config, "baseUrl" | "appSecret">; log: Logger };

export type NotifyInput = {
  siteId: string;
  kind: string;
  subjectType?: string;
  subjectId?: string;
  payload?: Record<string, unknown>;
};

function deliveryOf(row: Row): Delivery {
  const d = row.payload._delivery;
  return d && typeof d === "object" ? (d as Delivery) : {};
}

function withDelivery(payload: Record<string, unknown>, d: Delivery): Record<string, unknown> {
  const rest = { ...payload };
  rest._delivery = d;
  return rest;
}

function enabledChannels(
  s: NotificationSettings,
  kind: string,
  smtp: Connection | null,
  hook: Connection | null,
): ("email" | "webhook")[] {
  const out: ("email" | "webhook")[] = [];
  if (smtp && (s.email_kinds as string[]).includes(kind)) out.push("email");
  if (hook && (s.webhook_kinds as string[]).includes(kind)) {
    const events = Array.isArray(hook.config.events) ? (hook.config.events as string[]) : [];
    if (events.length === 0 || events.includes(kind)) out.push("webhook");
  }
  return out;
}

/** Only checks which channels exist. Secrets are not decrypted here. */
async function channelState(db: Db, siteId: string) {
  const rows = await db
    .select({ id: connections.id, kind: connections.kind, config: connections.config })
    .from(connections)
    .where(and(eq(connections.siteId, siteId), inArray(connections.kind, ["smtp", "webhook"])));
  const find = (kind: string): Connection | null => {
    const r = rows.find((x) => x.kind === kind);
    return r
      ? {
          id: r.id,
          kind: r.kind,
          config: r.config,
          secret: null,
          status: "unknown",
          lastCheckedAt: null,
          lastError: null,
        }
      : null;
  };
  return { smtp: find("smtp"), webhook: find("webhook") };
}

async function fanOut(
  db: Db,
  siteId: string,
  base: {
    kind: string;
    subjectType: string | null;
    subjectId: string | null;
    payload: Record<string, unknown>;
  },
  settings: NotificationSettings,
  state: Awaited<ReturnType<typeof channelState>>,
): Promise<number> {
  const channels = enabledChannels(settings, base.kind, state.smtp, state.webhook);
  if (channels.length === 0) return 0;
  await db.insert(notifications).values(
    channels.map((channel) => ({
      siteId,
      kind: base.kind,
      subjectType: base.subjectType,
      subjectId: base.subjectId,
      payload: base.payload,
      channel,
    })),
  );
  return channels.length;
}

async function enqueueSend(db: Db, siteId: string, runAfter?: Date): Promise<void> {
  await enqueue(db, {
    siteId,
    type: SEND_JOB,
    payload: {},
    maxAttempts: 1,
    ...(runAfter
      ? { runAfter }
      : { subjectType: "notifications", subjectId: siteId, dedupe: true }),
  });
}

/**
 * Raises one notification: stores the in-app row (status "pending" means unread) and one
 * pending row for each external channel that is configured and enabled for this kind, then
 * queues the sender job.
 */
export async function notify(db: Db, input: NotifyInput): Promise<void> {
  const payload = input.payload ?? {};
  const settings = await getNotificationSettings(db, input.siteId);
  const state = await channelState(db, input.siteId);
  const base = {
    kind: input.kind,
    subjectType: input.subjectType ?? null,
    subjectId: input.subjectId ?? null,
    payload,
  };
  await db.insert(notifications).values({
    siteId: input.siteId,
    ...base,
    payload: { ...payload, _fanout: true },
    channel: "in_app",
  });
  const created = await fanOut(db, input.siteId, base, settings, state);
  if (created > 0) await enqueueSend(db, input.siteId);
}

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

function safeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : "Delivery failed.";
  return sanitizeErrorMessage(raw).slice(0, 300) || "Delivery failed.";
}

/** Atomically takes a row for sending. Returns false when someone else changed it first. */
async function claim(db: Db, row: Row, now: Date): Promise<Row | null> {
  const d = deliveryOf(row);
  const next = withDelivery(row.payload, { ...d, claimed_at: now.toISOString() });
  const rows = await db
    .update(notifications)
    .set({ payload: next })
    .where(
      and(
        eq(notifications.id, row.id),
        eq(notifications.status, "pending"),
        sql`${notifications.payload} = ${JSON.stringify(row.payload)}::jsonb`,
      ),
    )
    .returning();
  return rows[0] ?? null;
}

async function markSent(db: Db, ids: string[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(notifications)
    .set({
      status: "sent",
      sentAt: now,
      error: null,
      payload: sql`${notifications.payload} - '_delivery'`,
    })
    .where(inArray(notifications.id, ids));
}

async function markFailedAttempt(db: Db, rows: Row[], error: string, now: Date): Promise<void> {
  for (const row of rows) {
    const attempts = (deliveryOf(row).attempts ?? 0) + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await db
        .update(notifications)
        .set({
          status: "failed",
          error,
          payload: withDelivery(row.payload, { attempts }),
        })
        .where(eq(notifications.id, row.id));
    } else {
      const wait = BACKOFF_SECONDS[attempts - 1] ?? 21600;
      await db
        .update(notifications)
        .set({
          error,
          payload: withDelivery(row.payload, {
            attempts,
            next_attempt_at: new Date(now.getTime() + wait * 1000).toISOString(),
          }),
        })
        .where(eq(notifications.id, row.id));
    }
  }
}

function due(row: Row, now: Date): boolean {
  const d = deliveryOf(row);
  if (d.claimed_at && now.getTime() - Date.parse(d.claimed_at) < CLAIM_STALE_MS) return false;
  return !d.next_attempt_at || Date.parse(d.next_attempt_at) <= now.getTime();
}

const pendingExternal = (siteId: string) =>
  and(
    eq(notifications.siteId, siteId),
    eq(notifications.status, "pending"),
    inArray(notifications.channel, ["email", "webhook"]),
  );

/**
 * The same test as `due`, in SQL, so a batch is filled with rows that can be sent now and rows
 * waiting for a retry cannot crowd them out.
 */
const dueSql = (now: Date) =>
  sql`(
    (${notifications.payload}->'_delivery'->>'next_attempt_at' is null
      or (${notifications.payload}->'_delivery'->>'next_attempt_at')::timestamptz <= ${now}::timestamptz)
    and (${notifications.payload}->'_delivery'->>'claimed_at' is null
      or (${notifications.payload}->'_delivery'->>'claimed_at')::timestamptz <= ${new Date(now.getTime() - CLAIM_STALE_MS)}::timestamptz)
  )`;

export type SmtpConfig = {
  host: string;
  port: number;
  secure: "starttls" | "tls" | "none";
  from: string;
  to: string[];
};

export function parseSmtp(c: Connection): { cfg: SmtpConfig; opts: MailOptions } {
  const cfg = c.config as unknown as SmtpConfig;
  let auth: MailOptions["auth"];
  if (c.secret) {
    const s = JSON.parse(c.secret) as { username?: string; password?: string };
    if (s.username && s.password) auth = { user: s.username, pass: s.password };
  }
  return {
    cfg,
    opts: { host: cfg.host, port: cfg.port, secure: cfg.secure, ...(auth ? { auth } : {}) },
  };
}

export async function sendMail(
  deps: Deps,
  conn: Connection,
  msg: Omit<MailMessage, "from" | "to">,
) {
  const { cfg, opts } = parseSmtp(conn);
  await deps.createTransport(opts).sendMail({ ...msg, from: cfg.from, to: cfg.to });
}

function webhookBody(row: Row, ctx: Ctx, siteName: string, kindOverride?: string) {
  const r = render({
    kind: row.kind,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    payload: row.payload,
    baseUrl: ctx.config.baseUrl,
  });
  const title = subjectTitle(row.payload);
  return JSON.stringify({
    id: row.id,
    kind: kindOverride ?? row.kind,
    site: siteName,
    subject: {
      type: row.subjectType,
      id: row.subjectId,
      ...(title ? { title } : {}),
    },
    url: r.link,
    created_at: row.createdAt.toISOString(),
  });
}

export async function postSigned(
  deps: Deps,
  conn: Connection,
  body: string,
): Promise<{ status: number }> {
  if (!conn.secret) throw new Error("The webhook has no signing secret. Rotate the secret.");
  const timestamp = String(Math.floor(Date.now() / 1000));
  return deps.postWebhook({
    url: String(conn.config.url),
    allowPrivate: conn.config.allow_private === true,
    timeoutMs: 10_000,
    body,
    headers: {
      "content-type": "application/json",
      "user-agent": "seo-content-pipeline-webhook",
      "x-scp-timestamp": timestamp,
      "x-scp-signature": signWebhook(conn.secret, timestamp, body),
    },
  });
}

export function digestMessage(rows: Row[], baseUrl: string): { subject: string; text: string } {
  const items = rows.map((row) => {
    const r = render({
      kind: row.kind,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      payload: row.payload,
      baseUrl,
    });
    return `- ${r.title}\n  ${r.body}\n  ${r.link}`;
  });
  return {
    subject: `SEO Content Pipeline: ${rows.length} update${rows.length === 1 ? "" : "s"}`,
    text: `${items.join("\n\n")}\n`,
  };
}

/** Creates external rows for in-app rows other modules inserted directly. */
async function fanOutLegacy(ctx: Ctx, siteId: string, settings: NotificationSettings, now: Date) {
  const rows = await ctx.db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.siteId, siteId),
        eq(notifications.channel, "in_app"),
        sql`not jsonb_exists(${notifications.payload}, '_fanout')`,
        gte(notifications.createdAt, new Date(now.getTime() - FANOUT_WINDOW_MS)),
      ),
    )
    .orderBy(asc(notifications.createdAt))
    .limit(BATCH);
  if (rows.length === 0) return;
  const state = await channelState(ctx.db, siteId);
  for (const row of rows) {
    await fanOut(
      ctx.db,
      siteId,
      {
        kind: row.kind,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        payload: row.payload,
      },
      settings,
      state,
    );
    await ctx.db
      .update(notifications)
      .set({ payload: { ...row.payload, _fanout: true } })
      .where(eq(notifications.id, row.id));
  }
}

export type SendResult = { sent: number; failed: number; retrying: number };

/**
 * Delivers pending email and webhook rows of one site. A failing row never blocks the others.
 * With digest "hourly", email rows are only sent by a sweep run, combined into one message.
 */
export async function processDeliveries(
  ctx: Ctx,
  siteId: string,
  opts: { sweep?: boolean; now?: Date; deps?: Deps } = {},
): Promise<SendResult> {
  const now = opts.now ?? new Date();
  const deps = opts.deps ?? getDeliveryDeps();
  const settings = await getNotificationSettings(ctx.db, siteId);
  await fanOutLegacy(ctx, siteId, settings, now);

  const pending = (
    await ctx.db
      .select()
      .from(notifications)
      .where(and(pendingExternal(siteId), dueSql(now)))
      .orderBy(asc(notifications.createdAt))
      .limit(BATCH)
  ).filter((r) => due(r, now));

  const result: SendResult = { sent: 0, failed: 0, retrying: 0 };
  const count = (r: Row) => {
    const attempts = (deliveryOf(r).attempts ?? 0) + 1;
    if (attempts >= MAX_ATTEMPTS) result.failed += 1;
    else result.retrying += 1;
  };

  const [site] = await ctx.db.select({ name: sites.name }).from(sites).where(eq(sites.id, siteId));
  const siteName = site?.name ?? "";

  // Webhooks: one request per row.
  const hookRows = pending.filter((r) => r.channel === "webhook");
  if (hookRows.length > 0) {
    const hook = await getConnection(ctx, siteId, "webhook");
    let lastError: string | null = null;
    let ok = 0;
    for (const original of hookRows) {
      const row = await claim(ctx.db, original, now);
      if (!row) continue;
      try {
        if (!hook) throw new Error("The webhook is no longer configured.");
        const res = await postSigned(deps, hook, webhookBody(row, ctx, siteName));
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`The receiver answered with HTTP ${res.status}.`);
        }
        await markSent(ctx.db, [row.id], now);
        result.sent += 1;
        ok += 1;
      } catch (err) {
        lastError = safeError(err);
        count(row);
        await markFailedAttempt(ctx.db, [row], lastError, now);
      }
    }
    if (hook && (ok > 0 || lastError !== null)) {
      await setConnectionStatus(
        ctx.db,
        siteId,
        "webhook",
        lastError === null ? { ok: true } : { ok: false, error: lastError },
      );
    }
  }

  // Email: one message per row, or one digest per sweep.
  const mailRows = pending.filter((r) => r.channel === "email");
  const sendNow = settings.digest === "immediate" || opts.sweep === true;
  if (mailRows.length > 0 && sendNow) {
    const smtp = await getConnection(ctx, siteId, "smtp");
    const claimed: Row[] = [];
    for (const original of mailRows) {
      const row = await claim(ctx.db, original, now);
      if (row) claimed.push(row);
    }
    const groups: Row[][] = settings.digest === "hourly" ? [claimed] : claimed.map((r) => [r]);
    let lastError: string | null = null;
    let ok = 0;
    for (const group of groups) {
      if (group.length === 0) continue;
      try {
        if (!smtp) throw new Error("Email is no longer configured.");
        const first = group[0];
        const msg =
          group.length === 1 && first
            ? (() => {
                const r = render({
                  kind: first.kind,
                  subjectType: first.subjectType,
                  subjectId: first.subjectId,
                  payload: first.payload,
                  baseUrl: ctx.config.baseUrl,
                });
                return { subject: r.title, text: `${r.body}\n\n${r.link}\n` };
              })()
            : digestMessage(group, ctx.config.baseUrl);
        await sendMail(deps, smtp, msg);
        await markSent(
          ctx.db,
          group.map((r) => r.id),
          now,
        );
        result.sent += group.length;
        ok += group.length;
      } catch (err) {
        lastError = safeError(err);
        for (const r of group) count(r);
        await markFailedAttempt(ctx.db, group, lastError, now);
      }
    }
    if (smtp && (ok > 0 || lastError !== null)) {
      await setConnectionStatus(
        ctx.db,
        siteId,
        "smtp",
        lastError === null ? { ok: true } : { ok: false, error: lastError },
      );
    }
  }

  await scheduleNextSend(ctx.db, siteId, now, {
    emailWaitsForSweep: !sendNow,
    progressed: result.sent + result.failed + result.retrying > 0,
  });
  return result;
}

/**
 * Makes sure the rows left over are not forgotten. Rows that are due now (a full batch was
 * sent, so more are waiting) get a send job at once. Otherwise the job wakes up at the earliest
 * FUTURE retry time. Overdue rows are never used as the wake-up time: they would hide a later
 * retry behind a time that has already passed.
 */
async function scheduleNextSend(
  db: Db,
  siteId: string,
  now: Date,
  opts: { emailWaitsForSweep: boolean; progressed: boolean },
): Promise<void> {
  // Email rows wait for the hourly sweep when the digest is on, so they are not "due" for this.
  const sendable = opts.emailWaitsForSweep
    ? and(pendingExternal(siteId), eq(notifications.channel, "webhook"))
    : pendingExternal(siteId);
  const [dueNow] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(notifications)
    .where(and(sendable, dueSql(now)));
  // Only chain another immediate run when this one made progress, so rows that cannot be
  // claimed never make the job loop.
  if ((dueNow?.n ?? 0) > 0 && opts.progressed) {
    await enqueueSend(db, siteId);
    return;
  }
  const [next] = await db
    .select({
      at: sql<
        string | null
      >`min((${notifications.payload}->'_delivery'->>'next_attempt_at')::timestamptz) filter (where (${notifications.payload}->'_delivery'->>'next_attempt_at')::timestamptz > ${now}::timestamptz)`,
    })
    .from(notifications)
    .where(pendingExternal(siteId));
  if (!next?.at) return;
  const at = new Date(next.at);
  // One queued wake-up at or before that time is enough.
  const [queued] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.siteId, siteId),
        eq(jobs.type, SEND_JOB),
        eq(jobs.status, "queued"),
        lte(jobs.runAfter, new Date(at.getTime() + 1000)),
      ),
    )
    .limit(1);
  if (!queued) await enqueueSend(db, siteId, at);
}

// ---------------------------------------------------------------------------------------------
// In-app list
// ---------------------------------------------------------------------------------------------

/** In-app rows: status "pending" is unread, "sent" is read. Read state is per site (no user column). */
export async function listInApp(
  ctx: { db: Db; config: Pick<Config, "baseUrl"> },
  siteId: string,
  opts: { unreadOnly: boolean; limit?: number },
) {
  const rows = await ctx.db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.siteId, siteId),
        eq(notifications.channel, "in_app"),
        opts.unreadOnly ? eq(notifications.status, "pending") : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(opts.limit ?? 50);
  const [unread] = await ctx.db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(notifications)
    .where(
      and(
        eq(notifications.siteId, siteId),
        eq(notifications.channel, "in_app"),
        eq(notifications.status, "pending"),
      ),
    );
  return {
    unread_count: unread?.n ?? 0,
    items: rows.map((r) => {
      const c = render({
        kind: r.kind,
        subjectType: r.subjectType,
        subjectId: r.subjectId,
        payload: r.payload,
        baseUrl: ctx.config.baseUrl,
      });
      return {
        id: r.id,
        kind: r.kind,
        title: c.title,
        body: c.body,
        link: c.link,
        read: r.status !== "pending",
        created_at: r.createdAt.toISOString(),
      };
    }),
  };
}

export async function markRead(db: Db, siteId: string, id?: string): Promise<number> {
  const rows = await db
    .update(notifications)
    .set({ status: "sent", sentAt: new Date() })
    .where(
      and(
        eq(notifications.siteId, siteId),
        eq(notifications.channel, "in_app"),
        eq(notifications.status, "pending"),
        id ? eq(notifications.id, id) : undefined,
      ),
    )
    .returning({ id: notifications.id });
  return rows.length;
}

/** A sample row for the test buttons. Not stored. */
export function sampleRow(siteId: string): Row {
  return {
    id: randomUUID(),
    siteId,
    kind: "test",
    subjectType: null,
    subjectId: null,
    payload: { title: "Test notification" },
    channel: "webhook",
    status: "pending",
    error: null,
    sentAt: null,
    createdAt: new Date(),
  };
}

export { webhookBody };
