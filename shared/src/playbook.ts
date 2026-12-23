import { z } from "zod";
import {
  type ChangeAction,
  type ChangeStatus,
  changeActionSchema,
  type EvidenceLevel,
  evidenceLevelSchema,
  type ProposalSource,
  type ProposalStatus,
  proposalSourceSchema,
  type RuleActor,
  type RuleCategory,
  type RuleOrigin,
  type RuleStatus,
  type RuleTier,
  ruleActorSchema,
  ruleCategorySchema,
  ruleTierSchema,
} from "./model.js";

/**
 * The SEO playbook: researched advice the writer applies with judgment and the editor checks
 * with common sense. A rule never blocks anything. Each rule says why it matters and when to set
 * it aside, so a writer can depart from it with a reason the editor can accept.
 */

/** Display order of categories, used when rules are grouped. */
export const CATEGORY_ORDER: readonly RuleCategory[] = [
  "intent",
  "meta",
  "structure",
  "geo",
  "depth",
  "trust",
  "sourcing",
  "links",
  "images",
  "structured_data",
  "freshness",
  "policy",
  "other",
];

/** Stable rule identifier: lowercase ASCII words joined by dashes. */
export const ruleKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: "use lowercase letters, digits and single dashes",
  });

/** A calendar date, YYYY-MM-DD. */
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: "use YYYY-MM-DD" });

export const ruleSourceSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).max(2000),
  /** Optional label; the URL is the reference. */
  title: z.string().trim().max(300).default(""),
  /** The day research read the source, or null when unknown. */
  accessed: isoDay.nullable().default(null),
});
export type RuleSource = z.output<typeof ruleSourceSchema>;
export type RuleSourceInput = z.input<typeof ruleSourceSchema>;

/** The editable fields of a rule, without defaults (for partial updates). */
export const ruleFieldsBaseSchema = z.object({
  key: ruleKeySchema,
  title: z.string().trim().min(1).max(200),
  /** The advice itself. */
  body: z.string().trim().min(1).max(4000),
  /** Why it matters, with what backs it. */
  why: z.string().trim().max(2000),
  /** The kinds of article or passage it is meant for. */
  applies_to: z.string().trim().max(1000),
  /** When a writer may set it aside. */
  set_aside_when: z.string().trim().max(1000),
  evidence_level: evidenceLevelSchema,
  category: ruleCategorySchema,
  /** Who acts on the rule: the writer, the planner, or the person who publishes. */
  acted_by: ruleActorSchema,
  /** How much the rule matters: must, should or nice (see `RULE_TIERS`). */
  tier: ruleTierSchema,
  /**
   * What only a person can supply for the rule to apply (first-hand experience, original
   * photos, credentials), in a phrase the person can act on. "" when the rule needs nothing
   * from a person. Without such input in the brief, the rule goes to the person, not the writer.
   */
  person_input: z.string().trim().max(500),
  sources: z.array(ruleSourceSchema).max(30),
  /** Free data, for example performance results that back the rule. */
  evidence: z.record(z.string(), z.unknown()),
});

/** A whole rule; the descriptive fields, sources and evidence may be left out. */
export const ruleFieldsSchema = ruleFieldsBaseSchema.extend({
  why: ruleFieldsBaseSchema.shape.why.default(""),
  applies_to: ruleFieldsBaseSchema.shape.applies_to.default(""),
  set_aside_when: ruleFieldsBaseSchema.shape.set_aside_when.default(""),
  evidence_level: evidenceLevelSchema.default("practitioner_consensus"),
  acted_by: ruleActorSchema.default("writer"),
  tier: ruleTierSchema.default("should"),
  person_input: ruleFieldsBaseSchema.shape.person_input.default(""),
  sources: ruleFieldsBaseSchema.shape.sources.default([]),
  evidence: ruleFieldsBaseSchema.shape.evidence.default({}),
});
/** The fields a modify may set. Only the fields given change. */
export const ruleUpdateSchema = ruleFieldsBaseSchema.omit({ key: true }).partial();
export type RuleFields = z.output<typeof ruleFieldsSchema>;
export type RuleFieldsInput = z.input<typeof ruleFieldsSchema>;

