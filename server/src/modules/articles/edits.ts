import {
  type AppliedEdit,
  CHECKED_AGAINST,
  EDIT_REASONS,
  type EditReason,
  FACT_CLAIM_KINDS,
  FACT_STATUSES,
  type FactCheckClaim,
  META_FIELDS,
  type MetaField,
  type PersonNote,
  type RuleAssessment,
} from "@scp/shared/articles";
import type { Rule } from "@scp/shared/playbook";
import { z } from "zod";
import {
  htmlToText,
  imageSources,
  joinSections,
  keepKnownImages,
  sanitizeArticleHtml,
  slugifyHeading,
  splitSections,
  withoutAppRel,
} from "../../lib/html.js";
import { wordCountOf } from "./service.js";

/**
 * What the AI editor returns, and what code does with it: apply each edit where its text occurs
 * exactly once, and turn the rest into notes for the person. No judgment about the text here.
 */

const key = z.string().max(200);
const ruleKey = z.string().max(64).nullable();

/** Loose on purpose: unknown kinds and keys are cleaned below instead of failing the call. */
export const editorOutputSchema = z.object({
  summary: z.string().max(3000),
  edits: z
    .array(
      z.object({
        section_key: key,
        find: z.string(),
        replace: z.string(),
        reason_kind: z.string().max(40),
        rule_key: ruleKey,
        reason: z.string().max(2000),
      }),
    )
    .max(80),
  meta_edits: z
    .array(
      z.object({
        field: z.string().max(40),
        value: z.string().max(1000),
        reason: z.string().max(2000),
      }),
    )
    .max(10),
  claims: z
    .array(
      z.object({
        claim: z.string().max(1000),
        section_key: key.nullable(),
        kind: z.string().max(40),
        status: z.string().max(40),
        source_url: z.string().max(2000).nullable(),
        checked_against: z.string().max(40),
        note: z.string().max(2000),
      }),
    )
    .max(40),
  notes_for_person: z
    .array(
      z.object({
        section_key: key.nullable(),
        quote: z.string().max(1000),
        note: z.string().min(1).max(2000),
        rule_key: ruleKey,
      }),
    )
    .max(40),
  rules_missed: z
    .array(z.object({ rule_key: z.string().max(64), reason: z.string().max(1000) }))
    .max(120),
  rules_not_applicable: z.array(z.string().max(64)).max(120),
  needs_person: z.string().max(2000).nullable(),
});
export type EditorOutput = z.infer<typeof editorOutputSchema>;

/** An edit that would leave less than this share of the draft's words is not applied. */
const MIN_KEPT_SHARE = 0.5;
const MAX_CLAIMS = 20;

/** `raw` as one of the known values ("Not found" is not_found), or the fallback. */
export function oneOf<T extends string, F>(known: readonly T[], raw: string, fallback: F): T | F {
  const v = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, "_");
  return known.find((k) => k === v) ?? fallback;
}

export const keyOf = (raw: string | null): string | null => raw?.trim().toLowerCase() || null;

/** `html` with `find` replaced, or null when it does not occur exactly once. "" is everything. */
function replaceOnce(html: string, find: string, replacement: string): string | null {
  if (find.trim() === "") return replacement;
  const at = html.indexOf(find);
  if (at < 0 || html.indexOf(find, at + 1) >= 0) return null;
  return html.slice(0, at) + replacement + html.slice(at + find.length);
}

export type EditOutcome = "applied" | "not_applied" | "unchanged";

export type EditResult = {
  html: string;
  meta: Record<MetaField, string>;
  applied: AppliedEdit[];
  /** The edits not applied, as suggestions. */
  notes: PersonNote[];
  /** What became of each edit, then of each meta edit, in the order given. */
  outcomes: EditOutcome[];
};

/**
 * Applies the editor's edits to a draft. With `apply` false every edit becomes a note. An edit
 * whose text is not found exactly once in its section, or that would remove most of the article,
 * becomes a note too. `fixedSlug`: a refresh keeps the slug of the published post. An edit may only
 * use images the draft has, or those in `images` (the existing post of a refresh).
 */
