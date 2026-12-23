import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, SecretDecryptError } from "../src/crypto/secretbox.js";

const SECRET = "a".repeat(32);
const PLAIN = "sk-test-0123456789abcdef";

describe("secretbox", () => {
  it("round trips and uses a fresh IV each time", () => {
    const a = encryptSecret(PLAIN, SECRET);
    const b = encryptSecret(PLAIN, SECRET);
    expect(a).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain(PLAIN);
    expect(decryptSecret(a, SECRET)).toBe(PLAIN);
    expect(decryptSecret(b, SECRET)).toBe(PLAIN);
  });

  it("detects tampering with the ciphertext or tag", () => {
    const stored = encryptSecret(PLAIN, SECRET);
    const [v, iv, tag, ct] = stored.split(".") as [string, string, string, string];
    const flip = (s: string) => {
      const buf = Buffer.from(s, "base64url");
      buf[0] = (buf[0] ?? 0) ^ 1;
      return buf.toString("base64url");
    };
    expect(() => decryptSecret([v, iv, tag, flip(ct)].join("."), SECRET)).toThrow(
      SecretDecryptError,
    );
    expect(() => decryptSecret([v, iv, flip(tag), ct].join("."), SECRET)).toThrow(
      SecretDecryptError,
    );
  });

  it("fails with a wrong secret and never echoes the input", () => {
    const stored = encryptSecret(PLAIN, SECRET);
    let caught: unknown;
    try {
      decryptSecret(stored, "b".repeat(32));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SecretDecryptError);
    const msg = (caught as Error).message;
    expect(msg).not.toContain(stored);
    expect(msg).not.toContain(PLAIN);
  });

  it("rejects unknown formats", () => {
    expect(() => decryptSecret("v2.a.b.c", SECRET)).toThrow(SecretDecryptError);
    expect(() => decryptSecret("garbage", SECRET)).toThrow(SecretDecryptError);
  });
});
