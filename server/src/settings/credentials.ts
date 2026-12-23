import type { Provider } from "@scp/shared";
import { PROVIDERS } from "@scp/shared";
import { and, eq } from "drizzle-orm";
import type { Config } from "../config.js";
import { decryptSecret, encryptSecret, SecretDecryptError } from "../crypto/secretbox.js";
import type { Db } from "../db/client.js";
import { providerCredentials } from "../db/schema.js";
import { StoredKeyUnreadableError } from "../llm/errors.js";

export type CredentialDeps = { db: Db; config: Config };
export type KeySource = "settings" | "env";

/** What may leave this module towards the HTTP layer. Never the key. */
export type CredentialSummary = {
  provider: Provider;
  source: KeySource;
  last4: string;
  updated_at: string | null;
  /** Safe text when the stored key cannot be decrypted (for example APP_SECRET changed), else null. */
  problem: string | null;
};

export type ResolvedKey = { key: string; source: KeySource };

function last4(key: string): string {
  return key.slice(-4);
}

/** Stores or replaces the Settings key for a provider. */
export async function storeKey(
  deps: CredentialDeps,
  siteId: string,
  provider: Provider,
  key: string,
): Promise<void> {
  const ciphertext = encryptSecret(key, deps.config.appSecret);
  const now = new Date();
  await deps.db
    .insert(providerCredentials)
    .values({ siteId, provider, ciphertext, last4: last4(key), updatedAt: now })
    .onConflictDoUpdate({
      target: [providerCredentials.siteId, providerCredentials.provider],
      set: { ciphertext, last4: last4(key), updatedAt: now },
    });
}

/** Deletes the Settings key. Returns whether one existed. An env key stays in effect. */
export async function deleteKey(
  deps: CredentialDeps,
  siteId: string,
  provider: Provider,
): Promise<boolean> {
  const rows = await deps.db
    .delete(providerCredentials)
    .where(and(eq(providerCredentials.siteId, siteId), eq(providerCredentials.provider, provider)))
    .returning({ id: providerCredentials.id });
  return rows.length > 0;
}

/**
 * Settings key first, then the environment. For the provider layer only: the result holds a
 * plaintext key and must never be passed to an HTTP response or a log. Throws
 * StoredKeyUnreadableError when the stored key cannot be decrypted.
 */
export async function resolveKey(
  deps: CredentialDeps,
  siteId: string,
  provider: Provider,
): Promise<ResolvedKey | null> {
  const [row] = await deps.db
    .select({ ciphertext: providerCredentials.ciphertext })
    .from(providerCredentials)
    .where(and(eq(providerCredentials.siteId, siteId), eq(providerCredentials.provider, provider)))
    .limit(1);
  if (row) {
    try {
      return { key: decryptSecret(row.ciphertext, deps.config.appSecret), source: "settings" };
    } catch (err) {
      if (err instanceof SecretDecryptError) throw new StoredKeyUnreadableError(provider);
      throw err;
    }
  }
  const env = deps.config.providerKeys[provider];
  return env ? { key: env, source: "env" } : null;
}

/** One summary per provider that has a key, Settings winning over the environment. */
export async function listKeys(deps: CredentialDeps, siteId: string): Promise<CredentialSummary[]> {
  const rows = await deps.db
    .select({
      provider: providerCredentials.provider,
      ciphertext: providerCredentials.ciphertext,
      last4: providerCredentials.last4,
      updatedAt: providerCredentials.updatedAt,
    })
    .from(providerCredentials)
    .where(eq(providerCredentials.siteId, siteId));
  const out: CredentialSummary[] = [];
  for (const provider of PROVIDERS) {
    const row = rows.find((r) => r.provider === provider);
    if (row) {
      let problem: string | null = null;
      try {
        decryptSecret(row.ciphertext, deps.config.appSecret);
      } catch (err) {
        if (!(err instanceof SecretDecryptError)) throw err;
        problem = new StoredKeyUnreadableError(provider).message;
      }
      out.push({
        provider,
        source: "settings",
        last4: row.last4,
        updated_at: row.updatedAt.toISOString(),
        problem,
      });
      continue;
    }
    const env = deps.config.providerKeys[provider];
    if (env)
      out.push({ provider, source: "env", last4: last4(env), updated_at: null, problem: null });
  }
  return out;
}
