import {
  type PageCheck,
  type ParsedProposedChange,
  proposedChangeSchema,
  type ResearchRunReport,
  type Rule,
  type WatchEntry,
} from "@scp/shared/playbook";
import { z } from "zod";
import { comparable, normalizeUrl, quoteOnPage } from "./pages.js";
import type { ResearchChange } from "./store.js";

/** Turning what the model said about the sources into proposed changes. Pure code. */

/** The fields of a rule research may write. */
export const RULE_TEXT_FIELDS = [
  "title",
  "body",
  "why",
  "applies_to",
  "set_aside_when",
  "evidence_level",
  "tier",
  "category",
  "acted_by",
  "person_input",
] as const;

export const readSchema = z.object({
  checks: z.array(
    z.object({ key: z.string(), supported: z.boolean(), quote: z.string(), reason: z.string() }),
  ),
  proposals: z.array(
    z.object({
      action: z.enum(["modify", "retire", "add"]),
      key: z.string(),
      set: z.array(z.object({ field: z.enum(RULE_TEXT_FIELDS), value: z.string() })),
      reason: z.string(),
      quote: z.string(),
      /** For add: the key of the rule the new one takes the place of, or "". */
      replaces: z.string(),
    }),
  ),
});
export type ReadAnswer = z.infer<typeof readSchema>;

/** One source the model read, with its answer. */
export type ReadSource = {
  /** The address rules cite: the watch-list address, or the item's. */
  url: string;
  finalUrl: string;
  title: string;
  authority: WatchEntry["authority"];
  text: string;
  /** The text of the last reading, or null. */
  before: string | null;
  answer: ReadAnswer;
};

export type ResearchPlan = {
  changes: ParsedProposedChange[];
  checks: Map<string, PageCheck[]>;
  /**
   * Writer and planner rules once everything proposed is accepted, waiting additions included.
   * Publisher rules (listed on the Site health page) do not count toward the limit.
   */
  ruleCount: number;
  report: Pick<ResearchRunReport, "checks" | "proposed" | "suggestions" | "dropped">;
};

export function cites(rule: Rule, source: Pick<ReadSource, "url" | "finalUrl">): boolean {
  const urls = [normalizeUrl(source.url), normalizeUrl(source.finalUrl)];
  return rule.sources.some((s) => urls.includes(normalizeUrl(s.url)));
}

/** Whether a rule counts toward `playbook_max_rules`: all but the publisher rules. */
export function countsTowardLimit(rule: { acted_by?: unknown }): boolean {
  return rule.acted_by !== "publisher";
}

/** An outside source is a study or practice; no source here is the site's own data. */
function allowedLevel(level: unknown, outside: boolean): string {
  const allowed = level === "study" || (!outside && level !== undefined && level !== "site_data");
  return allowed ? String(level) : "practitioner_consensus";
}

/**
 * At most one change per rule: the first source in list order wins, and a later one is reported
 * as a suggestion. A proposal whose quote is not on the page is dropped.
 */
