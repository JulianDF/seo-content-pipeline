import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { HashQueue, SIGNED_IN_RANK } from "./hash-queue.js";

// Stored format: scrypt$N=<n>,r=<r>,p=<p>$<salt base64url>$<hash base64url>
const N = 32768;
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;
const MAX_N = 2 ** 20;

/** Every password hash in this process goes through this queue. */
const queue = new HashQueue();

function derive(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
  len: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      len,
      { N: n, r, p, maxmem: 256 * n * r + 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const key = await queue.run(SIGNED_IN_RANK, () => derive(password, salt, N, R, P, KEY_LEN));
  return `scrypt$N=${N},r=${R},p=${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

type Parsed = { n: number; r: number; p: number; salt: Buffer; key: Buffer };

function parseHash(stored: string): Parsed | null {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") return null;
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1] ?? "");
  if (!m) return null;
  const n = Number(m[1]);
  const r = Number(m[2]);
  const p = Number(m[3]);
  if (n < 2 || n > MAX_N || (n & (n - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 16) return null;
  const salt = Buffer.from(parts[2] ?? "", "base64url");
  const key = Buffer.from(parts[3] ?? "", "base64url");
  if (salt.length === 0 || key.length === 0) return null;
  return { n, r, p, salt, key };
}

/**
 * Constant-time comparison of the derived key. Malformed stored values never match. `rank` is
 * the place in the hash queue (see hash-queue.ts); throws HashQueueFullError when it is full.
 */
export async function verifyPassword(
  password: string,
  stored: string,
  rank = SIGNED_IN_RANK,
): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) return false;
  const key = await queue.run(rank, () =>
    derive(password, parsed.salt, parsed.n, parsed.r, parsed.p, parsed.key.length),
  );
  return timingSafeEqual(key, parsed.key);
}
