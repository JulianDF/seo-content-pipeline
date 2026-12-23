import fastifyMultipart from "@fastify/multipart";
import type { FastifyInstance, FastifyRequest } from "fastify";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 20;

/** Registers @fastify/multipart once. Called by buildApp. */
export async function registerUpload(app: FastifyInstance): Promise<void> {
  await app.register(fastifyMultipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_UPLOAD_FILES, fields: 20, parts: 60 },
  });
}

/** Thrown with a status code the global error handler turns into a short error body. */
export class UploadError extends Error {
  constructor(
    readonly statusCode: 400 | 413,
    message: string,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

export type UploadedFile = {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  /** Text fields that came before the file part in the form. */
  fields: Record<string, string>;
};

/**
 * Reads the first file of a multipart request into a Buffer. Throws UploadError (400 when
 * there is no file, 413 when it is over `maxBytes`, default 10 MB).
 */
export async function readUpload(
  req: FastifyRequest,
  opts: { maxBytes?: number } = {},
): Promise<UploadedFile> {
  const maxBytes = Math.min(opts.maxBytes ?? MAX_UPLOAD_BYTES, MAX_UPLOAD_BYTES);
  if (!req.isMultipart()) throw new UploadError(400, "Expected a multipart upload.");
  const part = await req.file({ limits: { fileSize: maxBytes } });
  if (!part) throw new UploadError(400, "No file was uploaded.");
  const buffer = await part.toBuffer().catch((err: unknown) => {
    if ((err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") {
      throw new UploadError(413, "File is too large.");
    }
    throw err;
  });
  if (part.file.truncated || buffer.length > maxBytes)
    throw new UploadError(413, "File is too large.");
  const fields: Record<string, string> = {};
  for (const [name, f] of Object.entries(part.fields)) {
    const single = Array.isArray(f) ? f[0] : f;
    if (single && single.type === "field" && typeof single.value === "string") {
      fields[name] = single.value;
    }
  }
  return { filename: part.filename, mimeType: part.mimetype, buffer, fields };
}
