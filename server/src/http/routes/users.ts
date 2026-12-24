import {
  changePasswordRequestSchema,
  createUserRequestSchema,
  type UserListResponse,
} from "@scp/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isLastEnabledAdmin } from "../../auth/admins.js";
import { recordEvent } from "../../auth/events.js";
import { type Guards, sessionToken } from "../../auth/guards.js";
import { hashPassword, verifyPassword } from "../../auth/password.js";
import { deleteUserSessions, hashToken } from "../../auth/sessions.js";
import type { LoginThrottle } from "../../auth/throttle.js";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { events, jobs, users } from "../../db/schema.js";
import { invalidRequest } from "../../lib/validation.js";

const idParamsSchema = z.object({ id: z.uuid() });

export function registerUserRoutes(
  app: FastifyInstance,
  deps: { db: Db; config: Config; guards: Guards; throttle: LoginThrottle },
): void {
  const { db, config, guards, throttle } = deps;

  app.get(
    "/api/users",
    { preHandler: guards.requireAdmin },
    async (): Promise<UserListResponse> => {
      const rows = await db
        .select({
          id: users.id,
          username: users.username,
          role: users.role,
          disabledAt: users.disabledAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .orderBy(users.createdAt);
      return {
        users: rows.map(({ disabledAt, ...r }) => ({
          ...r,
          disabled: disabledAt !== null,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  );

  app.post("/api/users", { preHandler: guards.requireAdmin }, async (req, reply) => {
    const parsed = createUserRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalidRequest(parsed));
    const { username, password, role } = parsed.data;
    const passwordHash = await hashPassword(password);
    const [created] = await db
      .insert(users)
      .values({ username, passwordHash, role })
      .onConflictDoNothing()
      .returning({ id: users.id, username: users.username, role: users.role });
    if (!created) return reply.code(409).send({ error: "username_taken" });
    await recordEvent(db, {
      type: "user.created",
      actorUserId: req.user?.id,
      subjectId: created.id,
      data: { username: created.username, role: created.role },
    });
    return reply.code(201).send({ user: created });
  });

  app.delete("/api/users/:id", { preHandler: guards.requireAdmin }, async (req, reply) => {
    const params = idParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(400).send(invalidRequest(params));
    const [target] = await db.select().from(users).where(eq(users.id, params.data.id)).limit(1);
    if (!target) return reply.code(404).send({ error: "not_found" });
    if (target.id === req.user?.id) return reply.code(409).send({ error: "cannot_delete_self" });
    if (target.username === config.adminUsername) {
      return reply.code(409).send({ error: "cannot_delete_bootstrap_admin" });
    }
    const deleted = await db.transaction(async (tx) => {
      // The last enabled admin stays, also when two admins delete each other at once.
      if (await isLastEnabledAdmin(tx, target.id)) return false;
      // events and jobs reference users without ON DELETE; detach history, keep the rows.
      await tx.update(events).set({ actorUserId: null }).where(eq(events.actorUserId, target.id));
      await tx.update(jobs).set({ createdBy: null }).where(eq(jobs.createdBy, target.id));
      // Sessions go with the user (ON DELETE CASCADE).
      await tx.delete(users).where(eq(users.id, target.id));
      return true;
    });
    if (!deleted) return reply.code(409).send({ error: "last_admin" });
    await recordEvent(db, {
      type: "user.deleted",
      actorUserId: req.user?.id,
      subjectId: target.id,
      data: { username: target.username },
    });
    return reply.code(204).send();
  });

  for (const action of ["disable", "enable"] as const) {
    app.post(
      `/api/users/:id/${action}`,
      { preHandler: guards.requireAdmin },
      async (req, reply) => {
        const params = idParamsSchema.safeParse(req.params);
        if (!params.success) return reply.code(400).send(invalidRequest(params));
        const [target] = await db.select().from(users).where(eq(users.id, params.data.id)).limit(1);
        if (!target) return reply.code(404).send({ error: "not_found" });
        if (action === "disable") {
          if (target.id === req.user?.id) {
            return reply.code(409).send({ error: "cannot_disable_self" });
          }
          // The last enabled admin cannot be disabled, also when two admins disable each other
          // at once.
          const blocked = await db.transaction(async (tx) => {
            if (await isLastEnabledAdmin(tx, target.id)) return true;
            await tx
              .update(users)
              .set({ disabledAt: target.disabledAt ?? new Date(), updatedAt: new Date() })
              .where(eq(users.id, target.id));
            await deleteUserSessions(tx, target.id);
            return false;
          });
          if (blocked) return reply.code(409).send({ error: "last_admin" });
        } else {
          await db
            .update(users)
            .set({ disabledAt: null, updatedAt: new Date() })
            .where(eq(users.id, target.id));
        }
        await recordEvent(db, {
          type: action === "disable" ? "user.disabled" : "user.enabled",
          actorUserId: req.user?.id,
          subjectId: target.id,
          data: { username: target.username },
        });
        return {
          user: {
            id: target.id,
            username: target.username,
            role: target.role,
            disabled: action === "disable",
          },
        };
      },
    );
  }

  app.post("/api/users/:id/password", { preHandler: guards.requireUser }, async (req, reply) => {
    const params = idParamsSchema.safeParse(req.params);
    const body = changePasswordRequestSchema.safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send(invalidRequest(params, body));
    const actor = req.user;
    if (!actor) throw new Error("requireUser did not set req.user");
    const isSelf = actor.id === params.data.id;
    if (!isSelf && actor.role !== "admin") return reply.code(403).send({ error: "forbidden" });

    const [target] = await db.select().from(users).where(eq(users.id, params.data.id)).limit(1);
    if (!target) return reply.code(404).send({ error: "not_found" });
    if (target.username === config.adminUsername) {
      // The environment is the source of truth for this account (see ensureAdminUser).
      return reply.code(409).send({ error: "password_managed_by_environment" });
    }
    const ownToken = isSelf ? sessionToken(req, config) : undefined;
    if (isSelf) {
      const current = body.data.currentPassword;
      if (!current) return reply.code(403).send({ error: "invalid_current_password" });
      // Counted per session: a stolen session cannot be used to guess the password, from
      // whatever address, and its owner can still sign in and change it in a new session.
      const slot = throttle.reserve(target.username, `session:${hashToken(ownToken ?? "")}`);
      if (!slot.allowed) {
        return reply
          .code(429)
          .header("Retry-After", String(slot.retryAfterSeconds))
          .send({ error: "too_many_attempts" });
      }
      await slot.wait();
      if (!(await verifyPassword(current, target.passwordHash))) {
        await recordEvent(db, {
          type: "user.password_change_failed",
          actorUserId: actor.id,
          subjectId: target.id,
          data: { ip: req.ip },
        });
        return reply.code(403).send({ error: "invalid_current_password" });
      }
      slot.release();
    }
    const passwordHash = await hashPassword(body.data.password);
    const changed = await db.transaction(async (tx) => {
      const rows = await tx
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(
          and(
            eq(users.id, target.id),
            // Someone else reset the password since it was checked: their change stands.
            isSelf ? eq(users.passwordHash, target.passwordHash) : undefined,
          ),
        )
        .returning({ id: users.id });
      if (rows.length === 0) return false;
      // Self-change keeps the current session so the user is not logged out of this browser.
      await deleteUserSessions(tx, target.id, ownToken);
      return true;
    });
    if (!changed) {
      return isSelf
        ? reply.code(403).send({ error: "invalid_current_password" })
        : reply.code(404).send({ error: "not_found" });
    }
    await recordEvent(db, {
      type: "user.password_changed",
      actorUserId: actor.id,
      subjectId: target.id,
    });
    return reply.code(204).send();
  });
}
