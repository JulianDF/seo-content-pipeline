import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import type { Guards } from "../auth/guards.js";
import type { Config } from "../config.js";

export const MEDIA_URL_PREFIX = "/media/";

const TYPES: Record<string, { ext: string; mime: string }> = {
  jpeg: { ext: "jpg", mime: "image/jpeg" },
  png: { ext: "png", mime: "image/png" },
  gif: { ext: "gif", mime: "image/gif" },
  webp: { ext: "webp", mime: "image/webp" },
  avif: { ext: "avif", mime: "image/avif" },
  svg: { ext: "svg", mime: "image/svg+xml" },
};
const MIME_BY_EXT = new Map(Object.values(TYPES).map((t) => [t.ext, t.mime]));
const FILE_NAME = /^[a-f0-9]{64}\.(jpg|png|gif|webp|avif|svg)$/;

export type DetectedMedia = { kind: keyof typeof TYPES; ext: string; mime: string };

/** Detects the media type from the bytes (never from a filename). Returns null if unknown. */
export function detectMediaType(buf: Uint8Array): DetectedMedia | null {
  const b = Buffer.from(buf.subarray(0, 512));
  const pick = (kind: keyof typeof TYPES): DetectedMedia => {
    const t = TYPES[kind] as { ext: string; mime: string };
    return { kind, ...t };
  };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return pick("jpeg");
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return pick("png");
  }
  if (b.length >= 6 && ["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString("latin1"))) {
    return pick("gif");
  }
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString("latin1") === "RIFF" &&
    b.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return pick("webp");
  }
  if (b.length >= 12 && b.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = b.subarray(8, 12).toString("latin1");
    if (brand === "avif" || brand === "avis") return pick("avif");
  }
  const head = b.toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
    return pick("svg");
  }
  return null;
}

export class MediaPathError extends Error {
  constructor() {
    super("Path is outside the media folder.");
    this.name = "MediaPathError";
  }
}

/** Resolves a file name inside the media folder. Throws MediaPathError if it would escape. */
export function resolveMediaPath(mediaDir: string, name: string): string {
  const root = resolve(mediaDir);
  const full = resolve(root, name);
  if (name.includes("\0") || basename(name) !== name || !full.startsWith(root + sep)) {
    throw new MediaPathError();
  }
  return full;
}

/** The content-addressed file name for these bytes: `<sha256>.<ext>`. */
export function mediaFileName(bytes: Uint8Array, media: DetectedMedia): string {
  return `${sha256Hex(bytes)}.${media.ext}`;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export type StoredMedia = {
  fileName: string;
  path: string;
  sha256: string;
  media: DetectedMedia;
  bytes: number;
};

/**
 * Writes the bytes into the media folder under their content-addressed name. Writing the same
 * bytes twice is harmless. Throws if the type is not a supported image type.
 */
export async function storeMedia(mediaDir: string, bytes: Uint8Array): Promise<StoredMedia> {
  const media = detectMediaType(bytes);
  if (!media) throw new Error("Unsupported or unrecognised image type.");
  const fileName = mediaFileName(bytes, media);
  const path = resolveMediaPath(mediaDir, fileName);
  await mkdir(resolve(mediaDir), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, bytes);
  await rename(tmp, path);
  return { fileName, path, sha256: sha256Hex(bytes), media, bytes: bytes.byteLength };
}

/** Reads a stored file by its name. */
export async function readMedia(mediaDir: string, fileName: string): Promise<Buffer> {
  return readFile(resolveMediaPath(mediaDir, fileName));
}

export function mediaUrl(fileName: string): string {
  return `${MEDIA_URL_PREFIX}${fileName}`;
}

/** GET /media/:file for signed-in users. Only content-addressed names are served. */
export function registerMediaRoute(
  app: FastifyInstance,
  deps: { config: Pick<Config, "mediaDir">; guards: Pick<Guards, "requireUser"> },
): void {
  app.get("/media/:file", { preHandler: deps.guards.requireUser }, async (req, reply) => {
    const file = (req.params as { file?: unknown }).file;
    if (typeof file !== "string" || !FILE_NAME.test(file)) {
      return reply.code(404).send({ error: "not_found" });
    }
    let data: Buffer;
    try {
      data = await readMedia(deps.config.mediaDir, file);
    } catch {
      return reply.code(404).send({ error: "not_found" });
    }
    const mime = MIME_BY_EXT.get(file.split(".")[1] ?? "") ?? "application/octet-stream";
    return reply
      .header("Content-Type", mime)
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'")
      .header("Cache-Control", "private, max-age=31536000, immutable")
      .send(data);
  });
}
