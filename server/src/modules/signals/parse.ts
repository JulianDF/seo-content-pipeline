import type { SignalFileFormat } from "@scp/shared/signals";
import { parse as parseCsv } from "csv-parse/sync";
import ExcelJS from "exceljs";
import { IsolatedLimitError, runIsolated } from "../../lib/isolated.js";
import { checkZipSize, ZipLimitError } from "../../lib/zip.js";

/** A report read into a header row and data rows of equal width. All cells are trimmed text. */
export type ParsedTable = {
  format: SignalFileFormat;
  columns: string[];
  rows: string[][];
  /** False for a headerless single-column list: `columns` is then a placeholder. */
  hasHeader: boolean;
};

export class FileParseError extends Error {
  constructor(
    readonly code: "unsupported_file_type" | "unreadable_file" | "empty_file",
    message: string,
  ) {
    super(message);
    this.name = "FileParseError";
  }
}

export const MAX_ROWS = 60_000;
export const MAX_COLUMNS = 200;
export const MAX_CELLS = 3_000_000;

const DELIMITERS = [",", ";", "\t", "|"] as const;
const HEADER_SCAN_ROWS = 10;
const SNIFF_BYTES = 64 * 1024;

export function fileFormat(filename: string): SignalFileFormat {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "csv" || ext === "tsv" || ext === "txt" || ext === "xlsx") return ext;
  throw new FileParseError("unsupported_file_type", "Upload a .csv, .tsv, .txt or .xlsx file.");
}

/** Decodes bytes as text, handling a UTF-8 or UTF-16 byte order mark. */
export function decodeText(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le");
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return buffer.toString("utf8").replace(/^\uFEFF/, "");
}

function tryParse(text: string, delimiter: string): string[][] | null {
  try {
    return parseCsv(text, {
      delimiter,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      bom: true,
      // One more than is allowed, so a file that is too long is refused and not cut.
      to: MAX_ROWS + 1,
    }) as string[][];
  } catch {
    return null;
  }
}

