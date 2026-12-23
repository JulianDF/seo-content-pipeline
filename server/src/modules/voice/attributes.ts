import { z } from "zod";

/**
 * Voice attributes: a few facts about how the site writes, next to the prose voice profile.
 * Distilled from the site's posts or set by an admin. Part of the style guide.
 */
export const voiceAttributesSchema = z.object({
  /** Who the site speaks as. */
  grammatical_person: z.enum(["first_singular", "first_plural", "second", "third", "mixed"]),
  /** Measurement units the site uses. */
  unit_system: z.enum(["metric", "imperial", "both", "none"]),
  /** When both systems appear, which comes first. */
  unit_order: z.enum(["metric_first", "imperial_first", "single_system"]),
  formality: z.enum(["formal", "neutral", "informal"]),
  /** Typical paragraph length in sentences. */
  paragraph_sentences: z.number().int().min(1).max(10),
  /** How the site refers to its sources. */
  source_reference: z.enum(["inline_link", "named_attribution", "rarely"]),
});
export type VoiceAttributes = z.infer<typeof voiceAttributesSchema>;

/** Reads stored attributes; anything that does not parse counts as none. */
export function readVoiceAttributes(value: unknown): VoiceAttributes | null {
  const p = voiceAttributesSchema.safeParse(value);
  return p.success ? p.data : null;
}

const PERSON: Record<VoiceAttributes["grammatical_person"], string> = {
  first_singular: "first person singular (I, my, me)",
  first_plural: "first person plural (we, our, us)",
  second: "addresses the reader directly (second person)",
  third: "third person",
  mixed: "mixes first person plural and direct address",
};

const UNITS: Record<VoiceAttributes["unit_system"], string> = {
  metric:
    "metric (grams and kilograms, centimetres and metres, Celsius); give other units in metric",
  imperial: "imperial or US customary",
  both: "both systems",
  none: "no preference recorded",
};

const UNIT_ORDER: Record<VoiceAttributes["unit_order"], string> = {
  metric_first: "metric first",
  imperial_first: "imperial or US customary first",
  single_system: "one system",
};

const SOURCES: Record<VoiceAttributes["source_reference"], string> = {
  inline_link: "links on words in the sentence",
  named_attribution: "names the organisation and links it",
  rarely: "mentions sources rarely",
};

/**
 * The attributes as plain facts about how the site writes, for the writer and the editor. They
 * describe the site; they are not rules, and the prompt does not add any.
 */
export function renderVoiceRequirements(a: VoiceAttributes): string {
  return [
    `- Grammatical person: ${PERSON[a.grammatical_person]}`,
    `- Register: ${a.formality}`,
    `- Paragraph length: usually up to ${a.paragraph_sentences} sentence${a.paragraph_sentences === 1 ? "" : "s"}`,
    `- Units: ${UNITS[a.unit_system]}${a.unit_system === "both" ? ` (${UNIT_ORDER[a.unit_order]})` : ""}`,
    `- How sources are referred to: ${SOURCES[a.source_reference]}`,
  ].join("\n");
}
