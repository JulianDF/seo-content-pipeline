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
/** A session ends after this long without use. */
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** A session ends this long after sign-in, however much it is used. */
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const TOUCH_INTERVAL_MS = 60 * 1000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function setSessionCookie(
  reply: FastifyReply,
  config: Pick<Config, "baseUrl" | "nodeEnv" | "port">,
  token: string,
  expiresAt: Date,
): void {
  reply.setCookie(sessionCookieName(config), token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.baseUrl.startsWith("https:"),
    path: "/",
    maxAge: Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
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

function expiryFrom(now: Date, createdAt: Date): Date {
  return new Date(
    Math.min(now.getTime() + SESSION_TTL_MS, createdAt.getTime() + SESSION_MAX_AGE_MS),
  );
}

export type NewSession = { token: string; expiresAt: Date };

/**
 * Creates a session for a user whose password was just verified against `passwordHash`, and
 * returns the raw token. Only its SHA-256 hash is stored. Returns null when the password was
 * changed or the user disabled or deleted in the meantime. The row lock makes a password change
 * wait, so its removal of sessions also covers this one.
 */
export async function createSession(
  db: Db,
  user: { id: string; passwordHash: string },
  now = new Date(),
): Promise<NewSession | null> {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  const token = randomBytes(32).toString("base64url");
  const expiresAt = expiryFrom(now, now);
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ passwordHash: users.passwordHash, disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, user.id))
      .for("share");
    if (!current || current.disabledAt || current.passwordHash !== user.passwordHash) return null;
    await tx.insert(sessions).values({
      id: hashToken(token),
      userId: user.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
    });
    return { token, expiresAt };
  });
}

/** `renewedUntil` is set when this use moved the expiry. */
export type ResolvedSession = { user: AuthUser; renewedUntil: Date | null };

/**
 * Looks up a live session by raw token and slides its expiry (at most once a minute), never past
 * SESSION_MAX_AGE_MS after sign-in.
 */
export async function resolveSession(
  db: Db,
  token: string,
  now = new Date(),
): Promise<ResolvedSession | null> {
  const id = hashToken(token);
  const [row] = await db
    .select({
      sessionId: sessions.id,
      createdAt: sessions.createdAt,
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
  const tooOld = now.getTime() - row.createdAt.getTime() >= SESSION_MAX_AGE_MS;
  if (tooOld || row.expiresAt.getTime() <= now.getTime()) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  let renewedUntil: Date | null = null;
  if (now.getTime() - row.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
    renewedUntil = expiryFrom(now, row.createdAt);
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: renewedUntil })
      .where(eq(sessions.id, id));
  }
  return { user: { id: row.userId, username: row.username, role: row.role }, renewedUntil };
}

export async function deleteSessionByToken(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Deletes all sessions of a user, optionally keeping the one with the given raw token. */
export async function deleteUserSessions(
  db: Pick<Db, "delete">,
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
