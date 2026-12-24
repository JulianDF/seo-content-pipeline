import {
  type MetaField,
  type RuleAssessment,
  SEO_ANSWERS,
  type SeoReport,
  type SeoRequest,
} from "@scp/shared/articles";
import type { Rule } from "@scp/shared/playbook";
import { z } from "zod";
import { htmlToText } from "../../lib/html.js";
import type { Llm } from "../../llm/types.js";
import { applyEdits, assessRules, keyOf, oneOf } from "./edits.js";
import { withMoreRoom } from "./model-errors.js";
import {
  type Guidance,
  MAX_SEO_REQUESTS,
  revisionUserPrompt,
  type SiteBrief,
  type SpecialistPromptInput,
  specialistSystemPrompt,
  specialistUserPrompt,
  writerSystemPrompt,
} from "./prompts.js";

/**
 * The SEO step's two calls and what code does with the answers. The specialist reads the draft
 * against the playbook and asks for changes; the writer answers once with edits. What to ask for
 * and what to change are the models' judgments; here is only bookkeeping, so that no request and
 * no edit is lost without a trace.
 */

const SPECIALIST_MAX_OUTPUT_TOKENS = 6000;
/** Least output room of the writer's revision: edits, or whole sections. */
const REVISION_MIN_OUTPUT_TOKENS = 12000;

export const specialistOutputSchema = z.object({
  assessment: z.string().max(3000),
  requests: z
    .array(
      z.object({
        where: z.string().max(300),
        problem: z.string().max(1500),
        change: z.string().max(2000),
        rule_keys: z.array(z.string().max(64)).max(120),
        impact: z.string().max(40),
      }),
    )
    .max(30),
  for_person: z.array(z.string().max(1000)).max(10),
  rules_missed: z
    .array(z.object({ rule_key: z.string().max(64), reason: z.string().max(1000) }))
    .max(120),
  rules_not_applicable: z.array(z.string().max(64)).max(120),
});
export type SpecialistOutput = z.infer<typeof specialistOutputSchema>;

const request = z.number().int();
export const revisionOutputSchema = z.object({
  edits: z
    .array(
      z.object({
        section_key: z.string().max(200),
        find: z.string(),
        replace: z.string(),
        request,
      }),
    )
    .max(80),
  meta_edits: z
    .array(z.object({ field: z.string().max(40), value: z.string().max(1000), request }))
    .max(20),
  answers: z
    .array(z.object({ request, status: z.string().max(40), note: z.string().max(2000) }))
    .max(30),
});
export type RevisionOutput = z.infer<typeof revisionOutputSchema>;

type Caller = { llm: Llm; site: SiteBrief; guidance: Guidance; signal?: AbortSignal };

/** The specialist's one call on a draft. */
export function askSpecialist(c: Caller, input: SpecialistPromptInput) {
  return withMoreRoom(SPECIALIST_MAX_OUTPUT_TOKENS, (maxOutputTokens) =>
    c.llm.generateObject({
      role: "editor",
      system: specialistSystemPrompt(c.site, c.guidance),
      cacheableSystem: true,
      messages: [{ role: "user", content: specialistUserPrompt(input) }],
      schema: specialistOutputSchema,
      schemaName: "seo_requests",
      maxOutputTokens,
      ...(c.signal ? { signal: c.signal } : {}),
      ...(input.searches > 0 ? { webSearch: { maxSearches: input.searches } } : {}),
    }),
  );
}

/** The writer's one answer to the requests. `draftTokens`: the output cap of a whole draft. */
export function askRevision(
  c: Caller,
  input: Parameters<typeof revisionUserPrompt>[0],
  draftTokens: number,
) {
  return withMoreRoom(Math.max(REVISION_MIN_OUTPUT_TOKENS, draftTokens), (maxOutputTokens) =>
    c.llm.generateObject({
      role: "writing",
      system: writerSystemPrompt(c.site, c.guidance),
      cacheableSystem: true,
      messages: [{ role: "user", content: revisionUserPrompt(input) }],
      schema: revisionOutputSchema,
      schemaName: "article_revision",
      maxOutputTokens,
      ...(c.signal ? { signal: c.signal } : {}),
    }),
  );
}

