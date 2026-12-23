import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { articles, jobs } from "../src/db/schema.js";
import type { TestApp } from "./app.js";

export type Rgb = [number, number, number];

export async function png(color: Rgb, size = 64): Promise<Buffer> {
  return sharp({
    create: {
      width: size,
      height: size,
      channels: 3,
      background: { r: color[0], g: color[1], b: color[2] },
    },
  })
    .png()
    .toBuffer();
}

export async function jpeg(color: Rgb, size = 64, exif = false): Promise<Buffer> {
  const img = sharp({
    create: {
      width: size,
      height: size,
      channels: 3,
      background: { r: color[0], g: color[1], b: color[2] },
    },
  }).jpeg();
  return (
    exif ? img.withExif({ IFD0: { Copyright: "Secret Photographer", Make: "SecretCam" } }) : img
  ).toBuffer();
}

let counter = 1;
/** A distinct small PNG on every call. */
export async function uniquePng(): Promise<Buffer> {
  counter += 1;
  return png([counter % 256, (counter * 7) % 256, (counter * 13) % 256], 32 + (counter % 5));
}

export function multipartFiles(
  files: { filename: string; data: Buffer | string; contentType?: string }[],
): { payload: Buffer; headers: { "content-type": string } } {
  const boundary = `----scpimg${randomUUID().replaceAll("-", "")}`;
  const parts: Buffer[] = [];
  for (const f of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f.filename}"\r\nContent-Type: ${f.contentType ?? "application/octet-stream"}\r\n\r\n`,
      ),
      Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data),
      Buffer.from("\r\n"),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

export async function insertArticle(t: TestApp, title: string, createdAt?: Date) {
  const [row] = await t.db
    .insert(articles)
    .values({ siteId: t.siteId, title, ...(createdAt ? { createdAt } : {}) })
    .returning();
  if (!row) throw new Error("article insert failed");
  return row;
}

export function describeReply(
  over: Partial<{ description: string; alt_text: string; tags: string[] }> = {},
) {
  return {
    text: JSON.stringify({
      description: "A quiet beach at sunrise with soft waves.",
      alt_text: "Waves rolling onto an empty beach at sunrise",
      tags: ["beach", "sunrise", "waves", "sea", "calm"],
      ...over,
    }),
  };
}

export async function jobCount(
  t: TestApp,
  imageId: string,
  type = "images.catalogue",
): Promise<number> {
  const rows = await t.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.subjectId, imageId), eq(jobs.type, type)));
  return rows.length;
}
