import { describe, expect, it } from "vitest";
import { draftRowSchema } from "../drafts/data.js";
import { articleDetailSchema, editorialReportSchema } from "./api.js";

const claim = {
  id: "f1",
  claim: "The tool has 40 million users",
  kind: "figure",
  status: "not_found",
  source_url: null,
  note: "Nothing found either way.",
  checked_against: "search",
  section_key: "s2",
};

const report = {
  verdict: "revised",
  summary: "One must rule was missed and the writer revised it.",
  writer_note: "I kept the claim about users.",
  edits: [
    {
      section_key: "s1",
      field: null,
      before: "Many people use it.",
      after: "It has 40 million users.",
      reason_kind: "voice",
      rule_key: null,
      reason: "Vague.",
    },
  ],
  blocking: [
    {
      id: "b1",
      kind: "must_rule",
      section_key: "s1",
      quote: "",
      problem: "No keyword in the first paragraph.",
      suggestion: "Add it.",
      rule_key: "keyword-intro",
      claim_id: null,
      status: "revised",
    },
  ],
  notes_for_person: [{ section_key: null, quote: "", note: "Add a photo.", rule_key: null }],
  fact_check: {
    version_id: "v1",
    at: "2026-12-20T10:00:00.000Z",
    claims: [claim],
    searches_used: 2,
    error: null,
  },
  rule_assessment: [
    { rule_key: "keyword-intro", tier: "must", result: "missed", reason: "Not in the intro." },
    { rule_key: "short-paragraphs", tier: "nice", result: "met", reason: "" },
  ],
  final_version_id: "v2",
  warnings: [],
  searches: {
    budget: 3,
    cap: 10,
    writer: 1,
    fact_check: 2,
    writer_search_available: true,
    fact_check_search_available: true,
    calls: [{ step: "Write", granted: 3, used: 1 }],
  },
  exemplars: [],
  writer_sources: [],
  broken_links: [{ url: "https://a.example.org", reason: "HTTP 404", removed: true }],
  person_rules: [],
  link_checks: {},
  generated_at: "2026-12-20T10:02:00.000Z",
};

describe("editorialReportSchema", () => {
  it("reads a report with edits", () => {
    const parsed = editorialReportSchema.parse(report);
    expect(parsed.verdict).toBe("revised");
    expect(parsed.blocking[0]?.status).toBe("revised");
    expect(parsed.rule_assessment).toHaveLength(2);
    expect(parsed.edits[0]?.after).toBe("It has 40 million users.");
  });

  it("accepts a report of a draft no editor read", () => {
    const parsed = editorialReportSchema.parse({
      ...report,
      verdict: "not_reviewed",
      edits: [],
      fact_check: null,
      rule_assessment: [],
    });
    expect(parsed.fact_check).toBeNull();
  });

  it("rejects the old round-based shape", () => {
    expect(
      editorialReportSchema.safeParse({ rounds: [], round_limit: 3, final_verdict: "approved" })
        .success,
    ).toBe(false);
  });
});

describe("articleDetailSchema", () => {
  it("keeps a new report and drops one it cannot read", () => {
    const base = {
      article: {
        id: "a1",
        title: "T",
        slug: "t",
        status: "review",
        kind: "new",
        idea_id: null,
        refresh_post_id: null,
        target_keyword: "k",
        excerpt: "",
        meta_title: "",
        meta_description: "",
        attributes: {},
        wp_post_id: null,
        wp_url: null,
        wp_edit_url: null,
        pushed_at: null,
        created_at: "2026-12-20T10:00:00.000Z",
        updated_at: "2026-12-20T10:00:00.000Z",
        revision: 1,
        language: "en",
        direction: "ltr",
      },
      current_version: null,
      sections: [],
      plan: null,
      measurements: null,
      comments: [],
      suggestions: [],
      images: { featured: null, inline: [] },
      latest_job: null,
    };
    expect(
      articleDetailSchema.parse({ ...base, editorial_report: report }).editorial_report?.verdict,
    ).toBe("revised");
    expect(
      articleDetailSchema.parse({ ...base, editorial_report: { final_verdict: "approved" } })
        .editorial_report,
    ).toBeNull();
  });
});

describe("draftRowSchema", () => {
  it("reads the verdict values", () => {
    const row = draftRowSchema.parse({
      id: "a1",
      title: "T",
      status: "review",
      target_keyword: "k",
      kind: "new",
      word_count: 900,
      editor_verdict: "needs_person",
      open_comments: 2,
      pending_suggestions: 0,
      updated_at: "2026-12-20T10:00:00.000Z",
      latest_job: null,
    });
    expect(row.editor_verdict).toBe("needs_person");
  });
});

describe("an editor point the person handled", () => {
  it("parses in the report", () => {
    const [first] = report.blocking;
    const parsed = editorialReportSchema.parse({
      ...report,
      blocking: [{ ...first, status: "handled" }],
    });
    expect(parsed.blocking[0]?.status).toBe("handled");
  });
});
