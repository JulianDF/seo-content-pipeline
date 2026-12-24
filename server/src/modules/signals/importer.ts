import { MAX_SOURCE_ROWS, type SignalKind, type SignalMapping } from "@scp/shared/signals";
import { normValue } from "./mapping.js";
import type { ParsedTable } from "./parse.js";
import { looksLikeQuestion, termKey } from "./text.js";

export class ImportError extends Error {
  constructor(
    readonly statusCode: 400 | 413,
    readonly code: "invalid_mapping" | "too_many_rows" | "no_rows",
    message: string,
  ) {
    super(message);
    this.name = "ImportError";
  }
}

export type ImportedRow = {
  term: string;
  kind: SignalKind;
  weight: number;
  volume: number | null;
  url: string | null;
  extra: Record<string, unknown>;
};

export type ImportResult = {
  rows: ImportedRow[];
  skipped: { empty: number; duplicates: number; weight_missing: number };
};

const MAX_EXTRA_COLUMNS = 30;
const MAX_EXTRA_CHARS = 500;
const MAX_VOLUME = 2_000_000_000;

type DecimalMark = "," | ".";

/** A cell without spaces, percent sign and K or M. Null when it is not a number. */
function numberParts(raw: string): { digits: string; mult: number } | null {
  let s = raw.replaceAll("\u00a0", " ").trim().replace(/%$/, "").trim();
  if (s === "") return null;
  let mult = 1;
  const suffix = /[kKmM]$/.exec(s);
  if (suffix) {
    mult = suffix[0].toLowerCase() === "k" ? 1_000 : 1_000_000;
    s = s.slice(0, -1).trim();
  }
  s = s.replaceAll(/\s/g, "");
  return /^[+-]?[\d.,]+$/.test(s) ? { digits: s, mult } : null;
}

/** The decimal mark that a number shows for sure, or null: "12.500" and "12,500" can be either. */
function shownDecimalMark(s: string): DecimalMark | null {
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma < 0 && dot < 0) return null;
  if (comma >= 0 && dot >= 0) return comma > dot ? "," : ".";
  const [used, other]: DecimalMark[] = comma >= 0 ? [",", "."] : [".", ","];
  const groups = s.replace(/^[+-]/, "").split(used as string);
  if (groups.length > 2) return other as DecimalMark;
  const couldGroup = /^[1-9]\d{0,2}$/.test(groups[0] ?? "") && groups[1]?.length === 3;
  return couldGroup ? null : (used as DecimalMark);
}

/** The decimal mark that the numbers of a column agree on. Null when they show none or both. */
export function columnDecimalMark(cells: Iterable<string>): DecimalMark | null {
  let found: DecimalMark | null = null;
  for (const cell of cells) {
    const parts = numberParts(cell);
    const mark = parts ? shownDecimalMark(parts.digits) : null;
    if (mark === null) continue;
    if (found !== null && found !== mark) return null;
    found = mark;
  }
  return found;
}

/**
 * Parses "1,234", "1.234,5", "0,45", "45%", "1.2K" or "3M". Returns null when it is not a number.
 * `mark` is the decimal mark of the column, if known. `whole` is for counts such as a search
 * volume: "12.500" is then 12500 when the column does not show that the dot is a decimal mark.
 */
