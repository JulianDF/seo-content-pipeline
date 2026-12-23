import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { images } from "../src/db/schema.js";
import { ImageError, imageUrl, ingestImage } from "../src/modules/images/service.js";
import { createTestApp, type TestApp } from "./app.js";
import { jobCount, jpeg, png, uniquePng } from "./images-helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ providerKeys: false });
});
afterAll(async () => {
  await t.cleanup();
});

const ingest = (bytes: Buffer, extra: object = {}) =>
  ingestImage(t.ctx, t.siteId, { bytes, origin: "upload", ...extra });

async function expectCode(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ImageError);
  expect((err as ImageError).code).toBe(code);
}

describe("ingestImage", () => {
  it("detects the real type from the bytes, not the file name", async () => {
    const row = await ingest(await png([10, 20, 30]), { filename: "photo.jpg" });
    expect(row.mediaType).toBe("image/png");
    expect(row.storagePath).toMatch(/^[a-f0-9]{64}\.png$/);
    expect(row.status).toBe("pending");
    expect(row.width).toBe(64);
    expect(imageUrl(row)).toBe(`/media/${row.storagePath}`);
    // The file name given by the client never reaches the file system.
    const files = await readdir(t.mediaDir);
    expect(files.some((f) => f.includes("photo"))).toBe(false);
  });

  it("rejects SVG, text and truncated files with typed errors", async () => {
    await expectCode(
      ingest(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')),
      "unsupported_type",
    );
    await expectCode(ingest(Buffer.from("hello world, not an image")), "unsupported_type");
    await expectCode(ingest(Buffer.alloc(0)), "empty");
    const full = await jpeg([1, 2, 3], 256);
    await expectCode(ingest(full.subarray(0, Math.floor(full.length / 2))), "corrupt");
    await expectCode(ingest(full.subarray(0, 12)), "unsupported_type");
  });

  it("rejects files over 15 MB and over 40 megapixels", async () => {
    await expectCode(ingest(Buffer.alloc(15 * 1024 * 1024 + 1, 1)), "too_large");
    const huge = await sharp({
      create: { width: 8000, height: 5200, channels: 3, background: "#fff" },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(huge.length).toBeLessThan(15 * 1024 * 1024);
    await expectCode(ingest(huge), "too_many_pixels");
  });

  it("strips EXIF and GPS metadata and applies the orientation", async () => {
    const withExif = await sharp({
      create: { width: 40, height: 20, channels: 3, background: "#336699" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExif({ IFD0: { Copyright: "Secret Photographer" } })
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const row = await ingest(withExif);
    const stored = await readFile(join(t.mediaDir, row.storagePath));
    const meta = await sharp(stored).metadata();
    expect(meta.exif).toBeUndefined();
    expect(stored.includes(Buffer.from("Secret Photographer"))).toBe(false);
    // Orientation 6 turns the 40x20 picture into 20x40.
    expect([meta.width, meta.height]).toEqual([20, 40]);
    expect([row.width, row.height]).toEqual([20, 40]);
  });

  it("returns the existing row for an identical image and enqueues one catalogue job", async () => {
    const bytes = await uniquePng();
    const a = await ingest(bytes);
    const b = await ingest(Buffer.from(bytes));
    expect(b.id).toBe(a.id);
    const rows = await t.db.select().from(images);
    expect(rows.filter((r) => r.sha256 === a.sha256)).toHaveLength(1);
    expect(await jobCount(t, a.id)).toBe(1);
  });

  it("does not enqueue cataloguing for a proposal", async () => {
    const row = await ingest(await uniquePng(), { status: "proposal", origin: "generated" });
    expect(row.status).toBe("proposal");
    expect(await jobCount(t, row.id)).toBe(0);
  });
});