/**
 * Common beliefs the research found unsupported. The editor does not ask for changes on these
 * grounds. Stored in the setting `playbook_not_enforced`.
 */
export const notEnforcedItemSchema = z.object({
  claim: z.string().trim().min(1).max(300),
  why: z.string().trim().max(2000),
  sources: z.array(ruleSourceSchema).max(10).default([]),
});
export type NotEnforcedItem = z.output<typeof notEnforcedItemSchema>;
export const notEnforcedListSchema = z.array(notEnforcedItemSchema).max(100);

const rationale = z.string().trim().max(4000).default("");
const changeEvidence = z.record(z.string(), z.unknown()).default({});

/** A requested change to the playbook. `modify` sets only the fields given. */
export const proposedChangeSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add"),
    rule: ruleFieldsSchema,
    rationale,
    evidence: changeEvidence,
  }),
  z.object({
    action: z.literal("modify"),
    key: ruleKeySchema,
    set: ruleUpdateSchema.refine((s) => Object.keys(s).length > 0, {
      message: "nothing to change",
    }),
    rationale,
    evidence: changeEvidence,
  }),
  z.object({
    action: z.literal("retire"),
    key: ruleKeySchema,
    rationale,
    evidence: changeEvidence,
  }),
]);
export type ProposedChange = z.input<typeof proposedChangeSchema>;
export type ParsedProposedChange = z.output<typeof proposedChangeSchema>;

export const createProposalInputSchema = z.object({
  source: proposalSourceSchema,
  summary: z.string().trim().max(4000),
  jobId: z.uuid().optional(),
  changes: z.array(proposedChangeSchema).min(1).max(300),
});
export type CreateProposalInput = z.input<typeof createProposalInputSchema>;

// ---- Views returned by the API and by the store ----

export type Rule = {
  id: string;
  key: string;
  title: string;
  body: string;
  why: string;
  applies_to: string;
  set_aside_when: string;
  evidence_level: EvidenceLevel;
  category: RuleCategory;
  acted_by: RuleActor;
  tier: RuleTier;
  /** What only a person can supply for the rule to apply; "" when nothing. */
  person_input: string;
  sources: RuleSource[];
  evidence: Record<string, unknown>;
  status: RuleStatus;
  origin: RuleOrigin;
  created_at: string;
  updated_at: string;
};

/** A rule as stored in a version snapshot and in a change's before/after. */
export type RuleSnapshot = {
  key: string;
  title: string;
  body: string;
  why: string;
  applies_to: string;
  set_aside_when: string;
  evidence_level: EvidenceLevel;
  category: RuleCategory;
  /** Snapshots stored before this field existed read as "writer". */
  acted_by: RuleActor;
  /** Snapshots stored before this field existed read as "should". */
  tier: RuleTier;
  /** Snapshots stored before this field existed read as "". */
  person_input: string;
  sources: RuleSource[];
  evidence: Record<string, unknown>;
  status: RuleStatus;
};

export type VersionSnapshot = { rules: RuleSnapshot[] };

// ---- Playbook research: the watch list and the record of a run ----

/** `page`: one page whose text is compared between runs. `feed`: RSS or Atom, read for new items. */
export const WATCH_TYPES = ["page", "feed"] as const;
/**
 * `official`: the search engine's or AI provider's own pages. `geo`: an outside source that
 * publishes data on visibility in AI answers; it never backs a must rule.
 */
export const WATCH_AUTHORITIES = ["official", "geo"] as const;

