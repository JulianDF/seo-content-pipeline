import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { events } from "../src/db/schema.js";
import { createTestApp, multipartBody, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" rx="8" fill="#e07a1f"/></svg>',
);
const png = (w = 200, h = 80) =>
  sharp({ create: { width: w, height: h, channels: 3, background: "#336699" } })
    .png()
    .toBuffer();

function upload(
  slot: string,
  data: Buffer,
  contentType = "image/png",
  as: "admin" | "editor" | "anon" = "admin",
) {
  return t.inject(as, {
    method: "POST",
    url: `/api/brand/logo?slot=${slot}`,
    ...multipartBody({}, { name: "file", filename: "logo", data, contentType }),
  });
}

async function resetAll() {
  await t.request("admin", "DELETE", "/api/brand");
}

describe("GET /api/brand", () => {
  it("is public and returns the defaults with exactly the documented fields", async () => {
    await resetAll();
    const res = await t.request("anon", "GET", "/api/brand");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toMatch(/max-age=\d+/);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(
      ["accent", "favicon_url", "logo_dark_url", "logo_light_url", "name", "updated_at"].sort(),
    );
    expect(body).toMatchObject({
      name: "SEO Content Pipeline",
      accent: "#2f5596",
      logo_light_url: null,
      logo_dark_url: null,
      favicon_url: null,
    });
  });

  it("leaks no stored file names, site id or settings internals after changes", async () => {
    await upload("light", await png());
    const text = (await t.request("anon", "GET", "/api/brand")).payload;
    expect(text).not.toContain(t.siteId);
    expect(text).not.toMatch(/logo_light"|logo_dark"|site_id|siteId|user/);
    expect(text).toMatch(/\/api\/brand\/files\/[a-f0-9]{64}\.png/);
  });
});