/** Picks the delimiter whose parse gives the most rows with the same, multi-column width. */
export function sniffDelimiter(text: string, preferred?: string): string {
  const sample = text.slice(0, SNIFF_BYTES);
  let best = ",";
  let bestScore = 0;
  const order = preferred ? [preferred, ...DELIMITERS.filter((d) => d !== preferred)] : DELIMITERS;
  for (const d of order) {
    const rows = tryParse(sample, d);
    if (!rows || rows.length === 0) continue;
    const widths = new Map<number, number>();
    for (const r of rows) widths.set(r.length, (widths.get(r.length) ?? 0) + 1);
    let modal = 0;
    let modalCount = 0;
    for (const [w, n] of widths) {
      if (n > modalCount || (n === modalCount && w > modal)) {
        modal = w;
        modalCount = n;
      }
    }
    if (modal < 2) continue;
    const score = modalCount * (modal > 1 ? 1 : 0) + (d === preferred ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

/** Header texts that mark the first line of a one-column file as a header, not a term. */
export const SINGLE_COLUMN_HEADERS: ReadonlySet<string> = new Set([
  "keyword",
  "keywords",
  "query",
  "queries",
  "term",
  "terms",
  "search term",
  "search terms",
  "top queries",
  "phrase",
  "phrases",
  "topic",
  "topics",
  "question",
  "questions",
  "item",
  "items",
]);

const NUMERIC = /^[\s\d.,%+\-kKmM]+$/;

function isBlankRow(r: readonly string[]): boolean {
  return r.every((c) => c === "");
}

function cleanCells(rows: string[][]): string[][] {
  return rows
    .map((r) => r.map((c) => c.replaceAll("\u00a0", " ").trim()))
    .filter((r) => !isBlankRow(r));
}

function uniqueHeaders(raw: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    const base = h === "" ? `Column ${i + 1}` : h;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

function modalWidth(rows: readonly string[][]): number {
  const widths = new Map<number, number>();
  for (const r of rows) {
    const w = r.filter((c) => c !== "").length;
    widths.set(r.length, (widths.get(r.length) ?? 0) + (w > 0 ? 1 : 0));
  }
  let modal = 1;
  let n = 0;
  for (const [w, c] of widths) {
    if (c > n || (c === n && w > modal)) {
      modal = w;
      n = c;
    }
  }
  return modal;
}

/** The spreadsheet reader makes a cell object for each cell of a merged range. */
const MAX_MERGED_CELLS = 200_000;

/** Call it before filling rows up to the full width. */
function checkTableSize(rows: number, columns: number): void {
  if (rows > MAX_ROWS || columns > MAX_COLUMNS) {
    throw new FileParseError(
      "unreadable_file",
      `The file is too large: at most ${MAX_ROWS} rows and ${MAX_COLUMNS} columns are read.`,
    );
  }
  if (rows * columns > MAX_CELLS) {
    throw new FileParseError(
      "unreadable_file",
      `The file is too large: at most ${MAX_CELLS} cells are read. Remove columns or split the file.`,
    );
  }
}

/**
 * Finds the header row among the first rows: the first row with at least two filled cells
 * that is not made only of numbers. Title lines above it are dropped. A file whose rows are
 * all one column is a keyword list, with or without a header.
 */
export function tableFromRows(format: SignalFileFormat, input: string[][]): ParsedTable {
  const rows = cleanCells(input);
  if (rows.length === 0) throw new FileParseError("empty_file", "The file has no rows.");
  const width = modalWidth(rows);
  checkTableSize(rows.length, width);

  if (width < 2) {
    const flat = rows.map((r) => r.find((c) => c !== "") ?? "");
    const first = (flat[0] ?? "").toLowerCase();
    if (SINGLE_COLUMN_HEADERS.has(first)) {
      return {
        format,
        columns: [flat[0] as string],
        rows: flat.slice(1).map((c) => [c]),
        hasHeader: true,
      };
    }
    return { format, columns: ["Term"], rows: flat.map((c) => [c]), hasHeader: false };
  }

  let headerIndex = 0;
  for (let i = 0; i < Math.min(rows.length, HEADER_SCAN_ROWS); i += 1) {
    const row = rows[i] as string[];
    const filled = row.filter((c) => c !== "");
    if (filled.length >= 2 && !filled.every((c) => NUMERIC.test(c))) {
      headerIndex = i;
      break;
    }
  }
  const header = rows[headerIndex] as string[];
  const cols = Math.max(header.length, width);
  checkTableSize(rows.length, cols);
  const columns = uniqueHeaders(Array.from({ length: cols }, (_, i) => header[i] ?? ""));
  const data = rows
    .slice(headerIndex + 1)
    .map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? ""));
  return { format, columns, rows: data, hasHeader: true };
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map((t) => t.text).join("");
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("text" in value) return cellText(value.text as ExcelJS.CellValue);
    if ("error" in value) return "";
  }
  return "";
}

function columnNumber(letters: string): number {
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n;
}

/** The number of cells in the merged ranges of a worksheet. */
function mergedCells(xml: string): number {
  let total = 0;
  for (const m of xml.matchAll(/<mergeCell\s+ref="([A-Z]{1,3})(\d{1,7}):([A-Z]{1,3})(\d{1,7})"/g)) {
    const [, c1 = "", r1, c2 = "", r2] = m;
    total +=
      (Math.abs(columnNumber(c2) - columnNumber(c1)) + 1) * (Math.abs(Number(r2) - Number(r1)) + 1);
  }
  return total;
}

/** Input rules of a sheet. The reader expands their ranges cell by cell, and nothing uses them. */
const UNUSED_SHEET_PARTS = ["dataValidations"];

async function xlsxRows(buffer: Buffer): Promise<string[][]> {
  let merged = 0;
  try {
    checkZipSize(buffer, (name, data) => {
      if (name.startsWith("xl/worksheets/")) merged += mergedCells(data.toString("latin1"));
    });
  } catch (err) {
    if (err instanceof ZipLimitError) throw new FileParseError("unreadable_file", err.message);
    throw err;
  }
  if (merged > MAX_MERGED_CELLS) {
    throw new FileParseError(
      "unreadable_file",
      `The spreadsheet is too large: its merged ranges cover more than ${MAX_MERGED_CELLS} cells.`,
    );
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer, {
      ignoreNodes: UNUSED_SHEET_PARTS,
    });
  } catch {
    throw new FileParseError("unreadable_file", "The spreadsheet could not be read.");
  }
  for (const sheet of wb.worksheets) {
    const out: string[][] = [];
    checkTableSize(sheet.rowCount, sheet.columnCount);
    for (let r = 1; r <= sheet.rowCount; r += 1) {
      const row = sheet.getRow(r);
      if (!row.hasValues) continue;
      const cells: string[] = [];
      for (let c = 1; c <= row.cellCount; c += 1) cells.push(cellText(row.getCell(c).value));
      out.push(cells);
    }
    if (out.some((r) => r.some((c) => c.trim() !== ""))) return out;
  }
  throw new FileParseError("empty_file", "The spreadsheet has no data.");
}

async function readTable(format: SignalFileFormat, buffer: Buffer): Promise<ParsedTable> {
  if (format === "xlsx") return tableFromRows(format, await xlsxRows(buffer));
  const text = decodeText(buffer);
  if (text.trim() === "") throw new FileParseError("empty_file", "The file has no rows.");
  const delimiter = sniffDelimiter(text, format === "tsv" ? "\t" : undefined);
  const rows = tryParse(text, delimiter);
  if (!rows)
    throw new FileParseError("unreadable_file", "The file could not be parsed as a table.");
  checkTableSize(rows.length, 1);
  return tableFromRows(format, rows);
}

type ReadResult =
  { table: ParsedTable } | { failure: { code: FileParseError["code"]; message: string } };

/** What `parseReport` runs in its own process. */
export async function readTableResult(
  format: SignalFileFormat,
  buffer: Buffer,
): Promise<ReadResult> {
  try {
    return { table: await readTable(format, buffer) };
  } catch (err) {
    if (err instanceof FileParseError) return { failure: { code: err.code, message: err.message } };
    throw err;
  }
}

/** Parses an uploaded report in its own process. Throws FileParseError. */
export async function parseReport(filename: string, buffer: Buffer): Promise<ParsedTable> {
  const format = fileFormat(filename);
  if (format === "xlsx" && (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b)) {
    throw new FileParseError("unreadable_file", "The file is not a valid .xlsx workbook.");
  }
  let result: ReadResult;
  try {
    result = await runIsolated<ReadResult>(import.meta.url, "readTableResult", [format, buffer]);
  } catch (err) {
    if (err instanceof IsolatedLimitError) {
      throw new FileParseError(
        "unreadable_file",
        "The file takes too much time or memory to read. Remove what is not needed or split it.",
      );
    }
    throw err;
  }
  if ("failure" in result) throw new FileParseError(result.failure.code, result.failure.message);
  return result.table;
}