export const watchEntrySchema = z.object({
  url: z.url({ protocol: /^https?$/ }).max(2000),
  title: z.string().trim().min(1).max(200),
  type: z.enum(WATCH_TYPES),
  authority: z.enum(WATCH_AUTHORITIES),
  /** The rule categories the source informs. */
  categories: z.array(ruleCategorySchema).min(1).max(13),
});
export type WatchEntry = z.infer<typeof watchEntrySchema>;

/** The setting `research_watch_list`. The seed is `server/src/seed/watch-list.json`. */
export const MAX_WATCHED_SOURCES = 60;
export const watchListSchema = z
  .array(watchEntrySchema)
  .min(1)
  .max(MAX_WATCHED_SOURCES)
  .refine((list) => new Set(list.map((e) => e.url)).size === list.length, {
    message: "each address may be listed once",
  });

/** The setting `playbook_max_rules`: research proposes no new rule beyond this many. */
export const maxRulesSchema = z.number().int().min(5).max(200);
export const DEFAULT_MAX_RULES = 30;

const keyTitle = { key: z.string(), title: z.string() };
const tierCountsSchema = z.object({ must: z.number(), should: z.number(), nice: z.number() });

/** One source a research run looked at: a watched page, a watched feed or an item of a feed. */
export const researchPageSchema = z.object({
  url: z.string(),
  title: z.string(),
  kind: z.enum(["page", "feed", "item"]),
  authority: z.enum(WATCH_AUTHORITIES),
  /** new: read in full for the first time. For a feed, changed means it had new items. */
  status: z.enum(["new", "changed", "unchanged", "failed"]),
  /** Why it failed, or null. */
  error: z.string().nullable(),
  /** Runs in a row in which it failed, this one included. */
  failed_runs: z.number(),
  /** What was left out or worth knowing (a long page cut, items not read), or "". */
  note: z.string(),
});
export type ResearchPage = z.infer<typeof researchPageSchema>;

/** What one research run read, found and dropped. Stored on its proposal and on the job. */
export const researchRunReportSchema = z.object({
  job_id: z.string().nullable(),
  /** proposed: a proposal waits. applied: a person accepted changes. no_changes: none proposed. */
  outcome: z.enum(["proposed", "applied", "no_changes"]),
  pages: z.array(researchPageSchema),
  /** Rules checked against a page they cite: whether the page states them, with its words. */
  checks: z.array(
    z.object({
      ...keyTitle,
      url: z.string(),
      supported: z.boolean(),
      quote: z.string(),
      reason: z.string(),
    }),
  ),
  /** What the run proposes. A person decides each one. */
  proposed: z.array(
    z.object({
      ...keyTitle,
      action: changeActionSchema,
      /** The fields a modify replaces. */
      fields: z.array(z.string()),
      reason: z.string(),
      url: z.string(),
    }),
  ),
  /** Findings about rules research does not change; a person decides whether to edit them. */
  suggestions: z.array(
    z.object({ ...keyTitle, why_not_changed: z.string(), finding: z.string(), url: z.string() }),
  ),
  /** What the model returned that was not used, and why. */
  dropped: z.array(z.object({ key: z.string(), reason: z.string(), url: z.string() })),
  active_rules: z.number(),
  max_rules: z.number(),
});
export type ResearchRunReport = z.infer<typeof researchRunReportSchema>;

/** The outcome of checking a rule against one page it cites, in the rule's `evidence.page_checks`. */
export const pageCheckSchema = z.object({
  url: z.string(),
  supported: z.boolean(),
  /** The page's own words that state the rule; "" when not supported. */
  quote: z.string(),
  reason: z.string(),
  checked_on: isoDay,
});
export type PageCheck = z.infer<typeof pageCheckSchema>;

export const SOURCE_ACTIONS = ["add", "remove"] as const;
export type SourceAction = (typeof SOURCE_ACTIONS)[number];
export type SourceSuggestionStatus = "pending" | "accepted" | "rejected";

