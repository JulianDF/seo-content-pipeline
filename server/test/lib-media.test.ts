import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  detectMediaType,
  MediaPathError,
  mediaFileName,
  mediaUrl,
  resolveMediaPath,
  storeMedia,
} from "../src/lib/media.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
let png: Buffer;
beforeAll(async () => {
  t = await createTestApp();
  png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "#f00" } })
    .png()
    .toBuffer();
});
afterAll(async () => {
  await t.cleanup();
});

describe("detectMediaType", () => {
  it("detects by content, not by name", async () => {
    expect(detectMediaType(png)?.mime).toBe("image/png");
    const jpg = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#0f0" } })
      .jpeg()
      .toBuffer();
    expect(detectMediaType(jpg)?.ext).toBe("jpg");
    const webp = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#00f" } })
      .webp()
      .toBuffer();
    expect(detectMediaType(webp)?.ext).toBe("webp");
    expect(detectMediaType(Buffer.from("GIF89a...."))?.ext).toBe("gif");
    expect(
      detectMediaType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))?.ext,
    ).toBe("svg");
    expect(detectMediaType(Buffer.from("<html><script>x</script></html>"))).toBeNull();
    expect(detectMediaType(Buffer.from("plain text"))).toBeNull();
  });
});

describe("paths", () => {
  it("resolves inside the folder and refuses escapes", () => {
    const dir = "/data/media";
    expect(resolveMediaPath(dir, "a.png")).toBe("/data/media/a.png");
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "sub/a.png", "..", "a\0.png", ""]) {
      expect(() => resolveMediaPath(dir, bad), bad).toThrow(MediaPathError);
    }
  });

  it("stores content-addressed files, idempotently", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scp-m-"));
    try {
      const a = await storeMedia(dir, png);
      const b = await storeMedia(dir, png);
      expect(a.fileName).toBe(b.fileName);
      expect(a.fileName).toMatch(/^[a-f0-9]{64}\.png$/);
      expect(a.fileName).toBe(mediaFileName(png, a.media));
      expect(mediaUrl(a.fileName)).toBe(`/media/${a.fileName}`);
      expect((await readFile(a.path)).equals(png)).toBe(true);
      await expect(storeMedia(dir, Buffer.from("not an image"))).rejects.toThrow(/Unsupported/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("GET /media/:file", () => {
  it("serves stored files to signed-in users with safe headers", async () => {
    const stored = await storeMedia(t.config.mediaDir, png);
    const ok = await t.request("editor", "GET", mediaUrl(stored.fileName));
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-type"]).toBe("image/png");
    expect(ok.headers["x-content-type-options"]).toBe("nosniff");
    expect(ok.headers["content-security-policy"]).toBe("default-src 'none'");
    expect(Buffer.from(ok.rawPayload).equals(png)).toBe(true);
    expect((await t.request("anon", "GET", mediaUrl(stored.fileName))).statusCode).toBe(401);
  });

  it("serves SVG as an image with a locked-down CSP", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const stored = await storeMedia(t.config.mediaDir, svg);
    const res = await t.request("admin", "GET", mediaUrl(stored.fileName));
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'");
  });

  it("returns 404 for unknown files and anything that is not a content-addressed name", async () => {
    const missing = `/media/${"0".repeat(64)}.png`;
    expect((await t.request("admin", "GET", missing)).statusCode).toBe(404);
    for (const bad of [
      "/media/..%2Fsecret",
      "/media/%2e%2e%2f%2e%2e%2fetc%2fpasswd",
      "/media/x.png",
      "/media/.env",
    ]) {
      expect((await t.request("admin", "GET", bad)).statusCode, bad).toBe(404);
    }
  });
});
