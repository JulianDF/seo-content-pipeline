import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  checkZipSize,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  ZipLimitError,
} from "../src/lib/zip.js";
import { FileParseError, parseReport } from "../src/modules/signals/parse.js";

async function zipOf(files: Record<string, string | Buffer>, compression = false): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(files)) zip.file(name, data);
  return zip.generateAsync({
    type: "nodebuffer",
    ...(compression ? { compression: "DEFLATE" as const } : {}),
  });
}

/** Rewrites the declared uncompressed size of every central directory entry. */
function declareSize(zip: Buffer, size: number): Buffer {
  const out = Buffer.from(zip);
  for (let i = 0; i + 4 <= out.length; i++) {
    if (out.readUInt32LE(i) === 0x02014b50) out.writeUInt32LE(size, i + 24);
  }
  return out;
}

describe("checkZipSize", () => {
  it("accepts a normal archive and reports its size", async () => {
    const buf = await zipOf({ "a.txt": "hello", "b.txt": "world!" });
    expect(checkZipSize(buf)).toEqual({ entries: 2, totalUncompressed: 11, largestEntry: 6 });
  });

  it("accepts a real xlsx", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("s").addRow(["a", "b"]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    expect(checkZipSize(buf).entries).toBeGreaterThan(1);
  });

  it("refuses an entry that declares a huge size", async () => {
    const buf = declareSize(await zipOf({ "a.txt": "x" }), MAX_ZIP_ENTRY_BYTES + 1);
    expect(() => checkZipSize(buf)).toThrow(ZipLimitError);
  });

  it("refuses when the total is too large although every entry is allowed", async () => {
    const buf = declareSize(
      await zipOf({ "a.txt": "x", "b.txt": "y", "c.txt": "z" }),
      MAX_ZIP_ENTRY_BYTES - 1,
    );
    expect(MAX_ZIP_ENTRY_BYTES * 2).toBeGreaterThan(MAX_ZIP_TOTAL_BYTES);
    expect(() => checkZipSize(buf)).toThrow(/more than 50 MB/);
  });

  it("refuses a real highly compressible archive of 40 MB", async () => {
    const buf = await zipOf({ "big.txt": Buffer.alloc(40 * 1024 * 1024, 97) }, true);
    expect(buf.length).toBeLessThan(200_000);
    expect(() => checkZipSize(buf)).toThrow(/more than 30 MB/);
  });

  it("refuses too many entries", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) files[`f${i}.txt`] = "";
    const buf = await zipOf(files);
    expect(() => checkZipSize(buf)).toThrow(/more than 2000 entries/);
  });

  it("refuses ZIP64 markers", async () => {
    const buf = declareSize(await zipOf({ "a.txt": "x" }), 0xffffffff);
    expect(() => checkZipSize(buf)).toThrow(/ZIP64/);
  });

  it("refuses truncated, empty and non-zip buffers", async () => {
    const buf = await zipOf({ "a.txt": "hello" });
    expect(() => checkZipSize(buf.subarray(0, buf.length - 10))).toThrow(ZipLimitError);
    expect(() => checkZipSize(buf.subarray(0, 30))).toThrow(ZipLimitError);
    expect(() => checkZipSize(Buffer.alloc(0))).toThrow(ZipLimitError);
    expect(() => checkZipSize(Buffer.from("not a zip at all, just text"))).toThrow(ZipLimitError);
  });
});

describe("xlsx reader limits", () => {
  it("refuses a crafted archive with a huge declared size before parsing", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("s").addRow(["a", "b"]);
    const buf = declareSize(Buffer.from(await wb.xlsx.writeBuffer()), 40 * 1024 * 1024);
    await expect(parseReport("a.xlsx", buf)).rejects.toBeInstanceOf(FileParseError);
  });

  it("refuses a sheet with too many columns", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("s").addRow(Array.from({ length: 201 }, (_, i) => `c${i}`));
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    await expect(parseReport("a.xlsx", buf)).rejects.toThrow(/too large/);
  });
});
