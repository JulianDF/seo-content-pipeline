import { join } from "node:path";
import { type Rule, ruleFieldsSchema } from "@scp/shared/playbook";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  aggregate,
  compareResults,
  EVALS_DIR,
  type EvalResult,
  loadCases,
  parseArgs,
  renderSummary,
  runEval,
} from "../scripts/eval.js";
import type { FakeReply, FakeRequest } from "../src/llm/providers/fake.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

const run = (over: Partial<Record<string, number | null>> = {}) => ({
  length_ratio: 1,
  usefulness: 4,
  accuracy: 4,
  delivers_title: 4,
  engagement: 4,
  voice: 4,
  brief_fit: 4,
  editor_soundness: 4,
  rubric_mean: 4,
  ...over,
});

describe("cases", () => {
  it("loads the six generic cases, including a right-to-left and another non-English one", async () => {
    const cases = await loadCases(join(EVALS_DIR, "cases"));
    expect(cases).toHaveLength(6);
    expect(cases.some((c) => c.language === "he")).toBe(true);
    expect(cases.filter((c) => !c.language.startsWith("en")).length).toBeGreaterThanOrEqual(2);
    for (const c of cases) {
      expect(c.sources.length).toBeGreaterThanOrEqual(3);
      expect(c.sources.length).toBeLessThanOrEqual(5);
    }
    await expect(loadCases(join(EVALS_DIR, "cases"), ["nope"])).rejects.toThrow(/Unknown case/);
  });

  it("parses arguments and rejects unknown ones", () => {
    expect(parseArgs(["--cases", "a,b", "--provider", "fake", "--reps", "1"])).toMatchObject({
      cases: ["a", "b"],
      provider: "fake",
      reps: 1,
      label: "fake",
    });
    expect(() => parseArgs(["--bogus"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["--label", "../x"])).toThrow();
  });
});

describe("scorer", () => {
  it("aggregates means and the spread between runs", () => {
    const a = aggregate([run({ accuracy: 3 }), run({ accuracy: 5 })]);
    expect(a.mean.accuracy).toBe(4);
    expect(a.spread?.accuracy).toBe(2);
    expect(aggregate([run()]).spread).toBeNull();
  });

  it("skips failed runs", () => {
    const a = aggregate([run({ voice: 5 }), { ...run({ voice: 0 }), error: "boom" }]);
    expect(a.mean.voice).toBe(5);
  });
});

function result(
  label: string,
  mean: Record<string, number>,
  spread: Record<string, number> | null,
  cases = 5,
): EvalResult {
  const m = { ...run(), ...mean };
  const s = spread
    ? {
        ...run({
          length_ratio: 0,
          usefulness: 0,
          accuracy: 0,
          delivers_title: 0,
          engagement: 0,
          voice: 0,
          brief_fit: 0,
          editor_soundness: 0,
          rubric_mean: 0,
        }),
        ...spread,
      }
    : null;
  return {
    label,
    created_at: "2026-12-20T00:00:00Z",
    provider: "fake",
    models: [],
    playbook: { source: "seed playbook", rules: 0, version: 1 },
    reps: spread ? 2 : 1,
    cases: Array.from({ length: cases }, (_, i) => ({
      id: `case-${i}`,
      language: "en",
      target_words: 600,
      runs: [],
      mean: m,
      spread: s,
    })),
    overall: { mean: m, spread: s },
    tokens: {},
  };
}

describe("compare", () => {
  it("marks differences within the spread as noise and larger ones as better or worse", () => {
    const before = result(
      "a",
      { accuracy: 3.5, brief_fit: 4, length_ratio: 0.9 },
      { accuracy: 1, brief_fit: 0.2, length_ratio: 0.05 },
    );
    const after = result(
      "b",
      { accuracy: 4, brief_fit: 3, length_ratio: 1.02 },
      { accuracy: 0.5, brief_fit: 0.2, length_ratio: 0.05 },
    );
    const rows = compareResults(before, after).filter((r) => r.scope === "overall");
    const by = Object.fromEntries(rows.map((r) => [r.metric, r]));
    expect(by.accuracy).toMatchObject({ diff: 0.5, noise: 1, verdict: "noise" });
    expect(by.brief_fit).toMatchObject({ diff: -1, verdict: "worse" });
    // Closer to the target length is better.
    expect(by.length_ratio?.verdict).toBe("better");
  });

  it("judges neither single cases nor a run over a few of them", () => {
    // Every case scored one point more with no spread at all, as two lucky runs can.
    const before = result("a", { accuracy: 4 }, { accuracy: 0 });
    const after = result("b", { accuracy: 5 }, { accuracy: 0 });
    const rows = compareResults(before, after).filter((r) => r.metric === "accuracy");
    expect(rows.find((r) => r.scope === "overall")?.verdict).toBe("better");
    expect(rows.filter((r) => r.scope !== "overall").map((r) => r.verdict)).toEqual(
      Array(5).fill("not judged"),
    );
    const few = compareResults(
      result("a", { accuracy: 4 }, { accuracy: 0 }, 4),
      result("b", { accuracy: 5 }, { accuracy: 0 }, 5),
    );
    expect(few.find((r) => r.scope === "overall" && r.metric === "accuracy")?.verdict).toBe(
      "not judged",
    );
  });

  it("says when no spread was measured", () => {
    const rows = compareResults(result("a", {}, null), result("b", { accuracy: 5 }, null));
    expect(rows.find((r) => r.metric === "accuracy")?.verdict).toBe("no spread measured");
  });
});

const evalRule = (key: string, tier: Rule["tier"]) =>
  ({
    ...ruleFieldsSchema.parse({ key, tier, category: "structure", title: key, body: "Do it." }),
  }) as unknown as Rule;

describe("runEval with the fake provider", () => {
  it("runs draft, edit and rubric per case and reports tokens and spread", async () => {
    const seen: FakeRequest[] = [];
    let rubricCalls = 0;
    const responder = (req: FakeRequest): FakeReply => {
      seen.push(req);
      if (req.op === "object" && req.req.schemaName === "article_draft") {
        const body = Array.from(
          { length: 80 },
          () => "Descale electric kettle steps are simple.",
        ).join(" ");
        return {
          text: JSON.stringify({
            meta_title: "Descale a kettle",
            meta_description: "Steps to descale an electric kettle.",
            slug: "descale-kettle",
            excerpt: "Steps.",
            html: `<p>${body} <a href="https://water-quality.example.org/hard-water">hard water</a> <a href="https://evil.example/x">other</a></p><h2>First steps</h2><p>${body}</p>`,
            sources_list: {
              heading: "Sources",
              items: [{ title: "Hard water", url: "https://water-quality.example.org/hard-water" }],
            },
            note: "The question needs a short setup first.",
          }),
        };
      }
      if (req.op === "object" && req.req.schemaName === "seo_requests") {
        return {
          text: JSON.stringify({
            assessment: "The steps come late.",
            requests: [
              {
                where: "First steps",
                problem: "The heading does not name the task.",
                change: "Name the task in the heading.",
                rule_keys: ["open-early"],
                impact: "high",
              },
            ],
            for_person: [],
            rules_missed: [{ rule_key: "small-polish", reason: "No list." }],
            rules_not_applicable: [],
          }),
        };
      }
      if (req.op === "object" && req.req.schemaName === "article_revision") {
        return {
          text: JSON.stringify({
            edits: [
              {
                section_key: "first-steps",
                find: "First steps",
                replace: "How to descale the kettle",
                request: 1,
              },
            ],
            meta_edits: [],
            answers: [{ request: 1, status: "done", note: "" }],
          }),
        };
      }
      if (req.op === "object" && req.req.schemaName === "editor_review") {
        return {
          text: JSON.stringify({
            summary: "Fine, but the opening is slow.",
            edits: [
              {
                section_key: "intro",
                find: "hard water</a>",
                replace: "hard water guide</a>",
                reason_kind: "voice",
                rule_key: null,
                reason: "Clearer link text.",
              },
              {
                section_key: "intro",
                find: "steps are simple",
                replace: "steps are easy",
                reason_kind: "rule",
                rule_key: "sources-named",
                reason: "Slow opening.",
              },
            ],
            meta_edits: [],
            claims: [
              {
                claim: "Descale every month in hard water areas.",
                section_key: "intro",
                kind: "figure",
                status: "not_found",
                source_url: null,
                checked_against: "none",
                note: "No source gives an interval.",
              },
            ],
            notes_for_person: [
              { section_key: null, quote: "", note: "A table could help.", rule_key: null },
            ],
            rules_missed: [{ rule_key: "sources-named", reason: "No source." }],
            rules_not_applicable: [],
            needs_person: null,
          }),
        };
      }
      if (req.op === "object" && req.req.schemaName === "draft_rubric") {
        rubricCalls += 1;
        const s = rubricCalls % 2 === 0 ? 5 : 3;
        return {
          text: JSON.stringify({
            usefulness: { score: 4, reason: "ok" },
            accuracy: { score: s, reason: "ok" },
            delivers_title: { score: 4, reason: "ok" },
            engagement: { score: 2, reason: "Reads like a list of findings." },
            voice: { score: 4, reason: "ok" },
            brief_fit: { score: 9, reason: "clamped" },
            reads_as_digest: true,
            editor_soundness: { score: 3, reason: "ok" },
            doubtful_claims: [],
          }),
        };
      }
      throw new Error("unexpected call");
    };
    t.fake.anthropic.setResponder(responder);
    const cases = await loadCases(join(EVALS_DIR, "cases"), ["descale-kettle"]);
    const r = await runEval(
      { ctx: t.ctx, siteId: t.siteId },
      {
        cases,
        reps: 2,
        label: "test",
        provider: "fake",
        rules: {
          source: "test rules",
          rules: [
            evalRule("open-early", "must"),
            evalRule("small-polish", "nice"),
            { ...evalRule("sources-named", "should"), category: "sourcing" },
          ],
        },
      },
    );
    expect(seen.map((x) => (x.op === "object" ? x.req.schemaName : x.op))).toEqual([
      "article_draft",
      "seo_requests",
      "article_revision",
      "editor_review",
      "draft_rubric",
      "article_draft",
      "seo_requests",
      "article_revision",
      "editor_review",
      "draft_rubric",
    ]);
    const text = (x: FakeRequest | undefined) => {
      const content = x?.op === "object" ? x.req.messages[0]?.content : undefined;
      if (typeof content === "string") return content;
      return (content ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");
    };
    const system = (x: FakeRequest | undefined) => (x?.op === "object" ? String(x.req.system) : "");
    // The writer gets the brief and no rules; they reach the SEO specialist.
    expect(text(seen[0])).toContain("Write the article.");
    expect(text(seen[0])).not.toContain("[open-early]");
    expect(text(seen[1])).toContain("[open-early] (must)");
    expect(text(seen[1])).toContain("[small-polish] (nice)");
    expect(text(seen[2])).toContain("Name the task in the heading.");
    expect(system(seen[0])).toContain("demonstrably wrong");
    // The editor gets its own rules, the background notes, measurements and the draft by section.
    expect(text(seen[3])).toContain("[sources-named] (should)");
    expect(text(seen[3])).not.toContain("[small-polish]");
    expect(text(seen[3])).toContain("How to descale the kettle");
    expect(text(seen[3])).toContain("## Pages the article cites");
    expect(text(seen[3])).toMatch(/Links not shown to work: .*https:\/\/evil\.example\/x/);
    expect(text(seen[3])).toContain("The question needs a short setup first.");
    expect(text(seen[3])).toContain('<section key="');
    // The judge sees the edited article and what the editor did, wrapped.
    expect(text(seen[4])).toContain('source="source S1"');
    expect(text(seen[4])).toContain("hard water guide</a>");
    expect(text(seen[4])).toContain("sources-named: No source.");
    expect(text(seen[4])).toContain("Descale every month in hard water areas.");
    expect(system(seen[4])).toContain("engagement");
    expect(system(seen[4])).toContain("digest");
    expect(system(seen[4])).not.toMatch(/keyword|meta description|word count|heading/i);
    expect(system(seen[4])).toContain("doubtful claims");

    const c = r.cases[0];
    expect(c?.runs).toHaveLength(2);
    expect(c?.runs[0]?.error).toBeUndefined();
    expect(c?.runs[0]?.brief_fit).toBe(5);
    expect(c?.runs[0]?.editor_soundness).toBe(3);
    expect(c?.runs[0]?.unverified_links).toBeGreaterThanOrEqual(1);
    expect(c?.runs[0]).toMatchObject({
      editor_verdict: "revised",
      editor_edits: 1,
      editor_unapplied: 1,
      editor_notes: 1,
      rules_missed: 2,
    });
    expect(c?.runs[0]?.measurements?.external_links.total).toBe(2);
    expect(c?.runs[0]?.sources_list_links).toBe(1);
    expect(c?.runs[0]?.engagement).toBe(2);
    expect(c?.runs[0]?.reads_as_digest).toBe(true);
    expect(c?.runs[0]?.fact_claims).toBe(1);
    expect(c?.runs[0]?.fact_not_found).toBe(1);
    expect(c?.mean.accuracy).toBe(4);
    expect(c?.spread?.accuracy).toBe(2);
    expect(r.tokens.writing?.calls).toBe(4);
    expect(r.tokens.editor?.calls).toBe(4);
    expect(r.tokens.review?.calls).toBe(2);
    expect(r.tokens.research).toBeUndefined();
    expect(r.playbook).toMatchObject({ source: "test rules", rules: 3 });
    const md = renderSummary(r);
    expect(md).toContain("descale-kettle");
    expect(md).toContain("edits applied 1, not applied 1");
    expect(md).toContain("rough signal");
  });
});