/** A suggested change to the watch list that waits for a person. */
export const sourceSuggestionSchema = watchEntrySchema.extend({
  id: z.string(),
  action: z.enum(SOURCE_ACTIONS),
  reason: z.string(),
  created_at: z.string(),
});
export type SourceSuggestion = z.infer<typeof sourceSuggestionSchema>;

/** What one search for sources did. Stored on its job. */
export const sourceRunReportSchema = z.object({
  /** Web searches the model ran. */
  searches: z.number(),
  /** New suggestions stored. */
  suggested: z.number(),
  /** What the model named that was not suggested, and why. */
  dropped: z.array(
    z.object({
      action: z.enum(SOURCE_ACTIONS),
      url: z.string(),
      title: z.string(),
      reason: z.string(),
    }),
  ),
});
export type SourceRunReport = z.infer<typeof sourceRunReportSchema>;

/** `POST /api/playbook/sources/:id/decide`. */
export const decideSourceBodySchema = z.object({ accept: z.boolean() }).strict();

/**
 * `GET /api/playbook/research`: the watch list with its state, the last finished run, the
 * suggested sources that wait and the last finished search for sources.
 */
export const researchStateSchema = z.object({
  watch_list: z.array(
    watchEntrySchema.extend({
      last_checked_at: z.string().nullable(),
      last_changed_at: z.string().nullable(),
      last_error: z.string().nullable(),
      failed_runs: z.number(),
    }),
  ),
  max_rules: z.number(),
  last_run: z.object({ finished_at: z.string(), report: researchRunReportSchema }).nullable(),
  suggestions: z.array(sourceSuggestionSchema),
  last_source_run: z.object({ finished_at: z.string(), report: sourceRunReportSchema }).nullable(),
});
export type ResearchState = z.infer<typeof researchStateSchema>;

/** What changed in a version against the one before it. Versions made before 0014 have none. */
export const versionChangeSummarySchema = z.object({
  added: z.array(z.object({ ...keyTitle, tier: ruleTierSchema })),
  /** Rules whose text, tier or other substance changed. */
  changed: z.array(z.object({ ...keyTitle, fields: z.array(z.string()) })),
  /** Rules where only sources or evidence changed (for example a confirmation with new pages). */
  refreshed: z.array(z.object(keyTitle)).default([]),
  retired: z.array(z.object(keyTitle)),
  /** Active rules per tier in this version. */
  tiers: tierCountsSchema,
  /** The version this one restored, or null. */
  restored_from: z.number().nullable(),
  /** The research run behind this version, or null (also when stored in an older shape). */
  research: researchRunReportSchema.nullable().catch(null),
});
export type VersionChangeSummary = z.infer<typeof versionChangeSummarySchema>;

export type PlaybookVersionSummary = {
  id: string;
  number: number;
  note: string;
  proposal_id: string | null;
  created_by: string | null;
  created_at: string;
  rule_count: number;
  change_summary: VersionChangeSummary | null;
};

export type ProposalChangeView = {
  id: string;
  action: ChangeAction;
  rule_id: string | null;
  rule_key: string;
  before: RuleSnapshot | null;
  after: RuleSnapshot | null;
  rationale: string;
  citations: RuleSource[];
  evidence: Record<string, unknown>;
  status: ChangeStatus;
  /** Why an editor rejected the change, or null. */
  decision_reason: string | null;
  /** The edit an editor made while accepting the change, or null. */
  edited: RuleEdit | null;
};

export type ProposalView = {
  id: string;
  source: ProposalSource;
  summary: string;
  status: ProposalStatus;
  job_id: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  /** The research run behind the proposal, or null (also when stored in an older shape). */
  run_report: ResearchRunReport | null;
  changes: ProposalChangeView[];
};

export type FieldChange = { field: keyof RuleSnapshot; before: unknown; after: unknown };

export type VersionDiff = {
  from: number;
  to: number;
  added: RuleSnapshot[];
  removed: RuleSnapshot[];
  changed: { key: string; fields: FieldChange[] }[];
};

