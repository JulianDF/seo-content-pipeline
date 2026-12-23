import { z } from "zod";

export const SEO_PLUGINS = ["none", "yoast"] as const;
export const seoPluginSchema = z.enum(SEO_PLUGINS);
export type SeoPlugin = z.infer<typeof seoPluginSchema>;

const shortText = (max: number) => z.string().trim().max(max);
const stringList = z.array(z.string().trim().min(1).max(200)).max(100);

/** BCP 47 tag such as "en", "pt-BR" or "zh-Hant-TW". Checked with Intl, so it must be well formed. */
export const languageTagSchema = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .refine(
    (v) => {
      try {
        return Intl.getCanonicalLocales(v).length === 1;
      } catch {
        return false;
      }
    },
    { message: "must be a valid BCP 47 language tag, for example en or pt-BR" },
  );

export const siteProfileSchema = z.object({
  site_name: shortText(200),
  site_url: z.union([z.literal(""), z.url({ protocol: /^https?$/ })]),
  language: languageTagSchema,
  audience: shortText(2000),
  voice_notes: shortText(5000),
  topics_to_cover: stringList,
  topics_to_avoid: stringList,
  seed_topics: stringList,
  cta: z.object({ text: shortText(300).min(1), url: z.url({ protocol: /^https?$/ }) }).nullable(),
  image_style: shortText(1000),
  seo_plugin: seoPluginSchema,
  label_generated_images: z.boolean(),
  /** Stored in the generic `outline_review` setting, which is the single source of truth. */
  outline_review: z.boolean(),
});
export type SiteProfile = z.infer<typeof siteProfileSchema>;

export const DEFAULT_SITE_PROFILE: SiteProfile = {
  site_name: "",
  site_url: "",
  language: "en",
  audience: "",
  voice_notes: "",
  topics_to_cover: [],
  topics_to_avoid: [],
  seed_topics: [],
  cta: null,
  image_style: "",
  seo_plugin: "none",
  label_generated_images: true,
  outline_review: false,
};

const RTL_SCRIPTS = new Set(["Arab", "Hebr", "Thaa", "Syrc", "Nkoo", "Adlm", "Rohg", "Mand"]);
const RTL_LANGUAGES = new Set([
  "ar",
  "he",
  "iw",
  "fa",
  "ur",
  "ps",
  "sd",
  "ug",
  "yi",
  "dv",
  "ckb",
  "ku",
  "syr",
  "ks",
  "ha-arab",
]);

/** 'rtl' for right-to-left languages and scripts (Arabic, Hebrew, Persian, Urdu and others). */
export function textDirection(language: string): "ltr" | "rtl" {
  let locale: Intl.Locale;
  try {
    locale = new Intl.Locale(language).maximize();
  } catch {
    return "ltr";
  }
  if (locale.script) return RTL_SCRIPTS.has(locale.script) ? "rtl" : "ltr";
  return RTL_LANGUAGES.has(locale.language) ? "rtl" : "ltr";
}

export const documentInputSchema = z.object({
  kind: z.enum(["brand_brief", "voice_profile", "other"]),
  title: z.string().trim().min(1).max(200),
  content: z.string().max(500_000),
});
export type DocumentInput = z.infer<typeof documentInputSchema>;

/** One step of the first-run checklist. `hint` says what is missing, or which source counts. */
export const setupStepSchema = z.object({
  /** Stable: profile, model, audience, wordpress, brief, embeddings, images, performance, limit. */
  key: z.string(),
  required: z.boolean(),
  done: z.boolean(),
  hint: z.string().nullable(),
});
export type SetupStep = z.infer<typeof setupStepSchema>;

export const setupStatusSchema = z.object({
  profile_filled: z.boolean(),
  brief_present: z.boolean(),
  audience_data_present: z.boolean(),
  wordpress_connected: z.boolean(),
  text_model_usable: z.boolean(),
  steps: z.array(setupStepSchema).optional(),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;
