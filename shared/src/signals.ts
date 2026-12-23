import { z } from "zod";
import { SIGNAL_KINDS, signalKindSchema } from "./model.js";

export type { SignalKind } from "./model.js";
export { SIGNAL_KINDS, signalKindSchema };

/** Largest number of data rows accepted for one source. */
export const MAX_SOURCE_ROWS = 50_000;
/** File types accepted by the signals import. */
export const SIGNAL_FILE_EXTENSIONS = ["csv", "tsv", "txt", "xlsx"] as const;
export type SignalFileFormat = (typeof SIGNAL_FILE_EXTENSIONS)[number];

export const weightScaleSchema = z.enum(["auto", "percent", "fraction", "rank"]);
export type WeightScale = z.infer<typeof weightScaleSchema>;

const columnName = z.string().min(1).max(500);

/**
 * How the columns of a report map to the internal row format.
 * - `term` is the column holding the search term, topic, site or account.
 * - `kind` comes from a column (through `value_map`) or is fixed. When both are given, `fixed`
 *   is used for values missing from `value_map`. Without a `fixed`, such values become "other".
 * - `weight` is read from a column and scaled to 0..1. With scale "rank" the column is not
 *   needed: the row order gives a descending weight.
 */
export const signalMappingSchema = z
  .object({
    term: columnName,
    kind: z
      .object({
        column: columnName.optional(),
        fixed: signalKindSchema.optional(),
        value_map: z.record(z.string().max(500), signalKindSchema).optional(),
      })
      .refine((k) => k.column !== undefined || k.fixed !== undefined, {
        message: "kind needs a column or a fixed value",
      }),
    weight: z
      .object({ column: columnName.optional(), scale: weightScaleSchema })
      .refine((w) => w.scale === "rank" || w.column !== undefined, {
        message: "weight needs a column unless the scale is rank",
      })
      .optional(),
    volume: columnName.optional(),
    url: columnName.optional(),
  })
  .strict();
export type SignalMapping = z.infer<typeof signalMappingSchema>;

export const MAPPING_SOURCES = ["saved", "preset", "heuristic", "model", "none"] as const;
export const mappingSourceSchema = z.enum(MAPPING_SOURCES);
export type MappingSource = z.infer<typeof mappingSourceSchema>;

export const ignoredColumnSchema = z.object({ column: z.string(), reason: z.string() });
export type IgnoredColumn = z.infer<typeof ignoredColumnSchema>;

export const IGNORED_COLUMN_REASON =
  "Not used: the import reads only the term, type, weight, volume and URL columns.";

/** The columns of a file that the mapping does not read, each with a one-line reason. */
export function ignoredColumns(
  columns: readonly string[],
  mapping: SignalMapping | null,
): IgnoredColumn[] {
  if (!mapping) return [];
  const used = new Set<string>(
    [mapping.term, mapping.kind.column, mapping.weight?.column, mapping.volume, mapping.url].filter(
      (c): c is string => c !== undefined,
    ),
  );
  return columns
    .filter((c) => !used.has(c))
    .map((column) => ({ column, reason: IGNORED_COLUMN_REASON }));
}

export const signalPreviewSchema = z.object({
  columns: z.array(z.string()),
  sample_rows: z.array(z.array(z.string())),
  row_count: z.number().int().nonnegative(),
  has_header: z.boolean(),
  proposed_mapping: signalMappingSchema.nullable(),
  mapping_source: mappingSourceSchema,
  preset: z.string().optional(),
  /** Set when the model proposed a mapping that was rejected or the model call failed. */
  model_error: z.string().optional(),
  /** Columns the proposed mapping does not read. Empty when there is no proposed mapping. */
  ignored_columns: z.array(ignoredColumnSchema).default([]),
});
export type SignalPreview = z.infer<typeof signalPreviewSchema>;

export const createSourceFieldsSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mapping: signalMappingSchema,
  weight: z.number().min(0).max(1).default(1),
});

export const updateSourceBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    weight: z.number().min(0).max(1).optional(),
  })
  .refine((b) => b.name !== undefined || b.weight !== undefined, { message: "nothing to change" });

export const sourceIdParamsSchema = z.object({ id: z.uuid() });

export const rowsQuerySchema = z.object({
  kind: signalKindSchema.optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

export const clusterTermSchema = z.object({
  term: z.string(),
  weight: z.number(),
  volume: z.number().nullable(),
  kind: signalKindSchema,
  source: z.string(),
});
export type ClusterTerm = z.infer<typeof clusterTermSchema>;

export const clusterEvidenceSchema = z.object({
  sources: z.array(z.object({ name: z.string(), rows: z.number().int() })),
  total_volume: z.number().nullable(),
  questions: z.array(z.string()),
  /** True when every term of the cluster is a model or autocomplete estimate, with no imported data behind it. */
  estimated: z.boolean(),
  relevance: z.number(),
});
export type ClusterEvidence = z.infer<typeof clusterEvidenceSchema>;

/** Stored under the settings key `signals_settings`. */
export const signalsSettingsSchema = z.object({
  autocomplete_enabled: z
    .boolean()
    .describe(
      "Add search autocomplete suggestions for seed topics when no audience file is imported. Uses an unofficial public suggest endpoint that may change or block requests without notice. Off by default.",
    ),
  max_terms_for_clustering: z.number().int().min(20).max(5000),
  weights: z
    .object({
      source_weight: z.number().min(0).max(1),
      volume: z.number().min(0).max(1),
      breadth: z.number().min(0).max(1),
    })
    .refine((w) => w.source_weight + w.volume + w.breadth > 0, {
      message: "at least one weight must be above zero",
    }),
});
export type SignalsSettings = z.infer<typeof signalsSettingsSchema>;

export const DEFAULT_SIGNALS_SETTINGS: SignalsSettings = {
  autocomplete_enabled: false,
  max_terms_for_clustering: 600,
  weights: { source_weight: 0.5, volume: 0.3, breadth: 0.2 },
};
