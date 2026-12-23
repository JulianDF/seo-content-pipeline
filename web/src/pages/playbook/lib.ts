import type { ProposalSource, RuleCategory, RuleOrigin } from "@scp/shared";
import { hasMessage, type MessageKey, t } from "../../i18n/t.js";
import type { ProposalChange, Snapshot } from "./api.js";

export const SOURCE_KEY: Record<ProposalSource, MessageKey> = {
  research: "playbook.source.research",
  editorial: "playbook.source.editorial",
  performance: "playbook.source.performance",
  manual: "playbook.source.manual",
};

export const ORIGIN_KEY: Record<RuleOrigin, MessageKey> = {
  seed: "playbook.origin.seed",
  research: "playbook.origin.research",
  editorial: "playbook.origin.editorial",
  performance: "playbook.origin.performance",
  manual: "playbook.origin.manual",
};

export function categoryLabel(c: RuleCategory): string {
  return t(`playbook.category.${c}` as MessageKey);
}

/** Who acts on a rule: the writer, the planner or the person who publishes. */
export function actorLabel(actor: unknown): string {
  const key = `playbook.actor.${String(actor)}`;
  return hasMessage(key) ? t(key) : String(actor);
}

type R = Record<string, unknown>;
export const isRecord = (v: unknown): v is R => typeof v === "object" && v !== null;
export const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
export const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** JSON with sorted keys, so two equal objects compare equal whatever their key order. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The fields that make two snapshots "the same rule" for the server's staleness test. */
function comparable(s: Snapshot) {
  return stable({
    title: s.title,
    body: s.body,
    why: s.why,
    applies_to: s.applies_to,
    set_aside_when: s.set_aside_when,
    evidence_level: s.evidence_level,
    category: s.category,
    acted_by: s.acted_by,
    tier: s.tier,
    person_input: s.person_input,
    sources: s.sources,
    evidence: s.evidence,
    status: s.status,
  });
}

/**
 * Warns before the server does: the server refuses a change whose rule was edited (or whose key
 * was taken) after the proposal was made. Returns a sentence, or null when the change still
 * applies cleanly.
 */
export function staleReason(change: ProposalChange, active: ReadonlyMap<string, Snapshot>) {
  const current = active.get(change.rule_key);
  if (change.action === "add") {
    return current ? t("playbook.stale.keyTaken", { key: change.rule_key }) : null;
  }
  if (!current) return t("playbook.stale.gone", { key: change.rule_key });
  if (change.before && comparable(change.before) !== comparable(current)) {
    return t("playbook.stale.changed", { key: change.rule_key });
  }
  return null;
}

/** "my rule title" becomes "my-rule-title" within the key limits. */
export function slugifyKey(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

export function httpUrl(u: string): boolean {
  try {
    const p = new URL(u).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
}

/* ---- Evidence on a proposed change. The server stores it as free data, so every read is checked. ---- */

export type Example = {
  articleId: string | null;
  category: string | null;
  whatChanged: string | null;
  sectionKey: string | null;
  before: string | null;
  after: string | null;
};
export type PerfGroup = { value: string; n: number; median: number };
export type PerfFinding = {
  dimension: string;
  better: PerfGroup;
  worse: PerfGroup;
  diff: number;
  low: number;
  high: number;
};

export type EvidenceView =
  | {
      kind: "editorial";
      windowDays: number | null;
      supporting: number | null;
      observed: number | null;
      examples: Example[];
    }
  | {
      kind: "ideas";
      windowDays: number | null;
      rejections: number | null;
      decisions: number | null;
    }
  | {
      kind: "rule_health";
      windowDays: number | null;
      assessed: number | null;
      met: number | null;
      missed: number | null;
      reasons: string[];
    }
  | { kind: "performance"; articles: number | null; metric: string | null; findings: PerfFinding[] }
  | { kind: "none" };

function group(v: unknown): PerfGroup | null {
  if (!isRecord(v)) return null;
  const value = str(v.value);
  const n = num(v.n);
  const median = num(v.median_clicks);
  return value !== null && n !== null && median !== null ? { value, n, median } : null;
}

export function readEvidence(evidence: Record<string, unknown>): EvidenceView {
  const kind = str(evidence.kind);
  const counts = isRecord(evidence.counts) ? evidence.counts : {};
  const windowDays = num(evidence.window_days);
  if (kind === "editorial") {
    const examples = Array.isArray(evidence.examples) ? evidence.examples : [];
    return {
      kind,
      windowDays,
      supporting: num(counts.supporting_articles),
      observed: num(counts.observed_articles),
      examples: examples.filter(isRecord).map((e) => ({
        articleId: str(e.article_id),
        category: str(e.category),
        whatChanged: str(e.what_changed),
        sectionKey: str(e.section_key),
        before: str(e.before),
        after: str(e.after),
      })),
    };
  }
  if (kind === "ideas") {
    return {
      kind,
      windowDays,
      rejections: num(counts.rejections),
      decisions: num(counts.decisions),
    };
  }
  if (kind === "rule_health") {
    return {
      kind,
      windowDays,
      assessed: num(counts.assessed),
      met: num(counts.met),
      missed: num(counts.missed),
      reasons: Array.isArray(evidence.reasons)
        ? evidence.reasons.filter((r): r is string => typeof r === "string")
        : [],
    };
  }
  if (kind === "performance") {
    const raw = Array.isArray(evidence.findings) ? evidence.findings : [];
    const findings: PerfFinding[] = [];
    for (const f of raw) {
      if (!isRecord(f)) continue;
      const better = group(f.better);
      const worse = group(f.worse);
      const diff = num(f.diff);
      const low = num(f.low);
      const high = num(f.high);
      const dimension = str(f.dimension);
      if (better && worse && diff !== null && low !== null && high !== null && dimension) {
        findings.push({ dimension, better, worse, diff, low, high });
      }
    }
    return {
      kind,
      articles: num(evidence.analysis_articles),
      metric: str(evidence.metric),
      findings,
    };
  }
  return { kind: "none" };
}

/** Groups of fewer articles than this are called thin. Matches the server's small-sample note. */
export const THIN_ARTICLES = 10;
