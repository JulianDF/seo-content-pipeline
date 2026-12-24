import {
  type NotificationSettings,
  notificationSettingsSchema,
  smtpInputSchema,
  webhookInputSchema,
} from "@scp/shared/notifications";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { registerHandler } from "../../jobs/runner.js";
import {
  deleteConnection,
  describeConnection,
  getConnection,
  setConnection,
  setConnectionStatus,
} from "../../lib/connections.js";
import { recordEvent } from "../../lib/events.js";
import { invalidRequest } from "../../lib/validation.js";
import type { AppModule } from "../types.js";
import { getDeliveryDeps } from "./deps.js";
import {
  listInApp,
  markRead,
  postSigned,
  processDeliveries,
  SEND_JOB,
  sampleRow,
  sendMail,
  webhookBody,
} from "./service.js";
import { getNotificationSettings, setNotificationSettings } from "./settings.js";
import { generateSigningSecret } from "./signing.js";
import { runWatch, WATCH_JOB } from "./watch.js";

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ unread: z.enum(["1", "0", "true", "false"]).optional() });

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (!ipaddr.isValid(h)) return false;
  return ipaddr.parse(h).range() === "loopback";
}

/** Literal private IPs and localhost are refused early. DNS names are checked at send time. */
function literalPrivate(url: URL): boolean {
  const h = url.hostname.replace(/^\[|\]$/g, "");
  if (isLocalHost(h)) return true;
  return ipaddr.isValid(h) && ipaddr.parse(h).range() !== "unicast";
}

