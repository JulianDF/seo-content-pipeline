import mammoth from "mammoth";
import { IsolatedLimitError, runIsolated } from "../../lib/isolated.js";
import { checkZipSize, ZipLimitError } from "../../lib/zip.js";

export const MAX_TEXT_BYTES = 500 * 1024;

export class DocumentTextError extends Error {
  constructor(
    readonly statusCode: 400 | 413,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(code);
  }
}

type DocxResult = { text: string } | { failure: "unreadable" | "too_large"; detail?: string };

/** Returns the text, or throws DocumentTextError when it is over the limit. */
export function checkSize(text: string): string {
  if (tooLarge(text)) throw new DocumentTextError(413, "document_too_large");
  return text;
}

const tooLarge = (text: string) => Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES;

/** What `fileToText` runs in its own process for a .docx file. */
export async function readDocx(buffer: Buffer): Promise<DocxResult> {
  try {
    checkZipSize(buffer);
  } catch (err) {
    if (err instanceof ZipLimitError) return { failure: "unreadable", detail: err.message };
    throw err;
  }
  let text: string;
  try {
    text = (await mammoth.extractRawText({ buffer })).value;
  } catch {
    return { failure: "unreadable" };
  }
  return tooLarge(text) ? { failure: "too_large" } : { text };
}

/** The text of an uploaded .txt, .md or .docx file. Throws DocumentTextError. */
export async function fileToText(filename: string, buffer: Buffer): Promise<string> {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "txt" || ext === "md") {
    return checkSize(buffer.toString("utf8").replace(/^\uFEFF/, ""));
  }
  if (ext !== "docx") throw new DocumentTextError(400, "unsupported_file_type");
  let result: DocxResult;
  try {
    result = await runIsolated<DocxResult>(import.meta.url, "readDocx", [buffer]);
  } catch (err) {
    if (err instanceof IsolatedLimitError) {
      throw new DocumentTextError(
        400,
        "unreadable_document",
        "The file takes too much time or memory to read.",
      );
    }
    throw err;
  }
  if ("text" in result) return result.text;
  if (result.failure === "too_large") throw new DocumentTextError(413, "document_too_large");
  throw new DocumentTextError(400, "unreadable_document", result.detail);
}
