/**
 * Reads the central directory of a zip archive from a Buffer, without unpacking anything, and
 * refuses archives that would expand to an unreasonable size (zip bombs). Used before handing
 * .docx and .xlsx uploads to a parser that would unpack them in the web process.
 */

export const MAX_ZIP_ENTRIES = 2000;
export const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRY_BYTES = 30 * 1024 * 1024;

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipLimitError";
  }
}

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_MIN = 22;
const CENTRAL_MIN = 46;
const MAX_COMMENT = 0xffff;

export type ZipSummary = { entries: number; totalUncompressed: number; largestEntry: number };

function notZip(): ZipLimitError {
  return new ZipLimitError(
    "The file is not a readable zip archive (it may be damaged or truncated).",
  );
}

/** Throws ZipLimitError when the archive is malformed, uses ZIP64, has too many entries or would expand too far. */
export function checkZipSize(buf: Buffer): ZipSummary {
  if (buf.length < EOCD_MIN) throw notZip();
  let eocd = -1;
  const lowest = Math.max(0, buf.length - EOCD_MIN - MAX_COMMENT);
  for (let i = buf.length - EOCD_MIN; i >= lowest; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw notZip();

  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === ZIP64_LOCATOR_SIG) {
    throw new ZipLimitError("ZIP64 archives are not supported.");
  }
  const entries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipLimitError("ZIP64 archives are not supported.");
  }
  if (entries > MAX_ZIP_ENTRIES) {
    throw new ZipLimitError(`The archive has more than ${MAX_ZIP_ENTRIES} entries.`);
  }
  if (entries === 0 || cdOffset + cdSize > eocd) throw notZip();

  let pos = cdOffset;
  let total = 0;
  let largest = 0;
  for (let n = 0; n < entries; n++) {
    if (pos + CENTRAL_MIN > buf.length || buf.readUInt32LE(pos) !== CENTRAL_SIG) throw notZip();
    const compressed = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    if (compressed === 0xffffffff || size === 0xffffffff) {
      throw new ZipLimitError("ZIP64 archives are not supported.");
    }
    const next =
      pos +
      CENTRAL_MIN +
      buf.readUInt16LE(pos + 28) +
      buf.readUInt16LE(pos + 30) +
      buf.readUInt16LE(pos + 32);
    if (next > eocd) throw notZip();
    if (size > MAX_ZIP_ENTRY_BYTES) {
      throw new ZipLimitError(
        `An entry in the archive expands to more than ${MAX_ZIP_ENTRY_BYTES / 1024 / 1024} MB.`,
      );
    }
    total += size;
    largest = Math.max(largest, size);
    if (total > MAX_ZIP_TOTAL_BYTES) {
      throw new ZipLimitError(
        `The archive expands to more than ${MAX_ZIP_TOTAL_BYTES / 1024 / 1024} MB.`,
      );
    }
    pos = next;
  }
  return { entries, totalUncompressed: total, largestEntry: largest };
}
