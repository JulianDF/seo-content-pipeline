import type { ConnectionKind, ConnectionStatus } from "@scp/shared";
import { and, eq } from "drizzle-orm";
import type { Config } from "../config.js";
import { decryptSecret, encryptSecret, SecretDecryptError } from "../crypto/secretbox.js";
import type { Db } from "../db/client.js";
import { connections } from "../db/schema.js";

type Deps = { db: Db; config: Pick<Config, "appSecret"> };

/** Server-side view. `secret` is decrypted. Never send this to a client or a log. */
export type Connection = {
  id: string;
  kind: ConnectionKind;
  config: Record<string, unknown>;
  secret: string | null;
  status: ConnectionStatus;
  lastCheckedAt: Date | null;
  lastError: string | null;
};

/** Safe view for APIs: no secret, only whether one is stored. */
export type ConnectionDescription = Omit<Connection, "secret" | "lastCheckedAt"> & {
  hasSecret: boolean;
  lastCheckedAt: string | null;
};

export async function getConnection(
  deps: Deps,
  siteId: string,
  kind: ConnectionKind,
): Promise<Connection | null> {
  const [row] = await deps.db
    .select()
    .from(connections)
    .where(and(eq(connections.siteId, siteId), eq(connections.kind, kind)))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    config: row.config,
    secret: row.secretCiphertext
      ? decryptSecret(row.secretCiphertext, deps.config.appSecret)
      : null,
    status: row.status,
    lastCheckedAt: row.lastCheckedAt,
    lastError: row.lastError,
  };
}

/**
 * For routes that replace a connection's settings. Like getConnection, but a stored secret that
 * can no longer be decrypted (APP_SECRET changed, or a backup restored with another secret) is
 * returned as `secret: null` with `secretUnreadable: true`, so an admin can enter it again. Any
 * other error is thrown.
 */
export async function getConnectionForUpdate(
  deps: Deps,
  siteId: string,
  kind: ConnectionKind,
): Promise<(Connection & { secretUnreadable: boolean }) | null> {
  try {
    const conn = await getConnection(deps, siteId, kind);
    return conn ? { ...conn, secretUnreadable: false } : null;
  } catch (err) {
    if (!(err instanceof SecretDecryptError)) throw err;
    const [row] = await deps.db
      .select()
      .from(connections)
      .where(and(eq(connections.siteId, siteId), eq(connections.kind, kind)))
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind,
      config: row.config,
      secret: null,
      status: row.status,
      lastCheckedAt: row.lastCheckedAt,
      lastError: row.lastError,
      secretUnreadable: true,
    };
  }
}

/** Same as getConnection, without decrypting anything. */
export async function describeConnection(
  deps: { db: Db },
  siteId: string,
  kind: ConnectionKind,
): Promise<ConnectionDescription | null> {
  const [row] = await deps.db
    .select()
    .from(connections)
    .where(and(eq(connections.siteId, siteId), eq(connections.kind, kind)))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    config: row.config,
    hasSecret: row.secretCiphertext !== null,
    status: row.status,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    lastError: row.lastError,
  };
}

/**
 * Creates or updates a connection. `secret: undefined` keeps the stored secret, `null` removes
 * it, a string replaces it. Changing config or secret resets the status to "unknown".
 */
export async function setConnection(
  deps: Deps,
  siteId: string,
  kind: ConnectionKind,
  input: { config: Record<string, unknown>; secret?: string | null },
): Promise<void> {
  const now = new Date();
  const secretPart =
    input.secret === undefined
      ? {}
      : {
          secretCiphertext:
            input.secret === null ? null : encryptSecret(input.secret, deps.config.appSecret),
        };
  await deps.db
    .insert(connections)
    .values({ siteId, kind, config: input.config, ...secretPart, status: "unknown" })
    .onConflictDoUpdate({
      target: [connections.siteId, connections.kind],
      set: {
        config: input.config,
        ...secretPart,
        status: "unknown",
        lastError: null,
        lastCheckedAt: null,
        updatedAt: now,
      },
    });
}

/** Records the result of a connection test. `error` must not contain secrets. */
export async function setConnectionStatus(
  db: Db,
  siteId: string,
  kind: ConnectionKind,
  result: { ok: true } | { ok: false; error: string },
): Promise<void> {
  await db
    .update(connections)
    .set({
      status: result.ok ? "ok" : "error",
      lastError: result.ok ? null : result.error.slice(0, 500),
      lastCheckedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(connections.siteId, siteId), eq(connections.kind, kind)));
}

export async function deleteConnection(
  db: Db,
  siteId: string,
  kind: ConnectionKind,
): Promise<boolean> {
  const rows = await db
    .delete(connections)
    .where(and(eq(connections.siteId, siteId), eq(connections.kind, kind)))
    .returning({ id: connections.id });
  return rows.length > 0;
}
