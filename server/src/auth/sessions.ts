import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt, ne } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import type { AuthUser } from "./guards.js";

export const SESSION_COOKIE = "scp_session";

/**
 * Cookie name for this process. In development the app port is appended so several local
 * dev servers on different ports (same host, cookies ignore ports) do not overwrite each
 * other's sessions. Production and test use the plain name.
 */
export function sessionCookieName(config: Pick<Config, "nodeEnv" | "port">): string {
  return config.nodeEnv === "development" ? `${SESSION_COOKIE}_${config.port}` : SESSION_COOKIE;
}
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const TOUCH_INTERVAL_MS = 60 * 1000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function setSessionCookie(
  reply: FastifyReply,
  config: Pick<Config, "baseUrl" | "nodeEnv" | "port">,
  token: string,
): void {
  reply.setCookie(sessionCookieName(config), token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.baseUrl.startsWith("https:"),
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export function clearSessionCookie(
  reply: FastifyReply,
  config: Pick<Config, "baseUrl" | "nodeEnv" | "port">,
): void {
  reply.clearCookie(sessionCookieName(config), {
    httpOnly: true,
    sameSite: "lax",
    secure: config.baseUrl.startsWith("https:"),
    path: "/",
  });
}

/** Creates a session and returns the raw token. Only its SHA-256 hash is stored. */
export async function createSession(db: Db, userId: string, now = new Date()): Promise<string> {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  const token = randomBytes(32).toString("base64url");
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
  });
  return token;
}

export type ResolvedSession = { user: AuthUser; renewed: boolean };

/** Looks up a live session by raw token and slides its expiry (at most once a minute). */
export async function resolveSession(
  db: Db,
  token: string,
  now = new Date(),
): Promise<ResolvedSession | null> {
  const id = hashToken(token);
  const [row] = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      userId: users.id,
      username: users.username,
      role: users.role,
      disabledAt: users.disabledAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id))
    .limit(1);
  if (!row) return null;
  if (row.disabledAt) {
    await db.delete(sessions).where(eq(sessions.userId, row.userId));
    return null;
  }
  if (row.expiresAt.getTime() <= now.getTime()) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  let renewed = false;
  if (now.getTime() - row.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) })
      .where(eq(sessions.id, id));
    renewed = true;
  }
  return { user: { id: row.userId, username: row.username, role: row.role }, renewed };
}

export async function deleteSessionByToken(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Deletes all sessions of a user, optionally keeping the one with the given raw token. */
export async function deleteUserSessions(
  db: Db,
  userId: string,
  exceptToken?: string,
): Promise<void> {
  await db
    .delete(sessions)
    .where(
      exceptToken
        ? and(eq(sessions.userId, userId), ne(sessions.id, hashToken(exceptToken)))
        : eq(sessions.userId, userId),
    );
}
