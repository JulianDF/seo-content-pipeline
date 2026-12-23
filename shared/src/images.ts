import { z } from "zod";
import { imageOriginSchema, imageStatusSchema } from "./model.js";

export const IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const IMAGE_MAX_PIXELS = 40_000_000;
export const IMAGE_PAGE_SIZE = 48;

/** Tags may not start with this: older versions kept edit markers in the tags column. */
export const USER_EDITED_PREFIX = "@edited:";
export const NEEDS_DESCRIPTION_TAG = "needs-description";

const tag = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((t) => !t.startsWith(USER_EDITED_PREFIX), { message: "reserved prefix" });

export const imageListQuerySchema = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  origin: imageOriginSchema.optional(),
  status: imageStatusSchema.optional(),
  tag: z.string().trim().min(1).max(60).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  /** `1` returns only images that no article uses. */
  unused: z
    .enum(["1", "0"])
    .optional()
    .transform((v) => v === "1"),
});
export type ImageListQuery = z.infer<typeof imageListQuerySchema>;

export const imagePatchSchema = z
  .object({
    description: z.string().trim().max(1000).optional(),
    alt_text: z.string().trim().max(300).optional(),
    tags: z.array(tag).max(30).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: "nothing to change" });
export type ImagePatch = z.infer<typeof imagePatchSchema>;

export const imageGenerateBodySchema = z
  .object({
    prompt: z.string().trim().min(3).max(2000),
    article_id: z.uuid().optional(),
    /** The article slot the image is meant for. Defaults to inline with a section key, else featured. */
    slot: z.enum(["featured", "inline"]).optional(),
    section_key: z.string().trim().min(1).max(120).optional(),
    size: z
      .string()
      .trim()
      .regex(/^\d{2,5}x\d{2,5}$|^\d{1,2}:\d{1,2}$/)
      .optional(),
  })
  .refine((b) => b.slot === undefined || b.article_id !== undefined, {
    message: "slot needs article_id",
    path: ["slot"],
  })
  .refine((b) => b.slot !== "inline" || b.section_key !== undefined, {
    message: "an inline slot needs section_key",
    path: ["section_key"],
  })
  .refine((b) => b.slot !== "featured" || b.section_key === undefined, {
    message: "a featured slot has no section_key",
    path: ["section_key"],
  });
export type ImageGenerateBody = z.infer<typeof imageGenerateBodySchema>;

/** Where a generated image is meant to go, echoed by the generate endpoints. */
export type ImageGenerateTarget = {
  article_id: string;
  slot: "featured" | "inline";
  section_key: string | null;
};

/** The slot a generate request targets, or null when it names no article. */
export function generateTargetOf(b: {
  article_id?: string | undefined;
  slot?: "featured" | "inline" | undefined;
  section_key?: string | undefined;
}): ImageGenerateTarget | null {
  if (!b.article_id) return null;
  const slot = b.slot ?? (b.section_key ? "inline" : "featured");
  return {
    article_id: b.article_id,
    slot,
    section_key: slot === "inline" ? (b.section_key ?? null) : null,
  };
}

export const imageSuggestQuerySchema = z.object({
  text: z.string().trim().min(1).max(4000),
  k: z.coerce.number().int().min(1).max(24).default(6),
  min_width: z.coerce.number().int().min(1).max(20_000).optional(),
  exclude: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").filter(Boolean) : []))
    .pipe(z.array(z.uuid()).max(100)),
});

export const articleImagesPutSchema = z.object({
  featured: z.uuid().nullable(),
  inline: z
    .array(
      z.object({
        image_id: z.uuid(),
        section_key: z.string().trim().min(1).max(120),
        position: z.number().int().min(0).max(1000),
      }),
    )
    .max(50),
});
export type ArticleImagesPut = z.infer<typeof articleImagesPutSchema>;

export type ImageView = {
  id: string;
  url: string;
  media_type: string;
  width: number | null;
  height: number | null;
  bytes: number;
  origin: z.infer<typeof imageOriginSchema>;
  status: z.infer<typeof imageStatusSchema>;
  description: string;
  alt_text: string;
  tags: string[];
  needs_description: boolean;
  edited: { description: boolean; alt_text: boolean; tags: boolean };
  prompt: string | null;
  model: string | null;
  wp_media_id: number | null;
  /** Number of articles that use the image (featured or inline). Set on list items. */
  used_in_count?: number;
  source_url: string | null;
  created_at: string;
  updated_at: string;
};

export type ImageCapabilities = {
  vision: boolean;
  embeddings: boolean;
  generation: { usable: boolean; provider: string | null; model: string | null; problem?: string };
};
