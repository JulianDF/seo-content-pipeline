import type { SignalFileFormat } from "@scp/shared/signals";
import { parse as parseCsv } from "csv-parse/sync";
import ExcelJS from "exceljs";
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

/**
 * Finds the header row among the first rows: the first row with at least two filled cells
 * that is not made only of numbers. Title lines above it are dropped. A file whose rows are
 * all one column is a keyword list, with or without a header.
 */
export function tableFromRows(format: SignalFileFormat, input: string[][]): ParsedTable {
  const rows = cleanCells(input);
  if (rows.length === 0) throw new FileParseError("empty_file", "The file has no rows.");
  const width = modalWidth(rows);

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

export const MAX_XLSX_ROWS = 60_000;
export const MAX_XLSX_COLUMNS = 200;

async function xlsxRows(buffer: Buffer): Promise<string[][]> {
  try {
    checkZipSize(buffer);
  } catch (err) {
    if (err instanceof ZipLimitError) throw new FileParseError("unreadable_file", err.message);
    throw err;
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new FileParseError("unreadable_file", "The spreadsheet could not be read.");
  }
  for (const sheet of wb.worksheets) {
    const out: string[][] = [];
    if (sheet.rowCount > MAX_XLSX_ROWS || sheet.columnCount > MAX_XLSX_COLUMNS) {
      throw new FileParseError(
        "unreadable_file",
        `The spreadsheet is too large: at most ${MAX_XLSX_ROWS} rows and ${MAX_XLSX_COLUMNS} columns are read.`,
      );
    }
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

/** Parses an uploaded report. Throws FileParseError. */
export async function parseReport(filename: string, buffer: Buffer): Promise<ParsedTable> {
  const format = fileFormat(filename);
  if (format === "xlsx") {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new FileParseError("unreadable_file", "The file is not a valid .xlsx workbook.");
    }
    return tableFromRows(format, await xlsxRows(buffer));
  }
  const text = decodeText(buffer);
  if (text.trim() === "") throw new FileParseError("empty_file", "The file has no rows.");
  const delimiter = sniffDelimiter(text, format === "tsv" ? "\t" : undefined);
  const rows = tryParse(text, delimiter);
  if (!rows)
    throw new FileParseError("unreadable_file", "The file could not be parsed as a table.");
  return tableFromRows(format, rows);
}
