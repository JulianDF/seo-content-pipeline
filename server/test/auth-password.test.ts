import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/password.js";

describe("password hashing", () => {
  it("round trips and encodes parameters", async () => {
    const h = await hashPassword("a-secret-passphrase");
    expect(h).toMatch(/^scrypt\$N=\d+,r=\d+,p=\d+\$[\w-]+\$[\w-]+$/);
    expect(h).not.toContain("a-secret-passphrase");
    expect(await verifyPassword("a-secret-passphrase", h)).toBe(true);
  });

  it("rejects a wrong password and uses a fresh salt per hash", async () => {
    const a = await hashPassword("same-password-1");
    const b = await hashPassword("same-password-1");
    expect(a).not.toBe(b);
    expect(await verifyPassword("same-password-2", a)).toBe(false);
  });

  it("rejects malformed stored values", async () => {
    expect(await verifyPassword("x", "")).toBe(false);
    expect(await verifyPassword("x", "bcrypt$abc")).toBe(false);
    expect(await verifyPassword("x", "scrypt$N=3,r=8,p=1$YWJj$YWJj")).toBe(false);
    expect(await verifyPassword("x", "scrypt$N=999999999,r=8,p=1$YWJj$YWJj")).toBe(false);
  });
});
