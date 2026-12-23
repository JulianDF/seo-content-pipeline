import { isDeepStrictEqual } from "node:util";
import type {
  ChangeAction,
  ProposalSource,
  ProposalStatus,
  RuleCategory,
  RuleOrigin,
} from "@scp/shared";
import {
  CATEGORY_ORDER,
  type CreateProposalInput,
  createProposalInputSchema,
  type DecideResult,
  type DecisionInput,
  type DecisionOutcome,
  type FieldChange,
  type PageCheck,
  type ParsedProposedChange,
  type PlaybookVersionSummary,
  type ProposalChangeView,
  type ProposalView,
  pageCheckSchema,
  type ResearchRunReport,
  type Rule,
  type RuleSnapshot,
  type RuleSource,
  researchRunReportSchema,
  ruleEditSchema,
  ruleSourceSchema,
  type VersionChangeSummary,
  type VersionDiff,
  type VersionSnapshot,
  versionChangeSummarySchema,
} from "@scp/shared/playbook";
import { and, asc, count, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import {
  events,
  playbookChanges,
  playbookProposals,
  playbookRules,
  playbookVersions,
  watchedPages,
} from "../../db/schema.js";
import { SEED_PLAYBOOK_NOTE, SEED_RULES } from "../../seed/index.js";

export type Category = RuleCategory;
export type Proposal = ProposalView;
export type { ProposedChange, Rule } from "@scp/shared/playbook";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Exec = Db | Tx;
type RuleRow = typeof playbookRules.$inferSelect;
type ChangeRow = typeof playbookChanges.$inferSelect;

/** A store error with an HTTP status and a stable code for `{ error: code }` bodies. */
export class PlaybookError extends Error {
  constructor(
    readonly statusCode: 400 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PlaybookError";
  }
}

// ---- Mapping ----

const sourcesSchema = z.array(ruleSourceSchema);

function toSources(value: unknown, key: string): RuleSource[] {
  const parsed = sourcesSchema.safeParse(value);
  if (!parsed.success) throw new Error(`playbook rule "${key}" has malformed sources`);
  return parsed.data;
}

function toRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toRule(r: RuleRow): Rule {
  return {
    id: r.id,
    key: r.key,
    title: r.title,
    body: r.body,
    why: r.why,
    applies_to: r.appliesTo,
    set_aside_when: r.setAsideWhen,
    evidence_level: r.evidenceLevel,
    category: r.category,
    acted_by: r.actedBy,
    tier: r.tier,
    person_input: r.personInput,
    sources: toSources(r.sources, r.key),
    evidence: toRecord(r.evidence),
    status: r.status,
    origin: r.origin,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

function snapshotOf(r: Rule): RuleSnapshot {
  return {
    key: r.key,
    title: r.title,
    body: r.body,
    why: r.why,
    applies_to: r.applies_to,
    set_aside_when: r.set_aside_when,
    evidence_level: r.evidence_level,
    category: r.category,
    acted_by: r.acted_by,
    tier: r.tier,
    person_input: r.person_input,
    sources: r.sources,
    evidence: r.evidence,
    status: r.status,
  };
}

function sortRules<T extends Pick<Rule, "category" | "key">>(rules: T[]): T[] {
  return [...rules].sort(
    (a, b) =>
      CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
      a.key.localeCompare(b.key, "en", { numeric: true }),
  );
}

/** Column values of a rule's fields, for inserts and updates. */
function ruleColumns(s: Omit<RuleSnapshot, "key" | "status">) {
  return {
    title: s.title,
    body: s.body,
    why: s.why,
    appliesTo: s.applies_to,
    setAsideWhen: s.set_aside_when,
    evidenceLevel: s.evidence_level,
    category: s.category,
    actedBy: s.acted_by ?? "writer",
    tier: s.tier ?? "should",
    personInput: s.person_input ?? "",
    sources: s.sources,
    evidence: s.evidence,
  };
}

const ORIGIN_OF_SOURCE: Record<ProposalSource, RuleOrigin> = {
  research: "research",
  editorial: "editorial",
  performance: "performance",
  manual: "manual",
};

// ---- Locking and seeding ----

/** Serialises playbook writes for one site within a transaction. */
export async function lockPlaybook(tx: Tx, siteId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`playbook:${siteId}`}, 0))`);
}

async function activeRulesIn(ex: Exec, siteId: string): Promise<Rule[]> {
  const rows = await ex
    .select()
    .from(playbookRules)
    .where(and(eq(playbookRules.siteId, siteId), eq(playbookRules.status, "active")));
  return sortRules(rows.map(toRule));
}

/** What changed from the previous snapshot to this one, with the tier counts of this one. */
export function changeSummaryOf(
  previous: VersionSnapshot | null,
  next: VersionSnapshot,
  extra: { restoredFrom?: number | null; research?: ResearchRunReport | null } = {},
): VersionChangeSummary {
  const d = previous
    ? diffSnapshots(previous, next)
    : { added: next.rules, removed: [], changed: [] };
  const titleOf = new Map([...(previous?.rules ?? []), ...next.rules].map((r) => [r.key, r.title]));
  const tiers = { must: 0, should: 0, nice: 0 };
  for (const r of next.rules) tiers[r.tier ?? "should"] += 1;
  const refreshedOnly = d.changed.filter((c) =>
    c.fields.every((f) => f.field === "sources" || f.field === "evidence"),
  );
  const substantive = d.changed.filter((c) => !refreshedOnly.includes(c));
  return {
    added: d.added.map((r) => ({ key: r.key, title: r.title, tier: r.tier ?? "should" })),
    changed: substantive.map((c) => ({
      key: c.key,
      title: titleOf.get(c.key) ?? c.key,
      fields: c.fields.map((f) => f.field),
    })),
    refreshed: refreshedOnly.map((c) => ({ key: c.key, title: titleOf.get(c.key) ?? c.key })),
    retired: d.removed.map((r) => ({ key: r.key, title: r.title })),
    tiers,
    restored_from: extra.restoredFrom ?? null,
    research: extra.research ?? null,
  };
}

async function writeVersion(
  tx: Tx,
  siteId: string,
  opts: {
    proposalId: string | null;
    note: string;
    createdBy: string | null;
    restoredFrom?: number | null;
    research?: ResearchRunReport | null;
  },
): Promise<{ id: string; number: number }> {
  const [last] = await tx
    .select({ number: playbookVersions.number, snapshot: playbookVersions.snapshot })
    .from(playbookVersions)
    .where(eq(playbookVersions.siteId, siteId))
    .orderBy(desc(playbookVersions.number))
    .limit(1);
  const number = (last?.number ?? 0) + 1;
  const snapshot: VersionSnapshot = {
    rules: (await activeRulesIn(tx, siteId)).map(snapshotOf),
  };
  const changeSummary = changeSummaryOf(last ? parseSnapshot(last.snapshot) : null, snapshot, {
    restoredFrom: opts.restoredFrom ?? null,
    research: opts.research ?? null,
  });
  const [row] = await tx
    .insert(playbookVersions)
    .values({
      siteId,
      number,
      snapshot,
      changeSummary,
      proposalId: opts.proposalId,
      note: opts.note,
      createdBy: opts.createdBy,
    })
    .returning({ id: playbookVersions.id, number: playbookVersions.number });
  if (!row) throw new Error("playbook version insert failed");
  return row;
}

function readChangeSummary(value: unknown): VersionChangeSummary | null {
  if (value === null || value === undefined) return null;
  const parsed = versionChangeSummarySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function readRunReport(value: unknown): ResearchRunReport | null {
  if (value === null || value === undefined) return null;
  const parsed = researchRunReportSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Seeds the playbook from the seed file (`server/src/seed/seo-playbook.json`) as version 1 the
 * first time a site's playbook is used. Safe to call any number of times, also concurrently.
 */
export async function ensureStarterPlaybook(db: Db, siteId: string): Promise<void> {
  const [existing] = await db
    .select({ id: playbookVersions.id })
    .from(playbookVersions)
    .where(eq(playbookVersions.siteId, siteId))
    .limit(1);
  if (existing) return;
  await db.transaction(async (tx) => {
    await lockPlaybook(tx, siteId);
    const [again] = await tx
      .select({ id: playbookVersions.id })
      .from(playbookVersions)
      .where(eq(playbookVersions.siteId, siteId))
      .limit(1);
    if (again) return;
    await tx
      .insert(playbookRules)
      .values(
        SEED_RULES.map((r) => ({
          siteId,
          key: r.key,
          ...ruleColumns(r),
          origin: "seed" as const,
        })),
      )
      .onConflictDoNothing();
    const v = await writeVersion(tx, siteId, {
      proposalId: null,
      note: SEED_PLAYBOOK_NOTE,
      createdBy: null,
    });
    await tx.insert(events).values({
      siteId,
      type: "playbook.seeded",
      subjectType: "playbook_version",
      subjectId: v.id,
      data: { rules: SEED_RULES.length, version: v.number },
    });
  });
}

// ---- Reading ----

/** Active rules in display order (category, then key). Seeds the playbook on first use. */
export async function getActiveRules(db: Db, siteId: string): Promise<Rule[]> {
  await ensureStarterPlaybook(db, siteId);
  return activeRulesIn(db, siteId);
}

export async function getCurrentVersion(
  db: Db,
  siteId: string,
): Promise<{ id: string; number: number }> {
  await ensureStarterPlaybook(db, siteId);
  const [row] = await db
    .select({ id: playbookVersions.id, number: playbookVersions.number })
    .from(playbookVersions)
    .where(eq(playbookVersions.siteId, siteId))
    .orderBy(desc(playbookVersions.number))
    .limit(1);
  if (!row) throw new Error("playbook has no version after seeding");
  return row;
}

function parseSnapshot(value: unknown): VersionSnapshot {
  const rules = (value as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) throw new Error("playbook version snapshot is malformed");
  // Snapshots written before rules had `acted_by` read as written for the writer.
  return {
    rules: (rules as RuleSnapshot[]).map((r) => ({
      ...r,
      acted_by: r.acted_by ?? "writer",
      tier: r.tier ?? "should",
      person_input: r.person_input ?? "",
    })),
  };
}

export async function listVersions(db: Db, siteId: string): Promise<PlaybookVersionSummary[]> {
  await ensureStarterPlaybook(db, siteId);
  const rows = await db
    .select()
    .from(playbookVersions)
    .where(eq(playbookVersions.siteId, siteId))
    .orderBy(desc(playbookVersions.number));
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    note: r.note,
    proposal_id: r.proposalId,
    created_by: r.createdBy,
    created_at: r.createdAt.toISOString(),
    rule_count: parseSnapshot(r.snapshot).rules.length,
    change_summary: readChangeSummary(r.changeSummary),
  }));
}

export async function getVersion(
  db: Db,
  siteId: string,
  number: number,
): Promise<(PlaybookVersionSummary & { snapshot: VersionSnapshot }) | null> {
  await ensureStarterPlaybook(db, siteId);
  const [r] = await db
    .select()
    .from(playbookVersions)
    .where(and(eq(playbookVersions.siteId, siteId), eq(playbookVersions.number, number)))
    .limit(1);
  if (!r) return null;
  const snapshot = parseSnapshot(r.snapshot);
  return {
    id: r.id,
    number: r.number,
    note: r.note,
    proposal_id: r.proposalId,
    created_by: r.createdBy,
    created_at: r.createdAt.toISOString(),
    rule_count: snapshot.rules.length,
    change_summary: readChangeSummary(r.changeSummary),
    snapshot,
  };
}

const SNAPSHOT_FIELDS: readonly (keyof RuleSnapshot)[] = [
  "title",
  "body",
  "why",
  "applies_to",
  "set_aside_when",
  "evidence_level",
  "category",
  "acted_by",
  "tier",
  "person_input",
  "sources",
  "evidence",
  "status",
];

const pageChecksSchema = z.array(pageCheckSchema);

/** The page checks research stored in a rule's evidence, one per cited page. */
export function pageChecksOf(evidence: Record<string, unknown>): PageCheck[] {
  const parsed = pageChecksSchema.safeParse(evidence.page_checks);
  return parsed.success ? parsed.data : [];
}

/** Evidence with page checks added. For the same page the later check wins, then the added one. */
function withPageChecks(
  evidence: Record<string, unknown>,
  added: readonly PageCheck[],
): Record<string, unknown> {
  const byUrl = new Map(pageChecksOf(evidence).map((c) => [c.url, c]));
  for (const c of added) {
    const old = byUrl.get(c.url);
    if (!old || c.checked_on >= old.checked_on) byUrl.set(c.url, c);
  }
  return byUrl.size === 0 ? evidence : { ...evidence, page_checks: [...byUrl.values()] };
}

/**
 * Whether a field differs. Page checks do not count: research records them on a rule without a
 * person's decision, so they are not a change of the rule.
 */
function sameField(field: keyof RuleSnapshot, a: RuleSnapshot, b: RuleSnapshot): boolean {
  if (field !== "evidence") return isDeepStrictEqual(a[field], b[field]);
  const { page_checks: _a, ...restA } = a.evidence;
  const { page_checks: _b, ...restB } = b.evidence;
  return isDeepStrictEqual(restA, restB);
}

function fieldChanges(before: RuleSnapshot, after: RuleSnapshot): FieldChange[] {
  return SNAPSHOT_FIELDS.filter((f) => !sameField(f, before, after)).map((field) => ({
    field,
    before: before[field],
    after: after[field],
  }));
}

/** What changed from snapshot `a` to snapshot `b`, matched by rule key. */
export function diffSnapshots(
  a: VersionSnapshot,
  b: VersionSnapshot,
): Omit<VersionDiff, "from" | "to"> {
  const before = new Map(a.rules.map((r) => [r.key, r]));
  const after = new Map(b.rules.map((r) => [r.key, r]));
  const added = b.rules.filter((r) => !before.has(r.key));
  const removed = a.rules.filter((r) => !after.has(r.key));
  const changed: VersionDiff["changed"] = [];
  for (const r of b.rules) {
    const old = before.get(r.key);
    if (!old) continue;
    const fields = fieldChanges(old, r);
    if (fields.length > 0) changed.push({ key: r.key, fields });
  }
  return { added, removed, changed };
}

// ---- Prompt rendering ----

const CATEGORY_LABEL: Record<RuleCategory, string> = {
  intent: "Search intent and topic",
  meta: "Title and meta description",
  structure: "Structure",
  geo: "Quotable passages (answer engines)",
  depth: "Depth and originality",
  trust: "Experience, expertise and trust",
  sourcing: "Sourcing and accuracy",
  links: "Links",
  images: "Images",
  structured_data: "Structured data",
  freshness: "Freshness",
  policy: "Search engine policies",
  other: "Other",
};

const EVIDENCE_LABEL: Record<Rule["evidence_level"], string> = {
  documented: "documented by the search engine or AI provider",
  study: "a study",
  practitioner_consensus: "practitioner consensus, no primary documentation",
  contested: "contested",
  site_data: "this site's own performance data (a correlation, not a controlled test)",
};

/** Rules in full, for the writer and the editor: the advice, why, scope and when to set it aside. */
export function renderRulesForPrompt(rules: readonly Rule[]): string {
  const active = sortRules(rules.filter((r) => r.status === "active"));
  if (active.length === 0) return "";
  const lines: string[] = [];
  let current: RuleCategory | null = null;
  for (const r of active) {
    if (r.category !== current) {
      current = r.category;
      lines.push(`### ${CATEGORY_LABEL[r.category]}`);
    }
    const parts = [`[${r.key}] ${r.title}`, r.body];
    if (r.why) parts.push(`Why: ${r.why}`);
    if (r.applies_to) parts.push(`Applies to: ${r.applies_to}`);
    if (r.set_aside_when) parts.push(`Set aside when: ${r.set_aside_when}`);
    if (r.person_input?.trim()) {
      parts.push(
        `Needs from the person: ${r.person_input.trim()} Use only what the person's notes give; without it, leave this to the person.`,
      );
    }
    parts.push(`Evidence: ${EVIDENCE_LABEL[r.evidence_level]}.`);
    lines.push(parts.join("\n"), "");
  }
  return lines.join("\n").trim();
}