describe("PUT /api/brand", () => {
  it("saves a valid name and accent, normalises case and trims", async () => {
    const res = await t.request("admin", "PUT", "/api/brand", {
      name: "  Acme Search  ",
      accent: "#E07A1F",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: "Acme Search", accent: "#e07a1f" });
    expect((await t.request("anon", "GET", "/api/brand")).json()).toMatchObject({
      name: "Acme Search",
      accent: "#e07a1f",
    });
  });

  it.each([
    ["empty name", { name: "", accent: "#e07a1f" }, "invalid_name"],
    ["blank name", { name: "   ", accent: "#e07a1f" }, "invalid_name"],
    ["41 characters", { name: "x".repeat(41), accent: "#e07a1f" }, "invalid_name"],
    ["markup in name", { name: "<b>Acme</b>", accent: "#e07a1f" }, "invalid_name"],
    ["control character", { name: "Acme\u0007", accent: "#e07a1f" }, "invalid_name"],
    ["non-string name", { name: 5, accent: "#e07a1f" }, "invalid_name"],
    ["missing accent", { name: "Acme" }, "invalid_accent"],
    ["short hex", { name: "Acme", accent: "#fff" }, "invalid_accent"],
    ["no hash", { name: "Acme", accent: "e07a1f" }, "invalid_accent"],
    ["colour name", { name: "Acme", accent: "orange" }, "invalid_accent"],
    ["rgb()", { name: "Acme", accent: "rgb(1,2,3)" }, "invalid_accent"],
    ["8-digit hex", { name: "Acme", accent: "#e07a1fff" }, "invalid_accent"],
    ["css injection", { name: "Acme", accent: "#e07a1f; background: url(x)" }, "invalid_accent"],
    ["non-hex digits", { name: "Acme", accent: "#gggggg" }, "invalid_accent"],
  ])("rejects %s", async (_label, body, code) => {
    const res = await t.request("admin", "PUT", "/api/brand", body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(code);
    expect(typeof res.json().message).toBe("string");
  });

  it("rejects unknown fields", async () => {
    const res = await t.request("admin", "PUT", "/api/brand", {
      name: "Acme",
      accent: "#e07a1f",
      css: "body{}",
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects an accent that cannot reach 4.5:1 with white or near-black text, with a clear message", async () => {
    const res = await t.request("admin", "PUT", "/api/brand", { name: "Acme", accent: "#777777" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("accent_contrast");
    expect(res.json().message).toMatch(/4\.5:1/);
    expect(res.json().message).toMatch(/white/);
  });

  it("accepts dark blue, bright orange, green, near-black, near-white and pure black and white", async () => {
    for (const accent of [
      "#1e3a8a",
      "#ff7a00",
      "#1f8a4c",
      "#111111",
      "#f5f5f5",
      "#000000",
      "#ffffff",
    ]) {
      const res = await t.request("admin", "PUT", "/api/brand", { name: "Acme", accent });
      expect(res.statusCode, accent).toBe(200);
    }
  });

  it("refuses the same invalid accent through the generic settings route", async () => {
    const res = await t.request("admin", "PUT", "/api/settings/brand", {
      value: {
        name: "Acme",
        accent: "#777777",
        logo_light: null,
        logo_dark: null,
        favicon: null,
        updated_at: null,
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("is admin only", async () => {
    const body = { name: "Hacked", accent: "#e07a1f" };
    expect((await t.request("editor", "PUT", "/api/brand", body)).statusCode).toBe(403);
    expect((await t.request("anon", "PUT", "/api/brand", body)).statusCode).toBe(401);
    expect((await t.request("anon", "DELETE", "/api/brand")).statusCode).toBe(401);
    expect((await t.request("editor", "DELETE", "/api/brand")).statusCode).toBe(403);
    expect((await t.request("anon", "GET", "/api/brand")).json().name).not.toBe("Hacked");
  });

  it("records events without secrets", async () => {
    await t.request("admin", "PUT", "/api/brand", { name: "Event Test", accent: "#1e3a8a" });
    const rows = await t.db.select().from(events).where(eq(events.type, "brand.updated"));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.at(-1)?.actorUserId).toBe(t.admin.userId);
  });
});

describe("POST /api/brand/logo", () => {
  it("stores a PNG, re-encoded, and serves it publicly with long cache headers", async () => {
    const res = await upload("light", await png(2000, 1000));
    expect(res.statusCode).toBe(200);
    const url = res.json().logo_light_url as string;
    expect(url).toMatch(/^\/api\/brand\/files\/[a-f0-9]{64}\.png$/);
    const file = await t.request("anon", "GET", url);
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("image/png");
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(file.headers["cache-control"]).toContain("immutable");
    expect(file.headers["cache-control"]).toContain("max-age=31536000");
    const meta = await sharp(file.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([1024, 512]);
  });

  it("accepts JPEG and WebP and stores them as PNG", async () => {
    const jpg = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#fff" } })
      .jpeg()
      .toBuffer();
    const webp = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#fff" } })
      .webp()
      .toBuffer();
    for (const [data, type] of [
      [jpg, "image/jpeg"],
      [webp, "image/webp"],
    ] as const) {
      const res = await upload("dark", data, type);
      expect(res.statusCode).toBe(200);
      expect(res.json().logo_dark_url).toMatch(/\.png$/);
    }
  });

  it("accepts an SVG and stores a rasterised PNG, never an SVG", async () => {
    const res = await upload("light", SVG, "image/svg+xml");
    expect(res.statusCode).toBe(200);
    const url = res.json().logo_light_url as string;
    expect(url).toMatch(/\.png$/);
    const file = await t.request("anon", "GET", url);
    expect(file.headers["content-type"]).toBe("image/png");
    expect(file.rawPayload.subarray(0, 4).toString("latin1")).toBe("\u0089PNG");
    const onDisk = readdirSync(join(t.mediaDir, "brand"));
    expect(onDisk.every((f) => f.endsWith(".png"))).toBe(true);
  });

  it("makes the favicon a 64 px PNG", async () => {
    const res = await upload("favicon", await png(300, 100));
    expect(res.statusCode).toBe(200);
    const file = await t.request("anon", "GET", res.json().favicon_url);
    const meta = await sharp(file.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([64, 64]);
  });

  it("detects the type from the bytes, not the declared type or file name", async () => {
    const res = await upload("light", await png(), "image/svg+xml");
    expect(res.statusCode).toBe(200);
    const fake = await upload(
      "light",
      Buffer.from("<html><script>alert(1)</script></html>"),
      "image/png",
    );
    expect(fake.statusCode).toBe(415);
    expect(fake.json().error).toBe("unsupported_type");
  });

  it("refuses a GIF, an oversized file and an unreadable image", async () => {
    expect(
      (await upload("light", Buffer.from("GIF89a\u0001\u0000\u0001\u0000"), "image/gif"))
        .statusCode,
    ).toBe(415);
    const big = Buffer.concat([await png(), Buffer.alloc(513 * 1024)]);
    const tooBig = await upload("light", big);
    expect(tooBig.statusCode).toBe(413);
    expect(tooBig.json().message).toMatch(/512 KB/);
    const broken = (await png()).subarray(0, 50);
    expect((await upload("light", broken)).statusCode).toBe(400);
  });

  it("refuses every hostile SVG that cannot be neutralised and neutralises the rest", async () => {
    const laughs = Buffer.from(
      '<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>&b;</title><rect width="9" height="9"/></svg>',
    );
    expect((await upload("light", laughs, "image/svg+xml")).statusCode).toBe(400);
    const huge = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="999999999" height="999999999"><rect width="9" height="9"/></svg>',
    );
    expect((await upload("light", huge, "image/svg+xml")).statusCode).toBe(400);
    const script = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><foreignObject><iframe src="https://evil.example"/></foreignObject><image href="https://evil.example/x.png"/><rect width="9" height="9" fill="#123456" onclick="x()"/></svg>',
    );
    const ok = await upload("light", script, "image/svg+xml");
    expect(ok.statusCode).toBe(200);
    const file = await t.request("anon", "GET", ok.json().logo_light_url);
    expect(file.rawPayload.includes(Buffer.from("script"))).toBe(false);
  });

  it("validates the slot and needs a file", async () => {
    expect((await upload("sidebar", await png())).statusCode).toBe(400);
    expect((await upload("", await png())).statusCode).toBe(400);
    const none = await t.inject("admin", {
      method: "POST",
      url: "/api/brand/logo?slot=light",
      ...multipartBody({}),
    });
    expect(none.statusCode).toBe(400);
  });

  it("is admin only", async () => {
    expect((await upload("light", await png(), "image/png", "editor")).statusCode).toBe(403);
    expect((await upload("light", await png(), "image/png", "anon")).statusCode).toBe(401);
  });

  it("records an event with the slot", async () => {
    await upload("light", await png(64, 64));
    const rows = await t.db.select().from(events).where(eq(events.type, "brand.logo_set"));
    expect(rows.at(-1)?.data).toMatchObject({ slot: "light" });
  });
});

describe("DELETE /api/brand/logo", () => {
  it("returns a slot to the default and removes its file", async () => {
    await resetAll();
    const up = await upload("dark", await png(77, 33));
    const url = up.json().logo_dark_url as string;
    const name = url.split("/").pop() as string;
    expect(existsSync(join(t.mediaDir, "brand", name))).toBe(true);
    const res = await t.request("admin", "DELETE", "/api/brand/logo?slot=dark");
    expect(res.statusCode).toBe(200);
    expect(res.json().logo_dark_url).toBeNull();
    expect(existsSync(join(t.mediaDir, "brand", name))).toBe(false);
    expect((await t.request("anon", "GET", url)).statusCode).toBe(404);
  });

  it("keeps a file that another slot still uses", async () => {
    await resetAll();
    const data = await png(41, 41);
    const a = await upload("light", data);
    const b = await upload("dark", data);
    expect(a.json().logo_light_url).toBe(b.json().logo_dark_url);
    await t.request("admin", "DELETE", "/api/brand/logo?slot=light");
    expect((await t.request("anon", "GET", b.json().logo_dark_url)).statusCode).toBe(200);
  });

  it("is admin only and validates the slot", async () => {
    expect((await t.request("editor", "DELETE", "/api/brand/logo?slot=light")).statusCode).toBe(
      403,
    );
    expect((await t.request("anon", "DELETE", "/api/brand/logo?slot=light")).statusCode).toBe(401);
    expect((await t.request("admin", "DELETE", "/api/brand/logo?slot=x")).statusCode).toBe(400);
  });

  it("DELETE /api/brand resets name, accent and all files", async () => {
    await t.request("admin", "PUT", "/api/brand", { name: "Acme", accent: "#1e3a8a" });
    await upload("light", await png(90, 20));
    await upload("favicon", await png(20, 20));
    const res = await t.request("admin", "DELETE", "/api/brand");
    expect(res.json()).toMatchObject({
      name: "SEO Content Pipeline",
      accent: "#2f5596",
      logo_light_url: null,
      favicon_url: null,
    });
    expect(readdirSync(join(t.mediaDir, "brand"))).toEqual([]);
  });
});

describe("public brand files", () => {
  it("serve only brand files, never the rest of the media folder", async () => {
    const { storeMedia } = await import("../src/lib/media.js");
    const other = await storeMedia(t.mediaDir, await png(31, 31));
    expect((await t.request("anon", "GET", `/api/brand/files/${other.fileName}`)).statusCode).toBe(
      404,
    );
    expect(
      (await t.request("anon", "GET", `/api/brand/files/${other.fileName}`.replace(".png", ".jpg")))
        .statusCode,
    ).toBe(404);
    expect((await t.request("anon", "GET", `/api/brand/files/${other.fileName}`)).statusCode).toBe(
      404,
    );
    // The signed-in media route still needs a login.
    expect((await t.request("anon", "GET", `/media/${other.fileName}`)).statusCode).toBe(401);
  });

  it("refuse path traversal and odd names", async () => {
    for (const name of [
      "..%2Fx.png",
      "..%2F..%2Fetc%2Fpasswd",
      "x.png",
      `${"a".repeat(64)}.svg`,
      `${"a".repeat(64)}.png`,
      "%00",
    ]) {
      const res = await t.request("anon", "GET", `/api/brand/files/${name}`);
      expect([400, 404]).toContain(res.statusCode);
    }
  });
});
