import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config.js";

const valid = {
  DATABASE_URL: "postgres://u:p@localhost/db",
  APP_SECRET: "x".repeat(32),
  ADMIN_PASSWORD: "a-long-enough-password",
};

describe("config", () => {
  it("applies defaults", () => {
    const c = parseConfig(valid);
    expect(c.port).toBe(3000);
    expect(c.adminUsername).toBe("admin");
    expect(c.mediaDir).toBe("/data/media");
  });

  it("parses TRUST_PROXY as none, a hop count, or an IP/CIDR list", () => {
    expect(parseConfig(valid).trustProxy).toBe(false);
    expect(parseConfig({ ...valid, TRUST_PROXY: "" }).trustProxy).toBe(false);
    expect(parseConfig({ ...valid, TRUST_PROXY: "2" }).trustProxy).toBe(2);
    expect(parseConfig({ ...valid, TRUST_PROXY: "10.0.0.0/8, 172.18.0.2" }).trustProxy).toEqual([
      "10.0.0.0/8",
      "172.18.0.2",
    ]);
    expect(() => parseConfig({ ...valid, TRUST_PROXY: "yes please" })).toThrow(ConfigError);
  });

  it("treats empty optional values as unset", () => {
    const c = parseConfig({ ...valid, APP_PORT: "", ANTHROPIC_API_KEY: "" });
    expect(c.port).toBe(3000);
    expect(c.providerKeys.anthropic).toBeUndefined();
  });

  it("rejects missing required values and names them", () => {
    expect(() => parseConfig({})).toThrow(ConfigError);
    try {
      parseConfig({});
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain("DATABASE_URL");
      expect(msg).toContain("APP_SECRET");
      expect(msg).toContain("ADMIN_PASSWORD");
    }
  });

  it("rejects a short secret without echoing it", () => {
    const secret = "short-secret-value";
    try {
      parseConfig({ ...valid, APP_SECRET: secret });
      expect.unreachable();
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain("APP_SECRET");
      expect(msg).not.toContain(secret);
    }
  });

  it.each(["admin", "password", "short"])("rejects weak admin password %s", (pw) => {
    try {
      parseConfig({ ...valid, ADMIN_PASSWORD: pw.padEnd(pw === "short" ? 5 : 0, "x") });
      expect.unreachable();
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain("ADMIN_PASSWORD");
      expect(msg).not.toContain(`: ${pw}`);
    }
  });

  it("rejects the literal weak words even when padded to length by case", () => {
    expect(() => parseConfig({ ...valid, ADMIN_PASSWORD: "Password" })).toThrow(ConfigError);
  });
});