/**
 * Rules as the writer and the AI editor read them: one entry each with its key, tier, the advice
 * and one line on why. Thin on purpose: the full record stays in the playbook.
 */
export function renderRulesWithTier(rules: readonly Rule[]): string {
  return sortRules(rules.filter((r) => r.status === "active"))
    .map((r) => {
      const why = r.why.split(/(?<=[.!?])\s/)[0]?.trim() ?? "";
      return `- [${r.key}] (${r.tier ?? "should"}) ${r.title}. ${r.body}${why ? ` Why: ${why}` : ""}`;
    })
    .join("\n");
}

/** One line per rule (key, title, scope), for choosing rules and naming ones not chosen. */
export function renderRuleIndex(rules: readonly Rule[]): string {
  return sortRules(rules.filter((r) => r.status === "active"))
    .map(
      (r) =>
        `- [${r.key}] ${r.title}${r.applies_to ? ` (applies to: ${r.applies_to})` : ""}${r.person_input?.trim() ? " (needs input from the person; choose it only when their notes supply it)" : ""}`,
    )
    .join("\n");
}

// ---- Proposals ----

function changeView(c: ChangeRow): ProposalChangeView {
  const before = (c.before as RuleSnapshot | null) ?? null;
  const after = (c.after as RuleSnapshot | null) ?? null;
  const evidence = toRecord(c.evidence);
  const citations = sourcesSchema.safeParse(evidence.citations);
  const editedParse = ruleEditSchema.safeParse(evidence.edited);
  return {
    id: c.id,
    action: c.action,
    rule_id: c.ruleId,
    rule_key: after?.key ?? before?.key ?? "",
    before,
    after,
    rationale: c.rationale,
    citations: citations.success ? citations.data : [],
    evidence,
    status: c.status,
    decision_reason: typeof evidence.decision_reason === "string" ? evidence.decision_reason : null,
    edited: editedParse.success ? editedParse.data : null,
  };
}

