import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
/** Fixed HKDF info string. Changing it makes every stored secret unreadable. */
const HKDF_INFO = "seo-content-pipeline/secretbox/v1";
const HKDF_SALT = Buffer.alloc(0);

/** Thrown when a stored secret cannot be decrypted. Never carries the input or the key. */
export class SecretDecryptError extends Error {
  constructor(reason: "format" | "auth") {
    super(
      reason === "format"
        ? "Stored secret has an unknown format."
        : "Stored secret could not be decrypted. APP_SECRET may have changed or the value was altered.",
    );
    this.name = "SecretDecryptError";
  }
}

function deriveKey(appSecret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", appSecret, HKDF_SALT, HKDF_INFO, KEY_BYTES));
}

/** Encrypts with AES-256-GCM. Output: `v1.<iv>.<tag>.<ciphertext>`, each part base64url. */
export function encryptSecret(plain: string, appSecret: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(appSecret), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, ciphertext]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
}

export function decryptSecret(stored: string, appSecret: string): string {
  const parts = stored.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretDecryptError("format");
  const [, ivB64, tagB64, ctB64] = parts as [string, string, string, string];
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(ctB64, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SecretDecryptError("format");
  try {
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(appSecret), iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretDecryptError("auth");
  }
}
