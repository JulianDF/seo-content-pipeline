import { notEnforcedListSchema, ruleFieldsSchema, watchListSchema } from "@scp/shared/playbook";
import { z } from "zod";
import editorialGuidelines from "./editorial-guidelines.json" with { type: "json" };
import seoPlaybook from "./seo-playbook.json" with { type: "json" };
import watchList from "./watch-list.json" with { type: "json" };

/**
 * Seed data: the starting SEO playbook (researched, with sources), the default editorial
 * guidelines and the research watch list. They are data files, loaded once and validated here. A
 * site gets them on first use; after that, people and the learning loops change them in the app.
 */

const playbookFileSchema = z.object({
  note: z.string(),
  rules: z.array(ruleFieldsSchema).min(1),
  not_enforced: notEnforcedListSchema,
});

const guidelinesFileSchema = z.object({ text: z.string().trim().min(1) });

function load<T extends z.ZodType>(name: string, schema: T, data: unknown): z.output<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Seed file ${name} is not valid: ${detail}`);
  }
  return parsed.data;
}

const playbook = load("seo-playbook.json", playbookFileSchema, seoPlaybook);
const guidelines = load("editorial-guidelines.json", guidelinesFileSchema, editorialGuidelines);

/** The rules of playbook version 1. */
export const SEED_RULES = playbook.rules;
/** Short description stored as the note of playbook version 1. */
export const SEED_PLAYBOOK_NOTE = playbook.note;
/** Beliefs the research found unsupported; the default of the `playbook_not_enforced` setting. */
export const SEED_NOT_ENFORCED = playbook.not_enforced;
/** The default of the `editorial_guidelines` setting. */
export const DEFAULT_EDITORIAL_GUIDELINES = guidelines.text;

/** The default of the `research_watch_list` setting. */
export const SEED_WATCH_LIST = load("watch-list.json", watchListSchema, watchList);
