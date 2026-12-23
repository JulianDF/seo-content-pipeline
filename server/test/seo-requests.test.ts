import type { Rule } from "@scp/shared/playbook";
import { describe, expect, it } from "vitest";
import {
  applyRevision,
  readSpecialist,
  revisionOutputSchema,
  settleRules,
  specialistOutputSchema,
} from "../src/modules/articles/seo.js";
import { readReport } from "../src/modules/articles/service.js";
import { revisionObject, seoRequest, specialistObject } from "./articles-helpers.js";

const rules: Pick<Rule, "key" | "tier">[] = [
  { key: "opening", tier: "must" },
  { key: "meta", tier: "should" },
  { key: "links", tier: "nice" },
];
const draft = {
  html: "<p>Late answer here, with more words around it.</p>",
  meta: { meta_title: "", meta_description: "Old.", slug: "s", excerpt: "" },
  language: "en",
};

function run(requests: unknown[], missed: string[], answers: unknown[]) {
  const read = readSpecialist(
    specialistOutputSchema.parse(
      specialistObject({
        requests,
        rules_missed: missed.map((rule_key) => ({ rule_key, reason: "Missing." })),
      }),
    ),
    rules,
  );
  const revised = applyRevision(
    revisionOutputSchema.parse(
      revisionObject({
        edits: [],
        meta_edits: [{ field: "meta_description", value: "New.", request: 1 }],
        answers,
      }),
    ),
    read.seo,
    draft,
  );
  const settled = settleRules(read.rules, revised.seo);
  return {
    keys: read.seo.requests.map((r) => r.rule_keys),
    before: Object.fromEntries(read.rules.map((r) => [r.rule_key, r.result])),
    after: Object.fromEntries(settled.map((r) => [r.rule_key, r.result])),
  };
}
const done = (request: number) => ({ request, status: "done", note: "" });

describe("a request that serves several rules", () => {
  it("settles all of them, and leaves a rule no request names missed", () => {
    const r = run(
      [seoRequest({ rule_keys: ["OPENING", "meta", "meta", "unknown"] })],
      ["opening", "meta", "links"],
      [done(1)],
    );
    expect(r.keys).toEqual([["opening", "meta"]]);
    expect(r.before).toEqual({ opening: "missed", meta: "missed", links: "missed" });
    expect(r.after).toEqual({ opening: "met", meta: "met", links: "missed" });
  });

  it("leaves a rule missed while another request that names it is open", () => {
    const r = run(
      [seoRequest({ rule_keys: ["opening", "meta"] }), seoRequest({ rule_keys: ["meta"] })],
      [],
      [done(1), { request: 2, status: "declined", note: "No." }],
    );
    expect(r.after).toEqual({ opening: "met", meta: "missed", links: "met" });
  });
});

describe("stored reports", () => {
  it("reads the single rule_key of older ones as a list", () => {
    const { rule_keys: _new, ...old } = seoRequest();
    const keys = (request: object) =>
      readReport({ verdict: "revised", seo: { requests: [request] } })?.seo?.requests[0]?.rule_keys;
    expect(keys({ ...old, rule_key: "opening" })).toEqual(["opening"]);
    expect(keys({ ...old, rule_key: null })).toEqual([]);
    expect(keys({ ...old, rule_keys: ["opening", "meta"] })).toEqual(["opening", "meta"]);
  });
});