async function proposalIn(ex: Exec, siteId: string, id: string): Promise<ProposalView | null> {
  const [p] = await ex
    .select()
    .from(playbookProposals)
    .where(and(eq(playbookProposals.siteId, siteId), eq(playbookProposals.id, id)))
    .limit(1);
  if (!p) return null;
  const changes = await ex
    .select()
    .from(playbookChanges)
    .where(and(eq(playbookChanges.siteId, siteId), eq(playbookChanges.proposalId, id)))
    .orderBy(asc(playbookChanges.createdAt), asc(playbookChanges.id));
  const order: Record<ChangeAction, number> = { modify: 0, add: 1, retire: 2 };
  return {
    id: p.id,
    source: p.source,
    summary: p.summary,
    status: p.status,
    job_id: p.jobId,
    created_at: p.createdAt.toISOString(),
    decided_at: p.decidedAt?.toISOString() ?? null,
    decided_by: p.decidedBy,
    run_report: readRunReport(p.runReport),
    changes: changes.map(changeView).sort((a, b) => order[a.action] - order[b.action]),
  };
}

export async function getProposal(db: Db, siteId: string, id: string): Promise<Proposal | null> {
  return proposalIn(db, siteId, id);
}

export async function listProposals(
  db: Db,
  siteId: string,
  status?: ProposalStatus,
): Promise<(Omit<Proposal, "changes"> & { change_count: number })[]> {
  const rows = await db
    .select()
    .from(playbookProposals)
    .where(
      and(
        eq(playbookProposals.siteId, siteId),
        status ? eq(playbookProposals.status, status) : undefined,
      ),
    )
    .orderBy(desc(playbookProposals.createdAt));
  const counts =
    rows.length === 0
      ? []
      : await db
          .select({ id: playbookChanges.proposalId, n: count() })
          .from(playbookChanges)
          .where(
            and(
              eq(playbookChanges.siteId, siteId),
              inArray(
                playbookChanges.proposalId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .groupBy(playbookChanges.proposalId);
  const countOf = new Map(counts.map((c) => [c.id, c.n]));
  return rows.map((p) => ({
    id: p.id,
    source: p.source,
    summary: p.summary,
    status: p.status,
    job_id: p.jobId,
    created_at: p.createdAt.toISOString(),
    decided_at: p.decidedAt?.toISOString() ?? null,
    decided_by: p.decidedBy,
    run_report: readRunReport(p.runReport),
    change_count: countOf.get(p.id) ?? 0,
  }));
}

export async function countPendingProposals(db: Db, siteId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(playbookProposals)
    .where(and(eq(playbookProposals.siteId, siteId), eq(playbookProposals.status, "pending")));
  return row?.n ?? 0;
}

async function rulesByKey(ex: Exec, siteId: string, keys: string[]): Promise<Map<string, Rule>> {
  if (keys.length === 0) return new Map();
  const rows = await ex
    .select()
    .from(playbookRules)
    .where(and(eq(playbookRules.siteId, siteId), inArray(playbookRules.key, keys)));
  return new Map(rows.map((r) => [r.key, toRule(r)]));
}

async function insertProposal(
  tx: Tx,
  siteId: string,
  input: CreateProposalInput,
  actorUserId: string | null,
  runReport: ResearchRunReport | null = null,
): Promise<string> {
  const parsed = createProposalInputSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    throw new PlaybookError(400, "invalid_change", `The proposal is not valid: ${detail}`);
  }
  const { source, summary, jobId, changes } = parsed.data;
  const keyOf = (c: ParsedProposedChange) => (c.action === "add" ? c.rule.key : c.key);
  const keys = changes.map(keyOf);
  const dup = keys.find((k, i) => keys.indexOf(k) !== i);
  if (dup) {
    throw new PlaybookError(400, "duplicate_rule_key", `The proposal changes rule "${dup}" twice.`);
  }
  const existing = await rulesByKey(tx, siteId, keys);

  const rows: (typeof playbookChanges.$inferInsert)[] = [];
  for (const c of changes) {
    const current = existing.get(keyOf(c));
    if (c.action === "add") {
      if (current && current.status === "active") {
        throw new PlaybookError(
          409,
          "rule_exists",
          `A rule with the key "${c.rule.key}" already exists.`,
        );
      }
      rows.push({
        action: "add",
        ruleId: current?.id ?? null,
        before: current ? snapshotOf(current) : null,
        after: { ...c.rule, status: "active" } satisfies RuleSnapshot,
        rationale: c.rationale,
        evidence: c.evidence,
        siteId,
        proposalId: "",
      });
      continue;
    }
    if (current?.status !== "active") {
      throw new PlaybookError(404, "rule_not_found", `There is no active rule "${c.key}".`);
    }
    const before = snapshotOf(current);
    const after: RuleSnapshot =
      c.action === "retire" ? { ...before, status: "retired" } : { ...before, ...c.set };
    if (fieldChanges(before, after).length === 0) {
      throw new PlaybookError(
        400,
        "no_effect",
        `The change to rule "${c.key}" would not change anything.`,
      );
    }
    rows.push({
      action: c.action,
      ruleId: current.id,
      before,
      after,
      rationale: c.rationale,
      evidence: c.evidence,
      siteId,
      proposalId: "",
    });
  }

  const [p] = await tx
    .insert(playbookProposals)
    .values({ siteId, source, summary, jobId: jobId ?? null, runReport })
    .returning({ id: playbookProposals.id });
  if (!p) throw new Error("proposal insert failed");
  await tx.insert(playbookChanges).values(rows.map((r) => ({ ...r, proposalId: p.id })));
  await tx.insert(events).values({
    siteId,
    type: "playbook.proposal_created",
    subjectType: "playbook_proposal",
    subjectId: p.id,
    actorUserId,
    data: { source, changes: rows.length },
  });
  return p.id;
}

/**
 * Records a pending proposal. Nothing changes in the playbook until a person approves it.
 * `modify` and `retire` must name an active rule; their current state is stored as `before`
 * so a later approval can detect edits made in the meantime.
 */
export async function createProposal(
  db: Db,
  siteId: string,
  input: CreateProposalInput,
  opts: { actorUserId?: string | null } = {},
): Promise<Proposal> {
  await ensureStarterPlaybook(db, siteId);
  return db.transaction(async (tx) => {
    await lockPlaybook(tx, siteId);
    const id = await insertProposal(tx, siteId, input, opts.actorUserId ?? null);
    const view = await proposalIn(tx, siteId, id);
    if (!view) throw new Error("proposal vanished after insert");
    return view;
  });
}

type Decision = DecisionInput;

async function decideIn(
  tx: Tx,
  siteId: string,
  proposalId: string,
  decisions: readonly Decision[],
  actorUserId: string | null,
  note?: string,
  restoredFrom?: number,
): Promise<DecideResult> {
  const [p] = await tx
    .select()
    .from(playbookProposals)
    .where(and(eq(playbookProposals.siteId, siteId), eq(playbookProposals.id, proposalId)))
    .for("update")
    .limit(1);
  if (!p) throw new PlaybookError(404, "not_found", "There is no such proposal.");
  if (p.status !== "pending") {
    throw new PlaybookError(409, "already_decided", "This proposal has already been decided.");
  }
  const changes = await tx
    .select()
    .from(playbookChanges)
    .where(and(eq(playbookChanges.siteId, siteId), eq(playbookChanges.proposalId, proposalId)));
  const pending = new Map(changes.filter((c) => c.status === "pending").map((c) => [c.id, c]));
  const decided = new Set(decisions.map((d) => d.change_id));
  if (decided.size !== decisions.length || [...decided].some((id) => !pending.has(id))) {
    throw new PlaybookError(
      400,
      "decisions_mismatch",
      "Give at most one decision per change, and only for changes of this proposal that are still pending.",
    );
  }
  for (const d of decisions) {
    const c = pending.get(d.change_id) as ChangeRow;
    if (d.edited && c.action === "retire") {
      throw new PlaybookError(400, "edit_not_allowed", "A retirement cannot be edited.");
    }
  }

  const origin = ORIGIN_OF_SOURCE[p.source];
  const now = new Date();
  const results: DecisionOutcome[] = [];
  const setChange = (
    c: ChangeRow,
    status: "approved" | "declined",
    extra: Record<string, unknown> = {},
    after?: RuleSnapshot,
  ) =>
    tx
      .update(playbookChanges)
      .set({
        status,
        evidence: { ...toRecord(c.evidence), ...extra },
        ...(after ? { after } : {}),
      })
      .where(eq(playbookChanges.id, c.id));

  for (const d of decisions) {
    let c = pending.get(d.change_id) as ChangeRow;
    if (!d.approve) {
      await setChange(c, "declined", d.reason ? { decision_reason: d.reason } : {});
      results.push({ change_id: c.id, status: "declined" });
      continue;
    }
    let extra: Record<string, unknown> = {};
    let editedAfter: RuleSnapshot | undefined;
    const prior = c.after as RuleSnapshot | null;
    if (d.edited && prior) {
      const edited = d.edited;
      const fields = (Object.keys(edited) as (keyof typeof edited)[]).filter(
        (k) => edited[k] !== undefined,
      );
      editedAfter = { ...prior };
      const editedFrom: Record<string, unknown> = {};
      for (const k of fields) {
        Object.assign(editedAfter, { [k]: edited[k] });
        editedFrom[k] = prior[k];
      }
      extra = { edited, edited_from: editedFrom };
      c = { ...c, after: editedAfter };
    }
    const conflict = await applyChange(tx, siteId, c, origin, now);
    if (conflict) {
      await setChange(c, "declined", { ...extra, conflict });
      results.push({ change_id: c.id, status: "conflict", message: conflict });
    } else {
      await setChange(c, "approved", extra, editedAfter);
      results.push({ change_id: c.id, status: "applied" });
    }
  }

  const applied = results.filter((r) => r.status === "applied").length;
  const stillPending = pending.size - decisions.length;
  const approvedBefore = changes.filter((c) => c.status === "approved").length;
  const status: ProposalStatus =
    stillPending > 0 ? "pending" : applied + approvedBefore > 0 ? "applied" : "declined";
  const version =
    applied > 0
      ? await writeVersion(tx, siteId, {
          proposalId,
          note: (note ?? p.summary).slice(0, 1000),
          createdBy: actorUserId,
          restoredFrom: restoredFrom ?? null,
          research: researchOfDecided(readRunReport(p.runReport)),
        })
      : null;
  if (status !== "pending") {
    await tx
      .update(playbookProposals)
      .set({ status, decidedAt: now, decidedBy: actorUserId })
      .where(eq(playbookProposals.id, proposalId));
  }
  await tx.insert(events).values({
    siteId,
    type: "playbook.proposal_decided",
    subjectType: "playbook_proposal",
    subjectId: proposalId,
    actorUserId,
    data: {
      source: p.source,
      status,
      applied,
      declined: results.filter((r) => r.status === "declined").length,
      conflicts: results.filter((r) => r.status === "conflict").length,
      still_pending: stillPending,
      version: version?.number ?? null,
    },
  });
  return { proposal_status: status, version, results };
}

/** A research run's report as it is stored on the version its approval made. */
function researchOfDecided(report: ResearchRunReport | null): ResearchRunReport | null {
  return report ? { ...report, outcome: "applied" } : null;
}

/** Applies one approved change. Returns a conflict message instead of applying when stale. */
async function applyChange(
  tx: Tx,
  siteId: string,
  c: ChangeRow,
  origin: RuleOrigin,
  now: Date,
): Promise<string | null> {
  const after = c.after as RuleSnapshot | null;
  const before = c.before as RuleSnapshot | null;
  const fields = (s: RuleSnapshot) => ruleColumns(s);

  if (c.action === "add") {
    if (!after) throw new Error(`change ${c.id} has no rule to add`);
    const [current] = await tx
      .select()
      .from(playbookRules)
      .where(and(eq(playbookRules.siteId, siteId), eq(playbookRules.key, after.key)))
      .limit(1);
    if (current?.status === "active") {
      return `A rule with the key "${after.key}" was added after this proposal was made. Review it and propose the change again.`;
    }
    if (current) {
      // A retired rule with the same key comes back with the new content.
      await tx
        .update(playbookRules)
        .set({ ...fields(after), status: "active", origin, updatedAt: now })
        .where(eq(playbookRules.id, current.id));
      await tx
        .update(playbookChanges)
        .set({ ruleId: current.id })
        .where(eq(playbookChanges.id, c.id));
      return null;
    }
    const [row] = await tx
      .insert(playbookRules)
      .values({ siteId, key: after.key, ...fields(after), status: "active", origin })
      .returning({ id: playbookRules.id });
    if (!row) throw new Error("rule insert failed");
    await tx.update(playbookChanges).set({ ruleId: row.id }).where(eq(playbookChanges.id, c.id));
    return null;
  }

  if (!before || !after || !c.ruleId) throw new Error(`change ${c.id} is missing its rule`);
  const [row] = await tx
    .select()
    .from(playbookRules)
    .where(and(eq(playbookRules.siteId, siteId), eq(playbookRules.id, c.ruleId)))
    .limit(1);
  if (!row) return `The rule "${before.key}" no longer exists.`;
  const current = snapshotOf(toRule(row));
  const stale = fieldChanges(before, current).map((f) => f.field);
  if (stale.length > 0) {
    const changed = stale.join(", ");
    return `The rule "${before.key}" was changed after this proposal was made (${changed}). Review the current rule and propose the change again.`;
  }
  if (c.action === "retire") {
    await tx
      .update(playbookRules)
      .set({ status: "retired", updatedAt: now })
      .where(eq(playbookRules.id, row.id));
  } else {
    await tx
      .update(playbookRules)
      .set({
        ...fields(after),
        // The rule may have been checked again while the proposal waited.
        evidence: withPageChecks(
          after.evidence,
          pageChecksOf(withPageChecks(current.evidence, pageChecksOf(after.evidence))),
        ),
        updatedAt: now,
      })
      .where(eq(playbookRules.id, row.id));
  }
  return null;
}

/**
 * Approves or declines every pending change of a proposal in one transaction. Approved changes
 * whose rule was edited since the proposal was made are refused as conflicts; the rest apply.
 * Writes a new version when at least one change applied.
 */
export async function decideProposal(
  db: Db,
  siteId: string,
  proposalId: string,
  decisions: readonly Decision[],
  actorUserId: string | null,
): Promise<DecideResult> {
  return db.transaction(async (tx) => {
    await lockPlaybook(tx, siteId);
    return decideIn(tx, siteId, proposalId, decisions, actorUserId);
  });
}

/**
 * An admin's direct edit. It goes through a proposal with source "manual" that is approved at
 * once, so every version has a recorded cause.
 */
export async function applyManualChange(
  db: Db,
  siteId: string,
  change: CreateProposalInput["changes"][number],
  opts: { actorUserId: string | null; note?: string },
): Promise<{ proposal: Proposal; result: DecideResult }> {
  await ensureStarterPlaybook(db, siteId);
  return db.transaction(async (tx) => {
    await lockPlaybook(tx, siteId);
    const action = change.action;
    const key = change.action === "add" ? change.rule.key : change.key;
    const summary = opts.note?.trim() || `Manual edit: ${action} rule "${key}"`;
    const id = await insertProposal(
      tx,
      siteId,
      { source: "manual", summary, changes: [change] },
      opts.actorUserId,
    );
    const ids = await tx
      .select({ id: playbookChanges.id })
      .from(playbookChanges)
      .where(eq(playbookChanges.proposalId, id));
    const result = await decideIn(
      tx,
      siteId,
      id,
      ids.map((r) => ({ change_id: r.id, approve: true })),
      opts.actorUserId,
      summary,
    );
    if (result.proposal_status !== "applied") {
      throw new PlaybookError(
        409,
        "conflict",
        result.results[0]?.message ?? "The edit conflicted.",
      );
    }
    const proposal = await proposalIn(tx, siteId, id);
    if (!proposal) throw new Error("proposal vanished after insert");
    return { proposal, result };
  });
}

export async function getRuleById(db: Db, siteId: string, id: string): Promise<Rule | null> {
  const [row] = await db
    .select()
    .from(playbookRules)
    .where(and(eq(playbookRules.siteId, siteId), eq(playbookRules.id, id)))
    .limit(1);
  return row ? toRule(row) : null;
}

// ---- Hand edits, restore and research runs ----

/**
 * Keys of rules a person created or edited by hand: an approved change of a manual proposal
 * (a direct add or edit in the Playbook page, not a restore), or a proposed change a person
 * edited while accepting it. Read from the change history, so no flag is stored on the rule.
 */
export async function handEditedKeys(db: Db, siteId: string): Promise<Set<string>> {
  const rows = await db
    .select({
      before: playbookChanges.before,
      after: playbookChanges.after,
      evidence: playbookChanges.evidence,
      source: playbookProposals.source,
    })
    .from(playbookChanges)
    .innerJoin(playbookProposals, eq(playbookProposals.id, playbookChanges.proposalId))
    .where(
      and(
        eq(playbookChanges.siteId, siteId),
        eq(playbookChanges.status, "approved"),
        inArray(playbookChanges.action, ["add", "modify"]),
      ),
    );
  const keys = new Set<string>();
  for (const r of rows) {
    const evidence = toRecord(r.evidence);
    const byHand =
      (r.source === "manual" && evidence.kind !== "restore") || evidence.edited !== undefined;
    if (!byHand) continue;
    const key = (r.after as RuleSnapshot | null)?.key ?? (r.before as RuleSnapshot | null)?.key;
    if (key) keys.add(key);
  }
  return keys;
}

const RESTORE_FIELDS = SNAPSHOT_FIELDS.filter((f) => f !== "status");

/**
 * Restores the rules of version `number` as a new version: rules missing now are added back,
 * changed rules get the old values, and rules the old version did not have are retired. It runs
 * through a manual proposal that is approved at once, so the new version has a recorded cause.
 */
export async function restoreVersion(
  db: Db,
  siteId: string,
  number: number,
  opts: { actorUserId: string | null; note?: string },
): Promise<{ version: { id: string; number: number }; result: DecideResult }> {
  await ensureStarterPlaybook(db, siteId);
  return db.transaction(async (tx) => {
    await lockPlaybook(tx, siteId);
    const [target] = await tx
      .select()
      .from(playbookVersions)
      .where(and(eq(playbookVersions.siteId, siteId), eq(playbookVersions.number, number)))
      .limit(1);
    if (!target) throw new PlaybookError(404, "not_found", "There is no such version.");
    const old = parseSnapshot(target.snapshot);
    const current = new Map((await activeRulesIn(tx, siteId)).map((r) => [r.key, snapshotOf(r)]));
    const evidence = { kind: "restore", from_version: number };
    const rationale = `Restored from version ${number}.`;
    const changes: CreateProposalInput["changes"] = [];
    for (const r of old.rules) {
      const cur = current.get(r.key);
      if (!cur) {
        const { status: _status, ...rule } = r;
        changes.push({ action: "add", rule, rationale, evidence });
        continue;
      }
      const set: Record<string, unknown> = {};
      for (const f of RESTORE_FIELDS) {
        if (!sameField(f, cur, r)) set[f] = r[f];
      }
      if (Object.keys(set).length > 0) {
        changes.push({ action: "modify", key: r.key, set, rationale, evidence });
      }
    }
    const keep = new Set(old.rules.map((r) => r.key));
    for (const key of current.keys()) {
      if (!keep.has(key)) changes.push({ action: "retire", key, rationale, evidence });
    }
    if (changes.length === 0) {
      throw new PlaybookError(
        409,
        "already_current",
        `The current rules are already the same as version ${number}.`,
      );
    }
    const summary = opts.note?.trim() || `Restored version ${number}`;
    const id = await insertProposal(
      tx,
      siteId,
      { source: "manual", summary, changes },
      opts.actorUserId,
    );
    const ids = await tx
      .select({ id: playbookChanges.id })
      .from(playbookChanges)
      .where(eq(playbookChanges.proposalId, id));
    const result = await decideIn(
      tx,
      siteId,
      id,
      ids.map((r) => ({ change_id: r.id, approve: true })),
      opts.actorUserId,
      summary,
      number,
    );
    if (!result.version || result.proposal_status !== "applied") {
      throw new PlaybookError(409, "conflict", "The restore conflicted with another change.");
    }
    return { version: result.version, result };
  });
}

export type WatchedPageRow = typeof watchedPages.$inferSelect;
/** What a run read of one source; the fields left out keep their stored value. */
export type WatchedPageUpdate = { url: string } & Partial<
  Pick<
    WatchedPageRow,
    | "finalUrl"
    | "text"
    | "textHash"
    | "seenItems"
    | "lastCheckedAt"
    | "lastChangedAt"
    | "lastError"
    | "failedRuns"
  >
>;

export async function listWatchedPages(db: Db, siteId: string): Promise<WatchedPageRow[]> {
  return db.select().from(watchedPages).where(eq(watchedPages.siteId, siteId));
}

/**
 * Stores a research run in one transaction: what was read of each source, the page checks of the
 * rules, and the proposed changes as one pending proposal (none when nothing is proposed). The
 * text is stored with the proposal, so a run that fails is read again. Earlier proposals that
 * still wait stay open: a run only looks at what is new, so it does not replace them.
 */
export async function recordResearchRun(
  db: Db,
  siteId: string,
  input: {
    summary: string;
    jobId: string;
    changes: CreateProposalInput["changes"];
    checks: ReadonlyMap<string, readonly PageCheck[]>;
    report: ResearchRunReport;
    /** Every source of the watch list. */
    pages: readonly WatchedPageUpdate[];
  },
): Promise<string | null> {
  await ensureStarterPlaybook(db, siteId);
  return db.transaction(async (tx) => {
    await lockPlaybook(tx, siteId);
    const now = new Date();
    // Sources that left the watch list are forgotten; one that comes back is read afresh.
    const listed = input.pages.map((p) => p.url);
    await tx
      .delete(watchedPages)
      .where(and(eq(watchedPages.siteId, siteId), notInArray(watchedPages.url, listed)));
    for (const { url, ...set } of input.pages) {
      await tx
        .insert(watchedPages)
        .values({ siteId, url, ...set })
        .onConflictDoUpdate({
          target: [watchedPages.siteId, watchedPages.url],
          set: { ...set, updatedAt: now },
        });
    }
    const rules = await rulesByKey(tx, siteId, [...input.checks.keys()]);
    for (const [key, checks] of input.checks) {
      const rule = rules.get(key);
      if (!rule) continue;
      await tx
        .update(playbookRules)
        .set({ evidence: withPageChecks(rule.evidence, checks) })
        .where(eq(playbookRules.id, rule.id));
    }
    if (input.changes.length === 0) return null;
    return insertProposal(
      tx,
      siteId,
      { source: "research", summary: input.summary, jobId: input.jobId, changes: input.changes },
      null,
      input.report,
    );
  });
}

export type ResearchChange = {
  key: string;
  title: string;
  action: ChangeAction;
  acted_by?: Rule["acted_by"];
  /** The quote from the page behind the change; "" for changes from before 0016. */
  quote: string;
  urls: string[];
};

/**
 * Research changes that wait for a decision, or that a person rejected (not conflicts and not
 * changes an earlier version closed because a newer run replaced them).
 */
export async function researchChanges(
  db: Db,
  siteId: string,
  status: "pending" | "declined",
): Promise<ResearchChange[]> {
  const rows = await db
    .select({
      action: playbookChanges.action,
      before: playbookChanges.before,
      after: playbookChanges.after,
      evidence: playbookChanges.evidence,
    })
    .from(playbookChanges)
    .innerJoin(playbookProposals, eq(playbookProposals.id, playbookChanges.proposalId))
    .where(
      and(
        eq(playbookChanges.siteId, siteId),
        eq(playbookChanges.status, status),
        eq(playbookProposals.source, "research"),
      ),
    );
  return rows.flatMap((r) => {
    const evidence = toRecord(r.evidence);
    if (evidence.conflict !== undefined || evidence.superseded !== undefined) return [];
    const rule = (r.after ?? r.before) as RuleSnapshot | null;
    if (!rule) return [];
    const cites = sourcesSchema.safeParse(evidence.citations);
    return [
      {
        key: rule.key,
        title: rule.title,
        action: r.action,
        acted_by: rule.acted_by,
        quote: typeof evidence.quote === "string" ? evidence.quote : "",
        urls: cites.success ? cites.data.map((c) => c.url) : [],
      },
    ];
  });
}