export function parseNumber(
  raw: string,
  opts: { mark?: DecimalMark | null; whole?: boolean } = {},
): number | null {
  const parts = numberParts(raw);
  if (!parts) return null;
  const { mult } = parts;
  let s = parts.digits;
  if (opts.mark) {
    s = s.replaceAll(opts.mark === "," ? "." : ",", "").replace(",", ".");
    const known = Number(s);
    return Number.isFinite(known) ? known * mult : null;
  }
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // The separator that comes last is the decimal mark.
    s = lastComma > lastDot ? s.replaceAll(".", "").replace(",", ".") : s.replaceAll(",", "");
  } else if (lastComma >= 0) {
    s = /^[+-]?\d{1,3}(,\d{3})+$/.test(s) ? s.replaceAll(",", "") : s.replace(",", ".");
  } else if (
    (s.match(/\./g) ?? []).length > 1 ||
    (opts.whole && mult === 1 && /^[+-]?[1-9]\d{0,2}\.\d{3}$/.test(s))
  ) {
    s = s.replaceAll(".", "");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n * mult : null;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function valueMapOf(mapping: SignalMapping): Map<string, SignalKind> {
  const m = new Map<string, SignalKind>();
  for (const [k, v] of Object.entries(mapping.kind.value_map ?? {})) m.set(normValue(k), v);
  return m;
}

/**
 * Applies a confirmed mapping to a parsed report. Trims, drops empty terms, de-duplicates
 * terms case-insensitively (highest weight wins, largest volume is kept), scales weights to
 * 0..1 and turns question-like keywords into questions. Throws ImportError.
 */
export function applyMapping(
  table: ParsedTable,
  mapping: SignalMapping,
  language: string,
): ImportResult {
  const idx = (name: string | undefined): number =>
    name === undefined ? -1 : table.columns.indexOf(name);
  const termI = idx(mapping.term);
  if (termI < 0) {
    throw new ImportError(
      400,
      "invalid_mapping",
      `The term column "${mapping.term}" is not in the file.`,
    );
  }
  const kindI = idx(mapping.kind.column);
  const weightI = idx(mapping.weight?.column);
  const volumeI = idx(mapping.volume);
  const urlI = idx(mapping.url);
  for (const [field, name, i] of [
    ["kind", mapping.kind.column, kindI],
    ["weight", mapping.weight?.column, weightI],
    ["volume", mapping.volume, volumeI],
    ["url", mapping.url, urlI],
  ] as const) {
    if (name !== undefined && i < 0) {
      throw new ImportError(
        400,
        "invalid_mapping",
        `The ${field} column "${name}" is not in the file.`,
      );
    }
  }
  if (table.rows.length > MAX_SOURCE_ROWS) {
    throw new ImportError(
      413,
      "too_many_rows",
      `The file has ${table.rows.length} rows. The limit is ${MAX_SOURCE_ROWS} rows per source. Split the file or keep the top rows.`,
    );
  }

  const valueMap = valueMapOf(mapping);
  const used = new Set([termI, kindI, weightI, volumeI, urlI]);
  const extraI = table.columns
    .map((_, i) => i)
    .filter((i) => !used.has(i))
    .slice(0, MAX_EXTRA_COLUMNS);

  const markOf = (i: number) =>
    i < 0 ? null : columnDecimalMark(table.rows.map((r) => r[i] ?? ""));
  const weightMark = markOf(weightI);
  const volumeMark = markOf(volumeI);

  type Draft = ImportedRow & { rawWeight: number | null };
  const drafts: Draft[] = [];
  let empty = 0;
  let weightMissing = 0;
  for (const row of table.rows) {
    const term = (row[termI] ?? "").replaceAll(/\s+/g, " ").trim();
    if (term === "") {
      empty += 1;
      continue;
    }
    let kind: SignalKind = mapping.kind.fixed ?? "other";
    if (kindI >= 0) {
      const mapped = valueMap.get(normValue(row[kindI] ?? ""));
      if (mapped) kind = mapped;
    }
    if (kind === "keyword" && looksLikeQuestion(term, language)) kind = "question";
    const rawWeight = weightI >= 0 ? parseNumber(row[weightI] ?? "", { mark: weightMark }) : null;
    if (weightI >= 0 && rawWeight === null) weightMissing += 1;
    const volumeNum =
      volumeI >= 0 ? parseNumber(row[volumeI] ?? "", { mark: volumeMark, whole: true }) : null;
    const url = urlI >= 0 ? (row[urlI] ?? "").trim() : "";
    const extra: Record<string, unknown> = {};
    for (const i of extraI) {
      const v = (row[i] ?? "").trim();
      if (v !== "") extra[table.columns[i] as string] = v.slice(0, MAX_EXTRA_CHARS);
    }
    drafts.push({
      term,
      kind,
      weight: 1,
      rawWeight,
      volume: volumeNum === null ? null : Math.min(MAX_VOLUME, Math.max(0, Math.round(volumeNum))),
      url: url === "" ? null : url.slice(0, 2000),
      extra,
    });
  }

  const scale = mapping.weight?.scale;
  if (scale === "rank") {
    const n = drafts.length;
    drafts.forEach((d, i) => {
      d.weight = (n - i) / n;
    });
  } else if (scale !== undefined) {
    const present = drafts.map((d) => d.rawWeight).filter((w): w is number => w !== null);
    const max = present.length > 0 ? Math.max(...present) : 0;
    const divisor =
      scale === "fraction" ? 1 : scale === "percent" ? 100 : max <= 1 ? 1 : Math.max(max, 100);
    for (const d of drafts) {
      d.weight = d.rawWeight === null ? 0.5 : clamp01(d.rawWeight / divisor);
    }
  }

  const best = new Map<string, Draft>();
  let duplicates = 0;
  for (const d of drafts) {
    const key = termKey(d.term, language);
    const prev = best.get(key);
    if (!prev) {
      best.set(key, d);
      continue;
    }
    duplicates += 1;
    const keep = d.weight > prev.weight ? d : prev;
    const other = keep === d ? prev : d;
    keep.volume =
      keep.volume === null
        ? other.volume
        : other.volume === null
          ? keep.volume
          : Math.max(keep.volume, other.volume);
    keep.url = keep.url ?? other.url;
    best.set(key, keep);
  }
  const rows = [...best.values()].map(({ rawWeight: _raw, ...r }) => r);
  if (rows.length === 0) {
    throw new ImportError(400, "no_rows", "The mapping produced no rows. Check the term column.");
  }
  return { rows, skipped: { empty, duplicates, weight_missing: weightMissing } };
}
