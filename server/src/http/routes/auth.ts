import { type AuthResponse, loginRequestSchema } from "@scp/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { recordEvent } from "../../auth/events.js";
import { type Guards, sessionToken } from "../../auth/guards.js";
import { hashPassword, verifyPassword } from "../../auth/password.js";
import {
  clearSessionCookie,
  createSession,
  deleteSessionByToken,
  resolveSession,
  setSessionCookie,
} from "../../auth/sessions.js";
import { LoginThrottle } from "../../auth/throttle.js";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { users } from "../../db/schema.js";
import { invalidRequest } from "../../lib/validation.js";

let dummyHash: Promise<string> | undefined;
/** Hash verified for unknown usernames so timing matches a wrong password. */
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword("dummy-password-for-timing");
  return dummyHash;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { db: Db; config: Config; guards: Guards; throttle?: LoginThrottle },
): void {
  const { db, config, guards } = deps;
  const throttle = deps.throttle ?? new LoginThrottle();

  app.post("/api/auth/login", async (req, reply) => {
    const parsed = loginRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalidRequest(parsed));
    const { username, password } = parsed.data;

    // Count the attempt before the slow password check so parallel guesses cannot all pass.
    const slot = throttle.reserve(username, req.ip);
    if (!slot.allowed) {
      return reply
        .code(429)
        .header("Retry-After", String(slot.retryAfterSeconds))
        .send({ error: "too_many_attempts" });
    }

    const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);
    const ok = await verifyPassword(password, user ? user.passwordHash : await getDummyHash());
    // A disabled account gets the same answer as a wrong password, so a username is not revealed.
    if (!user || !ok || user.disabledAt) {
      await recordEvent(db, {
        type: "auth.login_failed",
        data: { username: username.slice(0, 100), ip: req.ip },
      });
      return reply.code(401).send({ error: "invalid_credentials" });
    }

    slot.release();
    const token = await createSession(db, user.id);
    setSessionCookie(reply, config, token);
    await recordEvent(db, {
      type: "auth.login_succeeded",
      actorUserId: user.id,
      subjectId: user.id,
      data: { ip: req.ip },
    });
    const body: AuthResponse = { user: { id: user.id, username: user.username, role: user.role } };
    return body;
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const token = sessionToken(req, config);
    let userId: string | undefined;
    if (token) {
      userId = (await resolveSession(db, token))?.user.id;
      await deleteSessionByToken(db, token);
    }
    clearSessionCookie(reply, config);
    if (userId) {
      await recordEvent(db, { type: "auth.logout", actorUserId: userId, subjectId: userId });
    }
    return reply.code(204).send();
  });

  app.get(
    "/api/auth/me",
    { preHandler: guards.requireUser },
    async (req): Promise<AuthResponse> => {
      if (!req.user) throw new Error("requireUser did not set req.user");
      return { user: req.user };
    },
  );
}