export function planChanges(input: {
  current: readonly Rule[];
  sources: readonly ReadSource[];
  handEdited: ReadonlySet<string>;
  rejected: readonly ResearchChange[];
  pending: readonly ResearchChange[];
  maxRules: number;
  jobId: string;
  today: string;
}): ResearchPlan {
  const { today, maxRules } = input;
  const byKey = new Map(input.current.map((r) => [r.key, r]));
  const taken = new Set<string>();
  const checks: ResearchPlan["checks"] = new Map();
  const report: ResearchPlan["report"] = { checks: [], proposed: [], suggestions: [], dropped: [] };
  const changes: ParsedProposedChange[] = [];
  const waiting = new Set(input.pending.map((p) => p.key));
  let ruleCount =
    input.current.filter(countsTowardLimit).length +
    input.pending.filter((p) => p.action === "add" && !byKey.has(p.key) && countsTowardLimit(p))
      .length;

  for (const src of input.sources) {
    const { url } = src;
    const outside = src.authority === "geo";
    const cite = { url, title: src.title.slice(0, 300), accessed: today };

    /** Why research may not change this rule on the strength of this source, or null. */
    const protectedBy = (rule: Rule): string | null => {
      if (input.handEdited.has(rule.key)) return "A person edited this rule.";
      if (rule.evidence_level === "site_data") return "The rule rests on this site's own data.";
      if (outside && (rule.evidence_level === "documented" || rule.tier === "must")) {
        return "The rule rests on official documentation, and this source is not official.";
      }
      if (waiting.has(rule.key)) return "An earlier change to this rule waits for a decision.";
      return taken.has(rule.key) ? "This run already proposes another change to the rule." : null;
    };

    /** A change a person rejected comes back only with text the page did not have then. */
    const rejectedBefore = (action: ResearchChange["action"], key: string, quote: string) =>
      input.rejected.some((r) => {
        if (r.action !== action) return false;
        const [now, old] = [comparable(quote), comparable(r.quote)];
        const sameQuote = old !== "" && (old.includes(now) || now.includes(old));
        if (r.key !== key) return action === "add" && sameQuote;
        const oldText = src.before !== null && quoteOnPage(quote, src.before);
        const oldPage = old === "" && r.urls.some((u) => normalizeUrl(u) === normalizeUrl(url));
        return sameQuote || oldText || oldPage;
      });

    for (const c of src.answer.checks) {
      const rule = byKey.get(c.key);
      if (!rule || !cites(rule, src)) continue;
      const { supported } = c;
      const [quote, reason] = supported ? [c.quote.trim(), ""] : ["", c.reason.trim()];
      if (supported && !quoteOnPage(quote, src.text)) {
        report.dropped.push({ key: c.key, reason: "The check's quote is not on the page.", url });
        continue;
      }
      const check = { url, supported, quote, reason, checked_on: today };
      checks.set(c.key, [...(checks.get(c.key) ?? []), check]);
      report.checks.push({ key: c.key, title: rule.title, url, supported, quote, reason });
    }

    for (const p of src.answer.proposals) {
      const rule = byKey.get(p.key);
      const quote = p.quote.trim();
      const reason = p.reason.trim().slice(0, 4000);
      const evidence = { kind: "research", job_id: input.jobId, quote, citations: [cite] };
      const drop = (why: string) =>
        report.dropped.push({ key: p.key.slice(0, 100), reason: why, url });

      if (!quoteOnPage(quote, src.text)) {
        drop("The quote is not on the page.");
        continue;
      }
      if (p.action === "add" ? rule || taken.has(p.key) || waiting.has(p.key) : !rule) {
        drop(p.action === "add" ? "The key is already in use." : "There is no such rule.");
        continue;
      }
      if (rejectedBefore(p.action, p.key, quote)) {
        drop(`A person rejected this ${p.action} before, and the page has no new text for it.`);
        continue;
      }
      const why = rule ? protectedBy(rule) : null;
      if (rule && why) {
        const { key, title } = rule;
        report.suggestions.push({ key, title, why_not_changed: why, finding: reason, url });
        continue;
      }

      const set: Record<string, unknown> = Object.fromEntries(p.set.map((f) => [f.field, f.value]));
      const level = allowedLevel(set.evidence_level ?? rule?.evidence_level, outside);
      if (!rule || set.evidence_level !== undefined) set.evidence_level = level;
      // A must needs the provider's own documentation; anything else is at most should.
      if (set.tier === "must" && level !== "documented") set.tier = "should";
      for (const f of RULE_TEXT_FIELDS) if (rule && set[f] === rule[f]) delete set[f];
      const fields = rule ? Object.keys(set) : [];
      if (p.action === "modify" && fields.length === 0) {
        drop("The change does not differ from the rule.");
        continue;
      }
      if (!rule || !cites(rule, src)) set.sources = [...(rule?.sources ?? []), cite].slice(-30);
      set.evidence = {
        ...rule?.evidence,
        note: reason.slice(0, 1000),
        [rule ? "changed_on" : "added_on"]: today,
        page_checks: [{ url, supported: true, quote, reason: "", checked_on: today }],
      };
      const change = proposedChangeSchema.safeParse({
        action: p.action,
        key: p.key,
        set,
        rule: { ...set, key: p.key },
        rationale: reason,
        evidence,
      });
      if (!change.success) {
        const issue = change.error.issues[0];
        drop(`Not valid: ${issue?.path.join(".")}: ${issue?.message}`);
        continue;
      }

      const old = p.action === "add" ? byKey.get(p.replaces) : undefined;
      const replaced =
        old && !protectedBy(old) && !rejectedBefore("retire", old.key, quote) ? old : null;
      const makesRoom = replaced !== null && countsTowardLimit(replaced);
      if (p.action === "add" && countsTowardLimit(set) && ruleCount >= maxRules && !makesRoom) {
        // A person may want to make room for it, so the finding is kept.
        report.suggestions.push({
          key: p.key,
          title: String(set.title),
          why_not_changed: `The playbook is at its limit of ${maxRules} writer and planner rules, and the new rule replaces none of them.`,
          finding: reason,
          url,
        });
        continue;
      }
      const title = rule?.title ?? String(set.title);
      const propose = (c: ParsedProposedChange, key: string, name: string) => {
        changes.push(c);
        taken.add(key);
        const prior = byKey.get(key);
        const before = prior !== undefined && countsTowardLimit(prior);
        const after = c.action !== "retire" && countsTowardLimit({ ...prior, ...set });
        ruleCount += Number(after) - Number(before);
        const changed = c.action === "modify" ? fields : [];
        const reason = c.rationale;
        report.proposed.push({ action: c.action, key, title: name, fields: changed, reason, url });
      };
      propose(change.data, p.key, title);
      if (replaced) {
        const rationale = `Replaced by the new rule "${title}".`;
        const { key } = replaced;
        propose({ action: "retire", key, rationale, evidence }, key, replaced.title);
      }
    }
  }
  return { changes, checks, ruleCount, report };
}
