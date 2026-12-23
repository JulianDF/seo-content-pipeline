import {
  changeActionSchema,
  changeStatusSchema,
  evidenceLevelSchema,
  proposalSourceSchema,
  proposalStatusSchema,
  ruleActorSchema,
  ruleCategorySchema,
  ruleOriginSchema,
  ruleStatusSchema,
  ruleTierSchema,
} from "@scp/shared";
import {
  researchRunReportSchema,
  researchStateSchema,
  ruleEditSchema,
  ruleSourceSchema,
  versionChangeSummarySchema,
  type WatchEntry,
} from "@scp/shared/playbook";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";

/*
 * The playbook and learning routes return plain types from @scp/shared without zod schemas, so
 * these schemas mirror those types (shared/src/playbook.ts, shared/src/learning.ts). If the
 * server adds schemas to shared, import them here and delete the copies.
 */

const evidenceSchema = z.record(z.string(), z.unknown());

export const snapshotSchema = z.object({
  key: z.string(),
  title: z.string(),
  body: z.string(),
  why: z.string(),
  applies_to: z.string(),
  set_aside_when: z.string(),
  evidence_level: evidenceLevelSchema,
  category: ruleCategorySchema,
  /** Who acts on the rule. Snapshots from before this field existed read as the writer. */
  acted_by: ruleActorSchema.default("writer"),
  /** What input from a person the rule needs. Empty when none. */
  person_input: z.string().default(""),
  /** How much the rule matters. Snapshots from before tiers existed read as "should". */
  tier: ruleTierSchema.default("should"),
  sources: z.array(ruleSourceSchema),
  evidence: evidenceSchema,
  status: ruleStatusSchema,
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const ruleSchema = snapshotSchema.extend({
  id: z.string(),
  origin: ruleOriginSchema,
  created_at: z.string(),
  updated_at: z.string(),
});
export type PlaybookRule = z.infer<typeof ruleSchema>;

const playbookSchema = z.object({
  version: z.object({ id: z.string(), number: z.number() }),
  rule_count: z.number(),
  categories: z.array(z.object({ category: ruleCategorySchema, rules: z.array(ruleSchema) })),
  /** Common beliefs the research found unsupported. The editor does not ask for changes on them. */
  not_enforced: z.array(
    z.object({ claim: z.string(), why: z.string(), sources: z.array(ruleSourceSchema) }),
  ),
  pending_proposals: z.number(),
});
export type NotEnforcedItem = z.infer<typeof playbookSchema>["not_enforced"][number];

const versionSummarySchema = z.object({
  id: z.string(),
  number: z.number(),
  note: z.string(),
  proposal_id: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
  rule_count: z.number(),
  /** What changed against the version before. Null for versions made before summaries existed. */
  change_summary: versionChangeSummarySchema.nullable(),
});
export type VersionSummary = z.infer<typeof versionSummarySchema>;

const changeSchema = z.object({
  id: z.string(),
  action: changeActionSchema,
  rule_id: z.string().nullable(),
  rule_key: z.string(),
  before: snapshotSchema.nullable(),
  after: snapshotSchema.nullable(),
  rationale: z.string(),
  citations: z.array(ruleSourceSchema),
  evidence: evidenceSchema,
  status: changeStatusSchema,
  /** Why an admin rejected the change, or null. */
  decision_reason: z.string().nullable(),
  /** The edit the admin made while accepting the change, or null. */
  edited: ruleEditSchema.nullable(),
});
export type ProposalChange = z.infer<typeof changeSchema>;

const proposalBase = z.object({
  id: z.string(),
  source: proposalSourceSchema,
  summary: z.string(),
  status: proposalStatusSchema,
  job_id: z.string().nullable(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
  decided_by: z.string().nullable(),
  /** The research run behind a research proposal, or null. */
  run_report: researchRunReportSchema.nullable(),
});
export type ResearchRunReport = z.infer<typeof researchRunReportSchema>;
export const proposalSchema = proposalBase.extend({ changes: z.array(changeSchema) });
export type Proposal = z.infer<typeof proposalSchema>;
const proposalListItemSchema = proposalBase.extend({ change_count: z.number() });
export type ProposalListItem = z.infer<typeof proposalListItemSchema>;

const fieldChangeSchema = z.object({ field: z.string(), before: z.unknown(), after: z.unknown() });
const diffSchema = z.object({
  from: z.number(),
  to: z.number(),
  added: z.array(snapshotSchema),
  removed: z.array(snapshotSchema),
  changed: z.array(z.object({ key: z.string(), fields: z.array(fieldChangeSchema) })),
});

const decideResultSchema = z.object({
  proposal_status: proposalStatusSchema,
  version: z.object({ id: z.string(), number: z.number() }).nullable(),
  results: z.array(
    z.object({
      change_id: z.string(),
      status: z.enum(["applied", "declined", "conflict"]),
      message: z.string().optional(),
    }),
  ),
});

const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  counts: z.object({ rejections: z.number(), decisions: z.number() }),
  created_at: z.string(),
  /** Only approved notes reach the idea prompts. */
  status: z.enum(["pending", "approved"]),
});
export type IdeaNote = z.infer<typeof noteSchema>;
const healthSchema = z.object({
  key: z.string(),
  title: z.string(),
  /** The rule's current tier. */
  tier: ruleTierSchema,
  /** Articles where the editor found the rule applicable (met or missed). */
  assessed: z.number(),
  met: z.number(),
  missed: z.number(),
  missed_rate: z.number().nullable(),
  status: z.enum(["often_missed", "normal", "too_few"]),
});
export type RuleHealth = z.infer<typeof healthSchema>;

const learningSchema = z.object({
  summary: z.object({
    window_days: z.number(),
    observations: z.object({
      articles: z.number(),
      observed: z.number(),
      accepted_as_written: z.number(),
      archived_untouched: z.number(),
      by_category: z.array(
        z.object({ category: z.string(), count: z.number(), articles: z.number() }),
      ),
    }),
    proposals: z.array(
      z.object({
        source: z.enum(["editorial", "performance"]),
        created: z.number(),
        applied: z.number(),
        declined: z.number(),
        pending: z.number(),
      }),
    ),
    style_proposals: z.object({
      created: z.number(),
      approved: z.number(),
      declined: z.number(),
      pending: z.number(),
    }),
    rule_health: z.array(healthSchema),
    /** When `rule_health` was computed (it is stored, not recomputed on every request). */
    rule_health_computed_at: z.string().nullable(),
    last_runs: z.array(
      z.object({
        job_type: z.string(),
        finished_at: z.string().nullable(),
        status: z.string().nullable(),
      }),
    ),
    idea_guidance: z.array(noteSchema),
    loops: z.array(
      z.object({
        loop: z.enum(["style", "ideas", "rule_health", "performance"]),
        enough_data: z.boolean(),
        message: z.string(),
      }),
    ),
  }),
});
export type LearningSummaryView = z.infer<typeof learningSchema>["summary"];

const observationSchema = z.object({
  id: z.string(),
  article_id: z.string(),
  created_at: z.string(),
  outcome: z.string(),
  reason: z.string().optional(),
  article_status: z.string(),
  observations: z.array(
    z.object({
      category: z.string(),
      what_changed: z.string(),
      direction: z.string(),
      strength: z.enum(["weak", "clear"]),
      evidence: z.array(
        z.object({
          section_key: z.string(),
          before_snippet: z.string(),
          after_snippet: z.string(),
        }),
      ),
    }),
  ),
});
export type ObservationRow = z.infer<typeof observationSchema>;
const scheduleSchema = z.object({
  key: z.string(),
  job_type: z.string(),
  interval_seconds: z.number(),
  enabled: z.boolean(),
  next_run_at: z.string(),
  last_run_at: z.string().nullable(),
  last_job_id: z.string().nullable(),
});
export type ScheduleView = z.infer<typeof scheduleSchema>;

const versionRef = z.object({ id: z.string(), number: z.number() });
/** Create, edit and retire answer with the version they made (and the rule, which we ignore). */
const writeResult = z.object({ rule: z.unknown().optional(), version: versionRef.nullable() });

const jobStartedSchema = z.object({ job_id: z.string() });
const restoreResult = z.object({ version: versionRef, restored_from: z.number() });
const statusFilter = z.enum(["pending", "applied", "declined"]);

export const qkp = qk.playbook;

export function usePlaybook() {
  return useQuery({
    queryKey: qkp.rules(),
    queryFn: ({ signal }) => api.get("/api/playbook", playbookSchema, { signal }),
  });
}

export function useVersions() {
  return useQuery({
    queryKey: qkp.versions(),
    queryFn: ({ signal }) =>
      api.get("/api/playbook/versions", z.object({ versions: z.array(versionSummarySchema) }), {
        signal,
      }),
  });
}

export function useVersionDiff(a: number | null, b: number | null) {
  return useQuery({
    queryKey: qkp.diff(a ?? 0, b ?? 0),
    enabled: a !== null && b !== null,
    queryFn: ({ signal }) =>
      api.get(`/api/playbook/versions/${a}/diff/${b}`, z.object({ diff: diffSchema }), { signal }),
  });
}

/** One version with its full rule snapshot (used to name rules in a comparison). */
export function useVersion(number: number | null) {
  return useQuery({
    queryKey: qkp.version(number ?? 0),
    enabled: number !== null,
    queryFn: ({ signal }) =>
      api.get(
        `/api/playbook/versions/${number}`,
        z.object({
          version: versionSummarySchema.extend({
            snapshot: z.object({ rules: z.array(snapshotSchema) }),
          }),
        }),
        { signal },
      ),
  });
}

export function useProposalList(status: z.infer<typeof statusFilter>) {
  return useQuery({
    queryKey: qkp.proposals(status),
    queryFn: ({ signal }) =>
      api.get("/api/playbook/proposals", z.object({ proposals: z.array(proposalListItemSchema) }), {
        signal,
        query: { status },
      }),
  });
}

/** Every proposal, for version history lookups (which proposal made a version). */
export function useAllProposals() {
  return useQuery({
    queryKey: qkp.proposals("all"),
    queryFn: ({ signal }) =>
      api.get("/api/playbook/proposals", z.object({ proposals: z.array(proposalListItemSchema) }), {
        signal,
      }),
  });
}

export function useProposal(id: string, enabled = true) {
  return useQuery({
    queryKey: qkp.proposal(id),
    enabled,
    queryFn: ({ signal }) =>
      api.get(`/api/playbook/proposals/${id}`, z.object({ proposal: proposalSchema }), { signal }),
  });
}

export function useLearningSummary() {
  return useQuery({
    queryKey: qkp.learning(),
    queryFn: ({ signal }) => api.get("/api/learning/summary", learningSchema, { signal }),
  });
}

export function useObservations(enabled: boolean) {
  return useQuery({
    queryKey: qkp.observations(),
    enabled,
    queryFn: ({ signal }) =>
      api.get(
        "/api/learning/observations",
        z.object({ observations: z.array(observationSchema) }),
        {
          signal,
          query: { limit: 200 },
        },
      ),
  });
}

/** Every signed-in user can read the schedules (only admins can change them). */
export function useSchedules() {
  return useQuery({
    queryKey: qkp.schedules(),
    queryFn: ({ signal }) =>
      api.get("/api/schedules", z.object({ schedules: z.array(scheduleSchema) }), { signal }),
  });
}

/** The research watch list with its status, and the last run's report. */
export function useResearch() {
  return useQuery({
    queryKey: qkp.research(),
    queryFn: ({ signal }) => api.get("/api/playbook/research", researchStateSchema, { signal }),
  });
}

/** Writes the research settings (admins only). */
export function useResearchMutations() {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: qkp.research() });
  const saveWatchList = useMutation({
    mutationFn: (value: WatchEntry[]) =>
      api.put("/api/settings/research_watch_list", { value }, z.unknown()),
    onSuccess,
  });
  const saveMaxRules = useMutation({
    mutationFn: (value: number) =>
      api.put("/api/settings/playbook_max_rules", { value }, z.unknown()),
    onSuccess,
  });
  const decideSource = useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) =>
      api.post(`/api/playbook/sources/${id}/decide`, { accept }, z.unknown()),
    // Also after a failure: the suggestion may be decided already.
    onSettled: onSuccess,
  });
  return { saveWatchList, saveMaxRules, decideSource };
}

