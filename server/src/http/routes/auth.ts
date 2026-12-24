import { type AuthResponse, loginRequestSchema } from "@scp/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { recordEvent } from "../../auth/events.js";
import { type Guards, sessionToken } from "../../auth/guards.js";
import { HashQueueFullError } from "../../auth/hash-queue.js";
import { hashPassword, verifyPassword } from "../../auth/password.js";
import {
  clearSessionCookie,
  createSession,
  deleteSessionByToken,
  deleteUserSessions,
  resolveSession,
  setSessionCookie,
} from "../../auth/sessions.js";
import type { LoginThrottle } from "../../auth/throttle.js";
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
  deps: { db: Db; config: Config; guards: Guards; throttle: LoginThrottle },
): void {
  const { db, config, guards, throttle } = deps;
  // Made at start, or the first unknown username after a restart would take twice as long.
  void getDummyHash().catch(() => {
    dummyHash = undefined;
  });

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

    // Many recent attempts on this name, from any client, slow it down. They never refuse it.
    await slot.wait();
    const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);
    let ok: boolean;
    try {
      const hash = user ? user.passwordHash : await getDummyHash();
      ok = await verifyPassword(password, hash, slot.rank);
    } catch (err) {
      // The password was never checked, so this does not count as a guess.
      if (err instanceof HashQueueFullError) slot.cancel();
      throw err;
    }
    // A disabled account gets the same answer as a wrong password, so a username is not revealed.
    // So does a password that was changed while it was being checked.
    const session = user && ok && !user.disabledAt ? await createSession(db, user) : null;
    if (!user || !session) {
      await recordEvent(db, {
        type: "auth.login_failed",
        // An unknown name may be a password typed into the wrong field, so it is not kept.
        data: { username: user ? user.username : null, ip: req.ip },
      });
      return reply.code(401).send({ error: "invalid_credentials" });
    }

    slot.release();
    setSessionCookie(reply, config, session.token, session.expiresAt);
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

  /** Ends every session of the signed-in user, including this one. */
  app.post(
    "/api/auth/logout-everywhere",
    { preHandler: guards.requireUser },
    async (req, reply) => {
      const user = req.user;
      if (!user) throw new Error("requireUser did not set req.user");
      await deleteUserSessions(db, user.id);
      clearSessionCookie(reply, config);
      await recordEvent(db, {
        type: "auth.logout_everywhere",
        actorUserId: user.id,
        subjectId: user.id,
      });
      return reply.code(204).send();
    },
  );

  app.get(
    "/api/auth/me",
    { preHandler: guards.requireUser },
    async (req): Promise<AuthResponse> => {
      if (!req.user) throw new Error("requireUser did not set req.user");
      return { user: req.user };
    },
  );
}
