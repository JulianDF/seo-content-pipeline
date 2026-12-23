import {
  DEFAULT_WRITER_SETTINGS,
  editorialGuidelinesSchema,
  writerSettingsSchema,
} from "@scp/shared/articles";
import { brandStoredSchema, DEFAULT_BRAND_STORED } from "@scp/shared/brand";
import { DEFAULT_IDEAS_SETTINGS, ideasSettingsSchema } from "@scp/shared/ideas";
import { learningNotesSchema } from "@scp/shared/learning";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  notificationSettingsSchema,
} from "@scp/shared/notifications";
import {
  DEFAULT_MAX_RULES,
  maxRulesSchema,
  notEnforcedListSchema,
  watchListSchema,
} from "@scp/shared/playbook";
import { DEFAULT_SIGNALS_SETTINGS, signalsSettingsSchema } from "@scp/shared/signals";
import { DEFAULT_SITE_PROFILE } from "@scp/shared/site-profile";
import { siteCheckSchema } from "@scp/shared/wordpress";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";
import { DEFAULT_EDITORIAL_GUIDELINES, SEED_NOT_ENFORCED, SEED_WATCH_LIST } from "../seed/index.js";
import {
  outlineReviewSchema,
  pricingSchema,
  siteProfileStoredSchema,
  usageLimitSchema,
} from "./schemas.js";

type Entry<S extends z.ZodType> = { schema: S; default: z.infer<S> };

/** Every generic setting key, with its schema and default. Keys not listed here are rejected. */
export const SETTINGS_REGISTRY = {
  pricing: { schema: pricingSchema, default: {} } satisfies Entry<typeof pricingSchema>,
  usage_limit: {
    schema: usageLimitSchema,
    default: { monthly_usd: null },
  } satisfies Entry<typeof usageLimitSchema>,
  outline_review: {
    schema: outlineReviewSchema,
    default: { enabled: false },
  } satisfies Entry<typeof outlineReviewSchema>,
  /** Edited through /api/site/profile. `outline_review` is not stored here, see getSiteProfile. */
  site_profile: {
    schema: siteProfileStoredSchema,
    default: (({ outline_review: _omit, ...rest }) => rest)(DEFAULT_SITE_PROFILE),
  } satisfies Entry<typeof siteProfileStoredSchema>,
  /** Audience signals module: free providers, clustering size and score weights. */
  signals_settings: {
    schema: signalsSettingsSchema,
    default: DEFAULT_SIGNALS_SETTINGS,
  } satisfies Entry<typeof signalsSettingsSchema>,
  /** Ideas module: backlog size and the most ideas one run may store. */
  ideas_settings: {
    schema: ideasSettingsSchema,
    default: DEFAULT_IDEAS_SETTINGS,
  } satisfies Entry<typeof ideasSettingsSchema>,
  /** Articles module: image generation, searches and whether the AI editor changes drafts. */
  writer_settings: {
    schema: writerSettingsSchema,
    default: DEFAULT_WRITER_SETTINGS,
  } satisfies Entry<typeof writerSettingsSchema>,
  /** The site's editorial standards, given to the writer and the AI editor. */
  editorial_guidelines: {
    schema: editorialGuidelinesSchema,
    default: { text: DEFAULT_EDITORIAL_GUIDELINES },
  } satisfies Entry<typeof editorialGuidelinesSchema>,
  /** SEO beliefs the research found unsupported; the AI editor does not enforce them. */
  playbook_not_enforced: {
    schema: notEnforcedListSchema,
    default: SEED_NOT_ENFORCED,
  } satisfies Entry<typeof notEnforcedListSchema>,
  /** The pages and feeds playbook research watches. */
  research_watch_list: {
    schema: watchListSchema,
    default: SEED_WATCH_LIST,
  } satisfies Entry<typeof watchListSchema>,
  /** Research proposes no new rule that would take the playbook beyond this many active rules. */
  playbook_max_rules: {
    schema: maxRulesSchema,
    default: DEFAULT_MAX_RULES,
  } satisfies Entry<typeof maxRulesSchema>,
  /** WordPress module: the last site check, written by modules/wordpress/site-check.ts. */
  site_check: {
    schema: siteCheckSchema.nullable(),
    default: null,
  } as Entry<z.ZodNullable<typeof siteCheckSchema>>,
  /** Learning module: idea guidance notes learned from rejected ideas (max 12). */
  learning_notes: {
    schema: learningNotesSchema,
    default: [],
  } satisfies Entry<typeof learningNotesSchema>,
  /** Notifications module: which kinds go to email and webhook, and the email digest. */
  notification_settings: {
    schema: notificationSettingsSchema,
    default: DEFAULT_NOTIFICATION_SETTINGS,
  } satisfies Entry<typeof notificationSettingsSchema>,
  /** Brand module: product name, accent colour and the stored logo files (white-label). */
  brand: {
    schema: brandStoredSchema,
    default: DEFAULT_BRAND_STORED,
  } satisfies Entry<typeof brandStoredSchema>,
};

export type SettingKey = keyof typeof SETTINGS_REGISTRY;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS_REGISTRY)[K]["schema"]>;

export class UnknownSettingError extends Error {
  constructor() {
    super("Unknown setting.");
    this.name = "UnknownSettingError";
  }
}

export class InvalidSettingError extends Error {
  constructor(public readonly issues: string[]) {
    super("Invalid setting value.");
    this.name = "InvalidSettingError";
  }
}

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS_REGISTRY, key);
}

/** Returns the stored value, or the default when none is stored. */
export async function getSetting<K extends SettingKey>(
  db: Pick<Db, "select">,
  siteId: string,
  key: K,
): Promise<SettingValue<K>> {
  if (!isSettingKey(key)) throw new UnknownSettingError();
  const entry = SETTINGS_REGISTRY[key];
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.siteId, siteId), eq(settings.key, key)))
    .limit(1);
  if (!row) return entry.default as SettingValue<K>;
  const parsed = entry.schema.safeParse(row.value);
  if (!parsed.success) {
    // A stored value that no longer matches its schema is an error, not a silent default.
    throw new InvalidSettingError(parsed.error.issues.map(formatIssue));
  }
  return parsed.data as SettingValue<K>;
}

/** Validates and stores a value. Throws UnknownSettingError or InvalidSettingError. */
export async function setSetting(
  db: Pick<Db, "insert">,
  siteId: string,
  key: string,
  value: unknown,
): Promise<unknown> {
  if (!isSettingKey(key)) throw new UnknownSettingError();
  const parsed = SETTINGS_REGISTRY[key].schema.safeParse(value);
  if (!parsed.success) throw new InvalidSettingError(parsed.error.issues.map(formatIssue));
  const now = new Date();
  await db
    .insert(settings)
    .values({ siteId, key, value: parsed.data, updatedAt: now })
    .onConflictDoUpdate({
      target: [settings.siteId, settings.key],
      set: { value: parsed.data, updatedAt: now },
    });
  return parsed.data;
}

function formatIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.map(String).join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}
