import { imageOriginSchema, imageStatusSchema } from "@scp/shared/model";
import { z } from "zod";

export const imageSchema = z.object({
  id: z.string(),
  url: z.string(),
  media_type: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  bytes: z.number(),
  origin: imageOriginSchema,
  status: imageStatusSchema,
  description: z.string(),
  alt_text: z.string(),
  tags: z.array(z.string()),
  needs_description: z.boolean(),
  prompt: z.string().nullable(),
  model: z.string().nullable(),
  /** Number of articles that use the image. Set on list items. */
  used_in_count: z.number().optional(),
  source_url: z.string().nullable(),
  created_at: z.string(),
});
export type Image = z.infer<typeof imageSchema>;

export const imageListSchema = z.object({
  items: z.array(imageSchema),
  total: z.number(),
  page: z.number(),
  page_size: z.number(),
});

export const imageDetailSchema = z.object({
  image: imageSchema,
  used_in: z.array(z.object({ id: z.string(), title: z.string().nullable() })),
});

export const imageOneSchema = z.object({ image: imageSchema });
export const okSchema = z.object({ ok: z.boolean() }).loose();
export const jobStartSchema = z.object({ job: z.object({ id: z.string() }).loose() });

export const uploadResultsSchema = z.object({
  results: z.array(
    z.object({
      filename: z.string(),
      ok: z.boolean(),
      duplicate: z.boolean().optional(),
      image: imageSchema.optional(),
      error: z.object({ code: z.string(), message: z.string() }).optional(),
    }),
  ),
});

export const capabilitiesSchema = z.object({
  vision: z.boolean(),
  embeddings: z.boolean(),
  generation: z.object({
    usable: z.boolean(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    problem: z.string().optional(),
  }),
});
