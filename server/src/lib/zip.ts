import { inflateRawSync } from "node:zlib";

/**
 * Refuses zip archives that would expand to an unreasonable size (zip bombs). The declared sizes
 * are checked first, then every entry is unpacked once, stopping at its declared size, because an
 * archive can declare anything. Used before handing .docx and .xlsx uploads to a parser. Run it in
 * the isolated process (`lib/isolated.ts`), as the unpacking is synchronous.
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

const LOCAL_SIG = 0x04034b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_MIN = 22;
const CENTRAL_MIN = 46;
const LOCAL_MIN = 30;
const DEFLATE = 8;
const MAX_COMMENT = 0xffff;

export type ZipSummary = { entries: number; totalUncompressed: number; largestEntry: number };

function notZip(): ZipLimitError {
  return new ZipLimitError(
    "The file is not a readable zip archive (it may be damaged or truncated).",
  );
}

type Entry = { name: string; method: number; compressed: number; size: number; offset: number };

/** Unpacks one entry, never past its declared size. */
function unpack(buf: Buffer, e: Entry): Buffer {
  if (e.offset + LOCAL_MIN > buf.length || buf.readUInt32LE(e.offset) !== LOCAL_SIG) throw notZip();
  const start =
    e.offset + LOCAL_MIN + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  if (start + e.compressed > buf.length) throw notZip();
  const data = buf.subarray(start, start + e.compressed);
  let out = data;
  if (e.method === DEFLATE) {
    try {
      out = inflateRawSync(data, { maxOutputLength: Math.max(1, e.size) });
    } catch {
      throw notZip();
    }
  }
  if (out.length !== e.size) throw notZip();
  return out;
}

/**
 * Throws ZipLimitError when the archive is malformed, uses ZIP64, has too many entries, would
 * expand too far or declares wrong sizes. `onEntry` sees the content of each entry.
 */
export function checkZipSize(
  buf: Buffer,
  onEntry?: (name: string, data: Buffer) => void,
): ZipSummary {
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

  const list: Entry[] = [];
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
    list.push({
      name: buf.toString("utf8", pos + CENTRAL_MIN, pos + CENTRAL_MIN + buf.readUInt16LE(pos + 28)),
      method: buf.readUInt16LE(pos + 10),
      compressed,
      size,
      offset: buf.readUInt32LE(pos + 42),
    });
    pos = next;
  }
  // Readers go on until the last entry, whatever the count says.
  if (buf.readUInt32LE(pos) === CENTRAL_SIG) throw notZip();
  for (const e of list) {
    const data = unpack(buf, e);
    onEntry?.(e.name, data);
  }
  return { entries, totalUncompressed: total, largestEntry: largest };
}