export function applyEdits(
  out: Pick<EditorOutput, "edits" | "meta_edits">,
  draft: {
    html: string;
    meta: Record<MetaField, string>;
    language: string;
    fixedSlug?: boolean;
    images?: ReadonlySet<string>;
  },
  apply: boolean,
): EditResult {
  const sections = splitSections(draft.html).map((s) => ({
    key: s.key,
    html: withoutAppRel(s.html),
  }));
  const images = new Set([...imageSources(draft.html), ...(draft.images ?? [])]);
  const minWords = wordCountOf(draft.html, draft.language) * MIN_KEPT_SHARE;
  const result: EditResult = {
    html: draft.html,
    meta: { ...draft.meta },
    applied: [],
    notes: [],
    outcomes: [],
  };
  const suggest = (
    section: string | null,
    quote: string,
    text: string,
    reason: string,
    rule: string | null,
  ) =>
    result.notes.push({
      section_key: section,
      quote,
      note: [
        apply ? "This edit could not be applied." : "",
        reason.trim(),
        text ? `Suggested text: ${text}` : "Suggestion: remove this passage.",
      ]
        .filter((x) => x !== "")
        .join(" "),
      rule_key: rule,
    });

  for (const e of out.edits) {
    const rule = keyOf(e.rule_key);
    const section = sections.find((s) => s.key === e.section_key);
    const before = section?.html ?? "";
    const changed = section ? replaceOnce(before, e.find, e.replace) : null;
    const wholeSection = e.find.trim() === "";
    const quote = htmlToText(wholeSection ? before : e.find);
    if (apply && section && changed !== null) {
      // Sanitised per section, so an unclosed tag cannot swallow the next one.
      section.html = withoutAppRel(keepKnownImages(sanitizeArticleHtml(changed), images));
      if (section.html === before) {
        result.outcomes.push("unchanged");
        continue;
      }
      if (wordCountOf(joinSections(sections), draft.language) >= minWords) {
        result.applied.push({
          section_key: section.key,
          field: null,
          before: quote,
          after: htmlToText(e.replace),
          reason_kind: oneOf<EditReason, EditReason>(
            EDIT_REASONS,
            e.reason_kind,
            rule ? "rule" : "voice",
          ),
          rule_key: rule,
          reason: e.reason.trim(),
        });
        result.outcomes.push("applied");
        continue;
      }
      section.html = before;
    }
    result.outcomes.push("not_applied");
    suggest(section?.key ?? null, wholeSection ? "" : quote, htmlToText(e.replace), e.reason, rule);
  }
  if (result.applied.length > 0) result.html = sanitizeArticleHtml(joinSections(sections));

  for (const e of out.meta_edits) {
    const field = oneOf(META_FIELDS, e.field, null);
    const value = field === "slug" ? slugifyHeading(e.value) : e.value.trim();
    if (field && value === result.meta[field]) {
      result.outcomes.push("unchanged");
      continue;
    }
    const refused = !field || e.value.trim() === "" || (field === "slug" && draft.fixedSlug);
    result.outcomes.push(apply && !refused ? "applied" : "not_applied");
    if (refused) continue;
    if (!apply) {
      suggest(null, result.meta[field], value, e.reason, null);
      continue;
    }
    result.applied.push({
      section_key: null,
      field,
      before: result.meta[field],
      after: value,
      reason_kind: "rule",
      rule_key: null,
      reason: e.reason.trim(),
    });
    result.meta[field] = value;
  }
  return result;
}

/** The editor's claims as stored: known kinds and statuses, numbered f1, f2, ... */
export function claimsOf(
  claims: EditorOutput["claims"],
  text: { sectionKeys: readonly string[]; before: string; after: string },
): FactCheckClaim[] {
  const plain = (html: string) => htmlToText(html).replaceAll(/\s+/g, " ");
  const [before, after] = [plain(text.before), plain(text.after)];
  const rows: FactCheckClaim[] = [];
  for (const c of claims) {
    const claim = plain(c.claim);
    const status = oneOf(FACT_STATUSES, c.status, null);
    if (claim === "" || !status || rows.length === MAX_CLAIMS) continue;
    const raw = c.source_url?.trim() ?? "";
    const url = /^https?:\/\//i.test(raw) ? raw : null;
    const against = oneOf(CHECKED_AGAINST, c.checked_against, "none" as const);
    // Support means a page or the person said it; without either the claim is not supported.
    const unsourced = status === "supported" && url === null && against !== "person_notes";
    const removed = before.includes(claim) && !after.includes(claim);
    rows.push({
      id: `f${rows.length + 1}`,
      claim: claim.slice(0, 600),
      kind: oneOf(FACT_CLAIM_KINDS, c.kind, "other" as const),
      status: unsourced ? "not_found" : status,
      source_url: url,
      checked_against: against,
      note: `${unsourced ? "Marked as supported, but no page was named. " : ""}${c.note}`.trim(),
      section_key: text.sectionKeys.find((k) => k === c.section_key) ?? null,
      ...(removed ? { in_final: false } : {}),
    });
  }
  return rows;
}

/**
 * Every rule the editor had as met, missed or not applicable, for rule health. A rule is missed
 * when the editor says so, or when an edit made for it was not applied.
 */
export function assessRules(
  rules: readonly Pick<Rule, "key" | "tier">[],
  out: Pick<EditorOutput, "rules_missed" | "rules_not_applicable">,
  notApplied: readonly PersonNote[],
): RuleAssessment[] {
  const missed = new Map<string | null, string>([
    ...notApplied.map((n) => [n.rule_key, n.note] as const),
    ...out.rules_missed.map((m) => [keyOf(m.rule_key), m.reason.trim()] as const),
  ]);
  const skipped = new Set(out.rules_not_applicable.map(keyOf));
  return rules.map((r) => ({
    rule_key: r.key,
    tier: r.tier ?? "should",
    result: missed.has(r.key) ? "missed" : skipped.has(r.key) ? "not_applicable" : "met",
    reason: (missed.get(r.key) ?? "").slice(0, 600),
  }));
}
