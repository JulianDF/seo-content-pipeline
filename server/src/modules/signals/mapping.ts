import {
  SIGNAL_KINDS,
  type SignalKind,
  type SignalMapping,
  signalKindSchema,
  signalMappingSchema,
  weightScaleSchema,
} from "@scp/shared/signals";
import { z } from "zod";
import { UNTRUSTED_CONTENT_RULES, wrapUntrusted } from "../../lib/untrusted.js";
import type { Llm } from "../../llm/types.js";
import type { ParsedTable } from "./parse.js";

export type ProposedMapping = {
  mapping: SignalMapping | null;
  source: "preset" | "heuristic" | "none";
  preset?: string;
};

/** Lower-cases and strips punctuation so "Avg. monthly searches" equals "avg monthly searches". */
export function normHeader(h: string): string {
  return h
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replaceAll(/[._\-()/]+/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

/** Key used to find a saved mapping for a file with the same set of headers. */
export function headerSetKey(columns: readonly string[]): string {
  return [...new Set(columns.map(normHeader))].sort().join("\u0001");
}

/** Maps a value of a type column to a kind with plain "contains" rules (used by the sparktoro preset). */
export function classifyKindValue(value: string): SignalKind {
  const v = value.toLocaleLowerCase();
  if (v.includes("website")) return "website";
  if (v.includes("ranking page")) return "page";
  if (v.includes("keyword") || v.includes("search")) return "keyword";
  if (v.includes("topic") || v.includes("hashtag")) return "topic";
  if (["social", "account", "podcast", "youtube", "subreddit"].some((w) => v.includes(w))) {
    return "account";
  }
  return "other";
}

export function normValue(v: string): string {
  return v.normalize("NFKC").trim().toLocaleLowerCase();
}

/** Builds a value_map from the distinct values of a column. Keys are normalised values. */
export function buildValueMap(
  values: Iterable<string>,
  classify: (v: string) => SignalKind = classifyKindValue,
): Record<string, SignalKind> {
  const out: Record<string, SignalKind> = {};
  for (const raw of values) {
    const key = normValue(raw);
    if (key !== "" && !(key in out)) out[key] = classify(key);
  }
  return out;
}

function distinct(table: ParsedTable, col: string): string[] {
  const i = table.columns.indexOf(col);
  if (i < 0) return [];
  return [...new Set(table.rows.map((r) => r[i] ?? ""))];
}

function findColumn(
  table: ParsedTable,
  aliases: readonly string[],
  used: ReadonlySet<string>,
  exclude?: RegExp,
): string | undefined {
  const normed = table.columns.map((c) => ({ c, n: normHeader(c) }));
  for (const alias of aliases) {
    const hit = normed.find((x) => x.n === alias && !used.has(x.c) && !exclude?.test(x.n));
    if (hit) return hit.c;
  }
  return undefined;
}

function findColumnContaining(
  table: ParsedTable,
  needles: readonly string[],
  used: ReadonlySet<string>,
): string | undefined {
  for (const needle of needles) {
    const hit = table.columns.find((c) => !used.has(c) && normHeader(c).includes(needle));
    if (hit) return hit;
  }
  return undefined;
}

const TERM_ALIASES = [
  "keyword",
  "keywords",
  "search term",
  "search terms",
  "query",
  "queries",
  "top queries",
  "top query",
  "term",
  "terms",
  "phrase",
  "phrases",
  "topic",
  "topics",
  "question",
  "questions",
];
const VOLUME_ALIASES = [
  "search volume",
  "volume",
  "avg monthly searches",
  "monthly searches",
  "monthly volume",
  "searches",
  "impressions",
  "clicks",
];
const WEIGHT_ALIASES = ["affinity", "score", "relevance"];
const URL_ALIASES = ["url", "page url", "landing page", "top pages", "page", "link"];
const NOT_WEIGHT = /difficult/;

/** The "sparktoro" preset: headers Item, Affinity and Type, in any case. */
function sparktoroPreset(table: ParsedTable): SignalMapping | null {
  const find = (name: string) => table.columns.find((c) => normHeader(c) === name);
  const item = find("item");
  const affinity = find("affinity");
  const type = find("type");
  if (!item || !affinity || !type) return null;
  return {
    term: item,
    kind: { column: type, value_map: buildValueMap(distinct(table, type)) },
    weight: { column: affinity, scale: "auto" },
  };
}

/** Header-alias mapper for any reasonable tabular report. */
export function heuristicMapping(table: ParsedTable): SignalMapping | null {
  const used = new Set<string>();
  if (table.columns.length === 1) {
    return { term: table.columns[0] as string, kind: { fixed: "keyword" } };
  }
  const term =
    findColumn(table, TERM_ALIASES, used) ??
    findColumnContaining(table, ["keyword", "search term", "query"], used);
  if (!term) return null;
  used.add(term);
  const termHeader = normHeader(term);
  const fixed: SignalKind = termHeader.startsWith("question")
    ? "question"
    : termHeader.startsWith("topic")
      ? "topic"
      : "keyword";
  const mapping: SignalMapping = { term, kind: { fixed } };
  const url = findColumn(table, URL_ALIASES, used);
  if (url) {
    mapping.url = url;
    used.add(url);
  }
  const volume = findColumn(table, VOLUME_ALIASES, used);
  if (volume) {
    mapping.volume = volume;
    used.add(volume);
  }
  const weight = findColumn(table, WEIGHT_ALIASES, used, NOT_WEIGHT);
  if (weight) mapping.weight = { column: weight, scale: "auto" };
  return mapping;
}

/** Preset first, then the heuristic. A saved mapping is checked by the caller before this. */
export function proposeMapping(table: ParsedTable): ProposedMapping {
  const preset = sparktoroPreset(table);
  if (preset) return { mapping: preset, source: "preset", preset: "sparktoro" };
  const heuristic = heuristicMapping(table);
  if (heuristic) return { mapping: heuristic, source: "heuristic" };
  return { mapping: null, source: "none" };
}

/** Returns an error text when the mapping names a column the file does not have. */
export function validateMappingColumns(
  mapping: SignalMapping,
  columns: readonly string[],
): string | null {
  const have = new Set(columns);
  const refs: [string, string | undefined][] = [
    ["term", mapping.term],
    ["kind.column", mapping.kind.column],
    ["weight.column", mapping.weight?.column],
    ["volume", mapping.volume],
    ["url", mapping.url],
  ];
  for (const [field, col] of refs) {
    if (col !== undefined && !have.has(col)) {
      return `The mapping names a ${field} column that is not in the file: "${col}".`;
    }
  }
  return null;
}

const modelMappingSchema = z.object({
  term_column: z.string().nullable(),
  kind_column: z.string().nullable(),
  fixed_kind: signalKindSchema.nullable(),
  weight_column: z.string().nullable(),
  weight_scale: weightScaleSchema.nullable(),
  volume_column: z.string().nullable(),
  url_column: z.string().nullable(),
});

export type ModelMappingResult = { mapping: SignalMapping } | { error: string };

/**
 * Asks the `fast` model to propose a mapping from the header row and ten sample rows. The
 * answer is validated against the mapping schema and every named column must exist.
 */
export async function modelMapping(
  llm: Llm,
  table: ParsedTable,
  language: string,
): Promise<ModelMappingResult> {
  const sample = table.rows.slice(0, 10);
  const lines = [table.columns, ...sample].map((r) => r.join(" | ")).join("\n");
  let raw: z.infer<typeof modelMappingSchema>;
  try {
    const res = await llm.generateObject({
      role: "fast",
      schema: modelMappingSchema,
      schemaName: "signal_mapping",
      maxOutputTokens: 600,
      system: `You map the columns of an audience or keyword report to a fixed format. The site language is ${language}; column names and values may be in any language. Use only column names that appear exactly in the header line. Use null for anything the report does not contain. term_column is the column holding the search terms, topics, questions, sites or accounts. kind_column holds the type of each row, or use fixed_kind when every row has the same type (${SIGNAL_KINDS.join(", ")}). weight_column is a relevance or affinity score. volume_column is a search volume or impression count. url_column holds page addresses. ${UNTRUSTED_CONTENT_RULES}`,
      messages: [
        {
          role: "user",
          content: `Header line, then sample rows, columns separated by " | ":\n${wrapUntrusted("report-sample", lines)}`,
        },
      ],
    });
    raw = res.object;
  } catch (err) {
    return {
      error: `The model could not propose a mapping: ${err instanceof Error ? err.message : "unknown error"}`,
    };
  }
  if (!raw.term_column) return { error: "The model found no term column." };
  const candidate = {
    term: raw.term_column,
    kind: {
      ...(raw.kind_column ? { column: raw.kind_column } : {}),
      ...(raw.fixed_kind ? { fixed: raw.fixed_kind } : {}),
      ...(!raw.kind_column && !raw.fixed_kind ? { fixed: "keyword" as const } : {}),
    },
    ...(raw.weight_column
      ? { weight: { column: raw.weight_column, scale: raw.weight_scale ?? "auto" } }
      : {}),
    ...(raw.volume_column ? { volume: raw.volume_column } : {}),
    ...(raw.url_column ? { url: raw.url_column } : {}),
  };
  const parsed = signalMappingSchema.safeParse(candidate);
  if (!parsed.success) return { error: "The model's mapping did not match the mapping format." };
  const missing = validateMappingColumns(parsed.data, table.columns);
  if (missing) return { error: `The model proposed an invalid mapping. ${missing}` };
  const mapping = parsed.data;
  if (mapping.kind.column && !mapping.kind.value_map) {
    mapping.kind.value_map = buildValueMap(distinct(table, mapping.kind.column));
  }
  return { mapping };
}