/** Anything that changes the playbook refreshes every playbook read and the nav count. */
export function useRefreshPlaybook() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: qk.playbook.all() });
    void qc.invalidateQueries({ queryKey: qk.nav.counts() });
  };
}

/** What an admin may change while accepting a change. Only the fields given are sent. */
export type RuleEdit = z.infer<typeof ruleEditSchema>;
export type Decision = {
  change_id: string;
  approve: boolean;
  /** Why a change was rejected (rejections only). */
  reason?: string;
  /** The admin's edit of the proposed rule (acceptances of add and modify only). */
  edited?: RuleEdit;
};

/**
 * The articles an installation wrote recently, with the playbook version each was written
 * with. The list route has no filter by version, so this reads its first page.
 */
export function useRecentArticleVersions() {
  return useQuery({
    queryKey: qk.articles.list({ view: "all", page: 1, for: "playbook-versions" }),
    queryFn: ({ signal }) =>
      api.get("/api/articles", recentArticlesSchema, { signal, query: { page: 1 } }),
  });
}
const recentArticlesSchema = z.object({
  articles: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.string(),
      playbook_version: z.object({ id: z.string(), number: z.number() }).nullable(),
    }),
  ),
  total: z.number(),
  page_size: z.number(),
});

export function usePlaybookMutations() {
  const refresh = useRefreshPlaybook();
  const qc = useQueryClient();

  /**
   * One request carries every decision, with the admin's edit and the reason for a rejection.
   * Changes left out of `decisions` stay pending. A failure to apply is reported per change.
   */
  const decide = useMutation({
    mutationFn: async (v: { proposalId: string; decisions: Decision[] }) => {
      const res = await api.post(
        `/api/playbook/proposals/${v.proposalId}/decide`,
        { decisions: v.decisions },
        z.object({ result: decideResultSchema }),
      );
      return res.result;
    },
    onSuccess: refresh,
  });

  const createRule = useMutation({
    mutationFn: (rule: Record<string, unknown>) =>
      api.post("/api/playbook/rules", rule, writeResult),
    onSuccess: refresh,
  });

  const patchRule = useMutation({
    mutationFn: (v: { id: string; set: Record<string, unknown> }) =>
      api.patch(`/api/playbook/rules/${v.id}`, v.set, writeResult),
    onSuccess: refresh,
  });

  const retireRule = useMutation({
    mutationFn: (v: { id: string; note?: string }) =>
      api.post(`/api/playbook/rules/${v.id}/retire`, v.note ? { note: v.note } : {}, writeResult),
    onSuccess: refresh,
  });

  /** Restores a version's rules as a new version. */
  const restoreVersion = useMutation({
    mutationFn: (number: number) =>
      api.post(`/api/playbook/versions/${number}/restore`, {}, restoreResult),
    onSuccess: refresh,
  });

  const deleteNote = useMutation({
    mutationFn: (id: string) => api.send("DELETE", `/api/learning/notes/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qkp.learning() }),
  });

  const approveNote = useMutation({
    mutationFn: (id: string) => api.send("POST", `/api/learning/notes/${id}/approve`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qkp.learning() }),
  });

  const runResearch = () =>
    api.post("/api/playbook/research", {}, jobStartedSchema).then((r) => r.job_id);
  const runSourceSearch = () =>
    api.post("/api/playbook/sources", {}, jobStartedSchema).then((r) => r.job_id);
  const runLearning = () =>
    api.post("/api/learning/run", {}, jobStartedSchema).then((r) => r.job_id);

  return {
    decide,
    createRule,
    patchRule,
    retireRule,
    restoreVersion,
    deleteNote,
    approveNote,
    runResearch,
    runSourceSearch,
    runLearning,
  };
}