const mod: AppModule = {
  name: "notifications",

  registerRoutes(app, ctx) {
    const { db, guards } = ctx;

    // ---- In-app --------------------------------------------------------------------------
    app.get("/api/notifications", { preHandler: guards.requireUser }, async (req, reply) => {
      const q = listQuery.safeParse(req.query);
      if (!q.success) return reply.code(400).send(invalidRequest(q));
      const siteId = await ctx.getSiteId();
      return listInApp(ctx, siteId, {
        unreadOnly: q.data.unread === "1" || q.data.unread === "true",
      });
    });

    app.post("/api/notifications/read-all", { preHandler: guards.requireUser }, async () => ({
      updated: await markRead(db, await ctx.getSiteId()),
    }));

    app.post(
      "/api/notifications/:id/read",
      { preHandler: guards.requireUser },
      async (req, reply) => {
        const p = idParams.safeParse(req.params);
        if (!p.success) return reply.code(400).send(invalidRequest(p));
        await markRead(db, await ctx.getSiteId(), p.data.id);
        return { ok: true };
      },
    );

    // ---- Settings ------------------------------------------------------------------------
    app.get("/api/notifications/settings", { preHandler: guards.requireAdmin }, async () => ({
      settings: await getNotificationSettings(db, await ctx.getSiteId()),
    }));

    app.put(
      "/api/notifications/settings",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const body = notificationSettingsSchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send(invalidRequest(body));
        const value: NotificationSettings = {
          ...body.data,
          email_kinds: [...new Set(body.data.email_kinds)],
          webhook_kinds: [...new Set(body.data.webhook_kinds)],
        };
        const siteId = await ctx.getSiteId();
        await setNotificationSettings(db, siteId, value);
        await recordEvent(db, {
          siteId,
          type: "notifications.settings_saved",
          actorUserId: req.user?.id ?? null,
        });
        return { settings: value };
      },
    );

    // ---- Email ---------------------------------------------------------------------------
    async function emailView(siteId: string) {
      const d = await describeConnection({ db }, siteId, "smtp");
      if (!d) return null;
      return {
        host: d.config.host,
        port: d.config.port,
        secure: d.config.secure,
        from: d.config.from,
        to: d.config.to,
        allow_private: d.config.allow_private === true,
        has_login: d.hasSecret,
        status: d.status,
        last_checked_at: d.lastCheckedAt,
        last_error: d.lastError,
      };
    }

    app.get("/api/notifications/email", { preHandler: guards.requireAdmin }, async () => ({
      connection: await emailView(await ctx.getSiteId()),
    }));

    app.put("/api/notifications/email", { preHandler: guards.requireAdmin }, async (req, reply) => {
      const body = smtpInputSchema.safeParse(req.body);
      if (!body.success) return reply.code(400).send(invalidRequest(body));
      const b = body.data;
      if (b.secure === "none" && !isLocalHost(b.host) && !b.allow_private) {
        return reply.code(400).send({
          error: "insecure_smtp",
          message:
            "Plain SMTP without encryption sends mail, and any login, in clear text. It is only allowed for localhost. Use STARTTLS or TLS, or set allow_private to accept the risk on a trusted private network.",
        });
      }
      const hasUser = b.username !== undefined && b.username !== "";
      const hasPass = b.password !== undefined && b.password !== "";
      let secret: string | null | undefined;
      if (hasUser && hasPass)
        secret = JSON.stringify({ username: b.username, password: b.password });
      else if (b.username === "" && b.password === "") secret = null;
      else if (hasUser !== hasPass) {
        return reply
          .code(400)
          .send({ error: "invalid_request", message: "Send both username and password." });
      }
      const siteId = await ctx.getSiteId();
      if (secret === undefined) {
        // The stored login is only reused for the same server and encryption, or the old password
        // would be sent to a different host.
        const stored = await describeConnection({ db }, siteId, "smtp");
        const sameTarget =
          String(stored?.config.host).toLowerCase() === b.host.toLowerCase() &&
          stored?.config.port === b.port &&
          stored.config.secure === b.secure;
        if (stored?.hasSecret && !sameTarget) {
          return reply.code(400).send({
            error: "password_required",
            message:
              "The server, port or encryption changed, so enter the username and password again, or remove the login. The saved login is not sent to a different server.",
          });
        }
      }
      await setConnection(ctx, siteId, "smtp", {
        config: {
          host: b.host,
          port: b.port,
          secure: b.secure,
          from: b.from,
          to: b.to,
          allow_private: b.allow_private,
        },
        secret,
      });
      await recordEvent(db, {
        siteId,
        type: "notifications.email_saved",
        actorUserId: req.user?.id ?? null,
      });
      return { connection: await emailView(siteId) };
    });

    app.delete(
      "/api/notifications/email",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const siteId = await ctx.getSiteId();
        if (!(await deleteConnection(db, siteId, "smtp"))) {
          return reply.code(404).send({ error: "not_found" });
        }
        await recordEvent(db, {
          siteId,
          type: "notifications.email_removed",
          actorUserId: req.user?.id ?? null,
        });
        return { ok: true };
      },
    );

    app.post(
      "/api/notifications/email/test",
      { preHandler: guards.requireAdmin },
      async (_req, reply) => {
        const siteId = await ctx.getSiteId();
        const conn = await getConnection(ctx, siteId, "smtp");
        if (!conn) return reply.code(404).send({ error: "not_configured" });
        try {
          await sendMail(getDeliveryDeps(), conn, {
            subject: "SEO Content Pipeline: test message",
            text: "This is a test message. Email notifications are set up correctly.\n",
          });
        } catch (err) {
          const message = (err instanceof Error ? err.message : "Sending failed.").slice(0, 300);
          await setConnectionStatus(db, siteId, "smtp", { ok: false, error: message });
          return reply.code(502).send({ error: "send_failed", message });
        }
        await setConnectionStatus(db, siteId, "smtp", { ok: true });
        return { ok: true };
      },
    );

    // ---- Outgoing webhook ----------------------------------------------------------------
    async function webhookView(siteId: string) {
      const d = await describeConnection({ db }, siteId, "webhook");
      if (!d) return null;
      return {
        url: d.config.url,
        events: Array.isArray(d.config.events) ? d.config.events : [],
        allow_private: d.config.allow_private === true,
        has_secret: d.hasSecret,
        status: d.status,
        last_checked_at: d.lastCheckedAt,
        last_error: d.lastError,
      };
    }

    app.get("/api/notifications/webhook", { preHandler: guards.requireAdmin }, async () => ({
      connection: await webhookView(await ctx.getSiteId()),
    }));

    app.put(
      "/api/notifications/webhook",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const body = webhookInputSchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send(invalidRequest(body));
        let url: URL;
        try {
          url = new URL(body.data.url);
        } catch {
          return reply.code(400).send({ error: "invalid_url", message: "The URL is not valid." });
        }
        if (
          (url.protocol !== "http:" && url.protocol !== "https:") ||
          url.username ||
          url.password
        ) {
          return reply.code(400).send({
            error: "invalid_url",
            message: "Use an http or https URL without a user name or password.",
          });
        }
        if (!body.data.allow_private && literalPrivate(url)) {
          return reply.code(400).send({
            error: "private_address",
            message:
              "This address is on localhost or a private network. Enable allow_private if the receiver is yours and on your own network.",
          });
        }
        const siteId = await ctx.getSiteId();
        const existing = await getConnection(ctx, siteId, "webhook");
        const newSecret = existing?.secret ? null : generateSigningSecret();
        await setConnection(ctx, siteId, "webhook", {
          config: {
            url: url.toString(),
            events: [...new Set(body.data.events)],
            allow_private: body.data.allow_private,
          },
          ...(newSecret ? { secret: newSecret } : {}),
        });
        await recordEvent(db, {
          siteId,
          type: "notifications.webhook_saved",
          actorUserId: req.user?.id ?? null,
        });
        // The signing secret is returned here once and never again.
        return {
          connection: await webhookView(siteId),
          ...(newSecret ? { signing_secret: newSecret } : {}),
        };
      },
    );

    app.delete(
      "/api/notifications/webhook",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const siteId = await ctx.getSiteId();
        if (!(await deleteConnection(db, siteId, "webhook"))) {
          return reply.code(404).send({ error: "not_found" });
        }
        await recordEvent(db, {
          siteId,
          type: "notifications.webhook_removed",
          actorUserId: req.user?.id ?? null,
        });
        return { ok: true };
      },
    );

    app.post(
      "/api/notifications/webhook/rotate-secret",
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const siteId = await ctx.getSiteId();
        const existing = await getConnection(ctx, siteId, "webhook");
        if (!existing) return reply.code(404).send({ error: "not_configured" });
        const secret = generateSigningSecret();
        await setConnection(ctx, siteId, "webhook", { config: existing.config, secret });
        await recordEvent(db, {
          siteId,
          type: "notifications.webhook_secret_rotated",
          actorUserId: req.user?.id ?? null,
        });
        return { connection: await webhookView(siteId), signing_secret: secret };
      },
    );

    app.post(
      "/api/notifications/webhook/test",
      { preHandler: guards.requireAdmin },
      async (_req, reply) => {
        const siteId = await ctx.getSiteId();
        const conn = await getConnection(ctx, siteId, "webhook");
        if (!conn) return reply.code(404).send({ error: "not_configured" });
        const row = sampleRow(siteId);
        try {
          const res = await postSigned(getDeliveryDeps(), conn, webhookBody(row, ctx, "", "test"));
          if (res.status < 200 || res.status >= 300) {
            throw new Error(`The receiver answered with HTTP ${res.status}.`);
          }
        } catch (err) {
          const message = (err instanceof Error ? err.message : "Sending failed.").slice(0, 300);
          await setConnectionStatus(db, siteId, "webhook", { ok: false, error: message });
          return reply.code(502).send({ error: "send_failed", message });
        }
        await setConnectionStatus(db, siteId, "webhook", { ok: true });
        return { ok: true };
      },
    );
  },

  registerJobs(ctx) {
    const payloadSchema = z.object({ sweep: z.boolean().optional() }).passthrough();
    registerHandler(SEND_JOB, {
      payloadSchema,
      handler: async ({ siteId, payload }) =>
        processDeliveries(ctx, siteId, { sweep: payload.sweep === true }),
    });
    registerHandler(WATCH_JOB, {
      payloadSchema: z.object({}).passthrough(),
      handler: async ({ siteId }) => runWatch(ctx.db, siteId),
    });
  },

  schedules: [
    {
      key: "notifications.sweep",
      jobType: SEND_JOB,
      payload: { sweep: true },
      intervalSeconds: 3600,
      enabledByDefault: true,
    },
    {
      key: "notifications.watch",
      jobType: WATCH_JOB,
      intervalSeconds: 3600,
      enabledByDefault: true,
    },
  ],
};

export default mod;