/**
 * The specialist's answer as stored, with each of its rules met, missed or not applicable. A rule
 * a request names is missed until the writer has settled the request (`settleRules`).
 */
export function readSpecialist(
  out: SpecialistOutput,
  rules: readonly Pick<Rule, "key" | "tier">[],
): { seo: SeoReport; rules: RuleAssessment[] } {
  const known = (raw: readonly string[]) => {
    const keys = new Set(raw.map(keyOf));
    return rules.filter((r) => keys.has(r.key)).map((r) => r.key);
  };
  const asked = out.requests.map(
    (r): SeoRequest => ({
      where: r.where.trim(),
      problem: r.problem.trim(),
      change: r.change.trim(),
      rule_keys: known(r.rule_keys),
      impact: oneOf(["high", "medium"] as const, r.impact, "medium" as const),
      answer: null,
      note: "",
      applied: 0,
      not_applied: [],
    }),
  );
  const requests = asked.slice(0, MAX_SEO_REQUESTS);
  return {
    seo: {
      assessment: out.assessment.trim(),
      requests,
      for_person: out.for_person.map((s) => s.trim()).filter((s) => s !== ""),
      answered: requests.length === 0,
    },
    // Requests beyond the limit are not sent, but their rules still count as missed.
    rules: assessRules(
      rules,
      out,
      asked.flatMap((r) =>
        r.rule_keys.map((rule_key) => ({
          section_key: null,
          quote: "",
          note: r.problem,
          rule_key,
        })),
      ),
    ),
  };
}

type Draft = Parameters<typeof applyEdits>[1];

/** Applies the writer's edits and records for each request the answer and what became of it. */
export function applyRevision(
  out: RevisionOutput,
  seo: SeoReport,
  draft: Draft,
): { html: string; meta: Record<MetaField, string>; seo: SeoReport; unlinked: number } {
  const linked = (e: { request: number }) => seo.requests[e.request - 1] !== undefined;
  const edits = out.edits.filter(linked);
  const metaEdits = out.meta_edits.filter(linked);
  const result = applyEdits(
    {
      edits: edits.map((e) => ({ ...e, reason_kind: "rule", rule_key: null, reason: "" })),
      meta_edits: metaEdits.map((e) => ({ ...e, reason: "" })),
    },
    draft,
    true,
  );
  const rows = [
    ...edits.map((e) => ({
      request: e.request,
      text: htmlToText(e.replace) || `Remove: ${htmlToText(e.find)}`,
    })),
    ...metaEdits.map((e) => ({ request: e.request, text: `${e.field}: ${e.value}` })),
  ].map((r, i) => ({ ...r, outcome: result.outcomes[i] }));
  const requests = seo.requests.map((r, i): SeoRequest => {
    const answer = out.answers.find((a) => a.request === i + 1);
    const mine = rows.filter((x) => x.request === i + 1);
    return {
      ...r,
      answer: answer ? oneOf(SEO_ANSWERS, answer.status, null) : null,
      note: answer?.note.trim() ?? "",
      applied: mine.filter((x) => x.outcome === "applied").length,
      not_applied: mine.filter((x) => x.outcome === "not_applied").map((x) => x.text),
    };
  });
  return {
    html: result.html,
    meta: result.meta,
    seo: { ...seo, requests, answered: true },
    unlinked: out.edits.length + out.meta_edits.length - rows.length,
  };
}

const settled = (r: SeoRequest) =>
  (r.answer === "done" || r.answer === "adapted") && r.applied > 0 && r.not_applied.length === 0;

/** The rules after the writer's answer: met where every request that names it is in the text. */
export function settleRules(rows: readonly RuleAssessment[], seo: SeoReport): RuleAssessment[] {
  return rows.map((row) => {
    const mine = seo.requests.filter((r) => r.rule_keys.includes(row.rule_key));
    if (row.result !== "missed" || mine.length === 0) return row;
    const open = mine.find((r) => !settled(r));
    if (!open) return { ...row, result: "met", reason: "" };
    if (open.answer !== "declined") return row;
    return { ...row, reason: `${row.reason} The writer declined: ${open.note}`.slice(0, 600) };
  });
}
