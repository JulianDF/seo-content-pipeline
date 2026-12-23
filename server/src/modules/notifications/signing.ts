import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Signature of one outgoing webhook: sha256= plus hex HMAC-SHA256 of "<timestamp>.<raw body>". */
export function signWebhook(secret: string, timestamp: string, rawBody: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

/** Constant-time check, for tests and for the README example. */
export function verifyWebhook(
  secret: string,
  timestamp: string,
  rawBody: string,
  signature: string,
): boolean {
  const a = Buffer.from(signWebhook(secret, timestamp, rawBody));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function generateSigningSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}