export type DecisionOutcome = {
  change_id: string;
  status: "applied" | "declined" | "conflict";
  message?: string;
};

export type DecideResult = {
  proposal_status: ProposalStatus;
  version: { id: string; number: number } | null;
  results: DecisionOutcome[];
};

// ---- Request bodies ----

/** An editor's edit to a proposed rule while accepting it (add and modify changes only). */
export const ruleEditSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(4000).optional(),
  why: z.string().trim().max(2000).optional(),
  applies_to: z.string().trim().max(1000).optional(),
  set_aside_when: z.string().trim().max(1000).optional(),
  tier: ruleTierSchema.optional(),
});
export type RuleEdit = z.infer<typeof ruleEditSchema>;

/**
 * Stored shape of a decided change. The decision lives on the `playbook_changes` row:
 * - `status`: "approved" (applied), or "declined" (rejected by an editor, or refused as a conflict).
 * - `evidence.decision_reason`: string, only on an editor's rejection that gave a reason.
 * - `evidence.edited`: `RuleEdit`, only when the editor changed the rule while accepting. The
 *   change's `after` snapshot holds the edited rule (what was applied).
 * - `evidence.edited_from`: the proposed values of the edited fields before the edit.
 * - `evidence.conflict`: string, when an accepted change could not be applied (status "declined").
 * Other `evidence` keys are the proposer's own (citations, counts, ids) and are kept.
 * A rejection by an editor has status "declined" and no `conflict` key.
 */
const decisionBase = {
  change_id: z.uuid(),
  approve: z.boolean().optional(),
  decision: z.enum(["accept", "reject"]).optional(),
  edited: ruleEditSchema.optional(),
  reason: z.string().trim().max(2000).optional(),
};

/** One normalized decision: `approve` is always set; `reason` and `edited` only where valid. */
export type DecisionInput = {
  change_id: string;
  approve: boolean;
  reason?: string;
  edited?: RuleEdit;
};

const decisionSchema = z
  .object(decisionBase)
  .superRefine((d, ctx) => {
    if (d.approve === undefined && d.decision === undefined) {
      ctx.addIssue({ code: "custom", message: "give approve or decision" });
    } else if (
      d.approve !== undefined &&
      d.decision !== undefined &&
      d.approve !== (d.decision === "accept")
    ) {
      ctx.addIssue({ code: "custom", message: "approve and decision disagree" });
    }
    const accept = d.approve ?? d.decision === "accept";
    if (!accept && d.edited !== undefined) {
      ctx.addIssue({ code: "custom", message: "edited only applies when accepting" });
    }
    if (accept && d.reason !== undefined) {
      ctx.addIssue({ code: "custom", message: "reason only applies when rejecting" });
    }
  })
  .transform((d): DecisionInput => {
    const approve = d.approve ?? d.decision === "accept";
    return {
      change_id: d.change_id,
      approve,
      ...(d.reason ? { reason: d.reason } : {}),
      ...(d.edited && Object.keys(d.edited).length > 0 ? { edited: d.edited } : {}),
    };
  });

/** Decisions may cover only some pending changes; the others stay pending. */
export const decideBodySchema = z.object({
  decisions: z.array(decisionSchema).min(1).max(200),
});

export const createRuleBodySchema = ruleFieldsSchema.extend({
  note: z.string().trim().max(1000).optional(),
});

export const patchRuleBodySchema = ruleUpdateSchema
  .extend({ note: z.string().trim().max(1000).optional() })
  .refine((b) => Object.keys(b).some((k) => k !== "note"), { message: "nothing to change" });

export const retireRuleBodySchema = z.object({ note: z.string().trim().max(1000).optional() });

/** Restores a version's rules as a new version. */
export const restoreVersionBodySchema = z.object({
  note: z.string().trim().max(1000).optional(),
});
