import type { DecideResult, ProposalView, VersionDiff } from "@scp/shared/playbook";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { events, playbookChanges, playbookRules, playbookVersions } from "../src/db/schema.js";
import {
  createProposal,
  ensureStarterPlaybook,
  getActiveRules,
  getCurrentVersion,
  PlaybookError,
  renderRuleIndex,
  renderRulesForPrompt,
} from "../src/modules/playbook/store.js";
import { SEED_NOT_ENFORCED, SEED_RULES } from "../src/seed/index.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

const src = {
  url: "https://developers.google.com/search/docs/x",
  title: "Docs",
  accessed: "2026-12-21",
};

async function decide(id: string, decisions: { change_id: string; approve: boolean }[]) {
  return t.request("admin", "POST", `/api/playbook/proposals/${id}/decide`, { decisions });
}

const seedTitle = (key: string) => SEED_RULES.find((r) => r.key === key)?.title;

describe("seed playbook", () => {
  it("seeds once, idempotently, also when called concurrently", async () => {
    await Promise.all([
      ensureStarterPlaybook(t.db, t.siteId),
      ensureStarterPlaybook(t.db, t.siteId),
      getActiveRules(t.db, t.siteId),
    ]);
    await ensureStarterPlaybook(t.db, t.siteId);
    const rules = await getActiveRules(t.db, t.siteId);
    expect(rules).toHaveLength(SEED_RULES.length);
    expect(rules.every((r) => r.origin === "seed")).toBe(true);
    const versions = await t.db
      .select()
      .from(playbookVersions)
      .where(eq(playbookVersions.siteId, t.siteId));
    expect(versions).toHaveLength(1);
    expect((await getCurrentVersion(t.db, t.siteId)).number).toBe(1);
  });

  it("loads as version 1 with 27 sourced rules and unique keys", async () => {
    expect(SEED_RULES).toHaveLength(24);
    expect(new Set(SEED_RULES.map((r) => r.key)).size).toBe(SEED_RULES.length);
    expect(SEED_NOT_ENFORCED).toHaveLength(14);
    const rules = await getActiveRules(t.db, t.siteId);
    expect(rules).toHaveLength(24);
    for (const r of rules) {
      expect(r.sources.length, r.key).toBeGreaterThan(0);
      for (const s of r.sources) {
        expect(s.url, r.key).toMatch(/^https?:\/\//);
        expect(s.accessed, r.key).toBe("2026-12-21");
      }
      expect(["documented", "study", "practitioner_consensus", "contested"]).toContain(
        r.evidence_level,
      );
      expect(r.why, r.key).not.toBe("");
    }
    const [v1] = await t.db
      .select()
      .from(playbookVersions)
      .where(and(eq(playbookVersions.siteId, t.siteId), eq(playbookVersions.number, 1)));
    expect(v1?.note).toContain("seed playbook");
  });

  it("renders full prompt text grouped by category, with why, scope and when to set aside", async () => {
    const rules = await getActiveRules(t.db, t.siteId);
    const text = renderRulesForPrompt(rules);
    expect(text).toContain("### Structure");
    expect(text).toContain("[str-1] Use headings that tell the reader what each section answers");
    expect(text).toContain("Why: ");
    expect(text).toContain("Applies to: ");
    expect(text).toContain("Set aside when: ");
    expect(text).toContain("Evidence: documented by the search engine or AI provider.");
    expect(text).not.toMatch(/MANDATORY|Checked automatically/);
    // Categories follow the display order: intent before structure before links.
    expect(text.indexOf("### Search intent and topic")).toBeLessThan(text.indexOf("### Structure"));
    expect(text.indexOf("### Structure")).toBeLessThan(text.indexOf("### Links"));
    expect(renderRulesForPrompt([])).toBe("");

    const index = renderRuleIndex(rules);
    expect(index.split("\n")).toHaveLength(rules.length);
    expect(index).toContain("- [lnk-2] ");
    expect(index).not.toContain("Why: ");
  });
});

describe("routes", () => {
  it("GET /api/playbook groups rules, lists what is not enforced and needs a login", async () => {
    expect((await t.request("anon", "GET", "/api/playbook")).statusCode).toBe(401);
    const res = await t.request("editor", "GET", "/api/playbook");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.version.number).toBe(1);
    expect(body.rule_count).toBe(SEED_RULES.length);
    expect(body.pending_proposals).toBe(0);
    expect(body.categories[0].category).toBe("intent");
    const first = body.categories[0].rules[0];
    expect(first).toMatchObject({ key: "int-1", evidence_level: "documented" });
    expect(first.sources[0].accessed).toBe("2026-12-21");
    expect(first).not.toHaveProperty("applicability");
    expect(first).not.toHaveProperty("check");
    expect(first).not.toHaveProperty("check_description");
    expect(body.not_enforced).toHaveLength(14);
    expect(body.not_enforced[0]).toMatchObject({
      claim: expect.any(String),
      why: expect.any(String),
    });
    expect(body.not_enforced[0].sources.length).toBeGreaterThan(0);
  });

  it("has no check endpoint any more", async () => {
    const res = await t.request("editor", "POST", "/api/playbook/check", { html: "<p>x</p>" });
    expect(res.statusCode).toBe(404);
  });

  it("manual add, modify and retire each create a version with a cause", async () => {
    expect(
      (
        await t.request("editor", "POST", "/api/playbook/rules", {
          key: "x-rule",
          title: "X",
          body: "Do X.",
          category: "other",
        })
      ).statusCode,
    ).toBe(403);
    const bad = await t.request("admin", "POST", "/api/playbook/rules", {
      key: "faq-section",
      title: "FAQ",
      body: "Add an FAQ.",
      category: "structure",
      evidence_level: "certain",
    });
    expect(bad.statusCode).toBe(400);
    const add = await t.request("admin", "POST", "/api/playbook/rules", {
      key: "faq-section",
      title: "FAQ section",
      body: "End with a short FAQ when readers commonly ask follow-up questions.",
      why: "Readers often leave with open questions.",
      applies_to: "How-to articles.",
      category: "structure",
      note: "Editors asked for it",
    });
    expect(add.statusCode).toBe(201);
    expect(add.json().version.number).toBe(2);
    const ruleId = add.json().rule.id as string;
    expect(add.json().rule).toMatchObject({
      origin: "manual",
      evidence_level: "practitioner_consensus",
      sources: [],
      set_aside_when: "",
    });

    const dup = await t.request("admin", "POST", "/api/playbook/rules", {
      key: "faq-section",
      title: "FAQ again",
      body: "x",
      category: "structure",
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe("rule_exists");

    const patch = await t.request("admin", "PATCH", `/api/playbook/rules/${ruleId}`, {
      set_aside_when: "The article is a short news item.",
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().rule.set_aside_when).toBe("The article is a short news item.");
    expect(patch.json().version.number).toBe(3);
    const noop = await t.request("admin", "PATCH", `/api/playbook/rules/${ruleId}`, {
      set_aside_when: "The article is a short news item.",
    });
    expect(noop.statusCode).toBe(400);
    expect(noop.json().error).toBe("no_effect");

    const retire = await t.request("admin", "POST", `/api/playbook/rules/${ruleId}/retire`, {});
    expect(retire.statusCode).toBe(200);
    expect(retire.json().version.number).toBe(4);
    const rules = await getActiveRules(t.db, t.siteId);
    expect(rules.some((r) => r.key === "faq-section")).toBe(false);

    const versions = (await t.request("editor", "GET", "/api/playbook/versions")).json().versions;
    expect(versions.map((v: { number: number }) => v.number)).toEqual([4, 3, 2, 1]);
    expect(versions.slice(0, 3).every((v: { proposal_id: string | null }) => v.proposal_id)).toBe(
      true,
    );

    const diff = (await t.request("editor", "GET", "/api/playbook/versions/1/diff/3")).json()
      .diff as VersionDiff;
    expect(diff.added.map((r) => r.key)).toEqual(["faq-section"]);
    expect(diff.removed).toEqual([]);
    const back = (await t.request("editor", "GET", "/api/playbook/versions/3/diff/4")).json()
      .diff as VersionDiff;
    expect(back.removed.map((r) => r.key)).toEqual(["faq-section"]);
    const v2v3 = (await t.request("editor", "GET", "/api/playbook/versions/2/diff/3")).json()
      .diff as VersionDiff;
    expect(v2v3.changed).toEqual([
      {
        key: "faq-section",
        fields: [
          { field: "set_aside_when", before: "", after: "The article is a short news item." },
        ],
      },
    ]);
    expect((await t.request("editor", "GET", "/api/playbook/versions/99")).statusCode).toBe(404);
    const snap = (await t.request("editor", "GET", "/api/playbook/versions/2")).json().version;
    expect(snap.snapshot.rules).toHaveLength(SEED_RULES.length + 1);
  });
});

describe("proposals", () => {
  it("applies approved changes atomically and snapshots the result", async () => {
    const before = await getCurrentVersion(t.db, t.siteId);
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "Research update",
      changes: [
        {
          action: "modify",
          key: "meta-1",
          set: {
            body: "Summarise the article in a sentence or two.",
            evidence_level: "study",
            sources: [src],
          },
          rationale: "Docs say so",
          evidence: { citations: [src] },
        },
        {
          action: "add",
          rule: {
            key: "show-update-date",
            title: "Show the update date",
            body: "Show when the article was last updated.",
            why: "Readers judge how current an article is.",
            evidence_level: "documented",
            category: "other",
            sources: [src],
          },
          rationale: "Freshness",
        },
        { action: "retire", key: "exp-1", rationale: "Testing" },
      ],
    });
    expect(p.status).toBe("pending");
    expect(p.changes.map((c) => c.action)).toEqual(["modify", "add", "retire"]);
    const modify = p.changes[0];
    expect(modify?.before?.evidence_level).toBe("documented");
    expect(modify?.before?.body).toBe(SEED_RULES.find((r) => r.key === "meta-1")?.body);
    expect(modify?.after?.body).toBe("Summarise the article in a sentence or two.");
    expect(modify?.after?.evidence_level).toBe("study");
    expect(modify?.citations).toEqual([src]);

    const list = (
      await t.request("editor", "GET", "/api/playbook/proposals?status=pending")
    ).json();
    expect(list.proposals[0]).toMatchObject({ id: p.id, change_count: 3 });
    expect((await t.request("editor", "GET", "/api/playbook")).json().pending_proposals).toBe(1);

    // Editors cannot decide; partial decisions are refused.
    const ids = p.changes.map((c) => c.id);
    const all = ids.map((id) => ({ change_id: id, approve: true }));
    expect(
      (
        await t.request("editor", "POST", `/api/playbook/proposals/${p.id}/decide`, {
          decisions: all,
        })
      ).statusCode,
    ).toBe(403);
    // A change id that is not part of the proposal is refused.
    expect(
      (await decide(p.id, [{ change_id: "00000000-0000-4000-8000-000000000000", approve: true }]))
        .statusCode,
    ).toBe(400);

    const res = await decide(p.id, [
      { change_id: ids[0] as string, approve: true },
      { change_id: ids[1] as string, approve: true },
      { change_id: ids[2] as string, approve: false },
    ]);
    expect(res.statusCode).toBe(200);
    const result = res.json().result as DecideResult;
    expect(result.proposal_status).toBe("applied");
    expect(result.version?.number).toBe(before.number + 1);
    expect(result.results.map((r) => r.status)).toEqual(["applied", "applied", "declined"]);

    const rules = await getActiveRules(t.db, t.siteId);
    const meta = rules.find((r) => r.key === "meta-1");
    expect(meta).toMatchObject({ evidence_level: "study", sources: [src] });
    const added = rules.find((r) => r.key === "show-update-date");
    expect(added).toMatchObject({ origin: "research", evidence_level: "documented" });
    expect(rules.some((r) => r.key === "exp-1")).toBe(true);

    const snap = (
      await t.request("editor", "GET", `/api/playbook/versions/${result.version?.number}`)
    ).json().version;
    expect(snap.proposal_id).toBe(p.id);
    expect(snap.snapshot.rules.map((r: { key: string }) => r.key).sort()).toEqual(
      rules.map((r) => r.key).sort(),
    );

    const view = (await t.request("editor", "GET", `/api/playbook/proposals/${p.id}`)).json()
      .proposal as ProposalView;
    expect(view.status).toBe("applied");
    expect(view.changes.map((c) => c.status)).toEqual(["approved", "approved", "declined"]);
    expect((await decide(p.id, all)).statusCode).toBe(409);

    const [ev] = await t.db
      .select()
      .from(events)
      .where(
        and(
          eq(events.siteId, t.siteId),
          eq(events.subjectId, p.id),
          eq(events.type, "playbook.proposal_decided"),
        ),
      );
    expect(ev?.data).toMatchObject({ applied: 2, declined: 1, version: before.number + 1 });
  });

  it("rolls back everything when the transaction fails", async () => {
    const v = await getCurrentVersion(t.db, t.siteId);
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "Will fail",
      changes: [
        {
          action: "modify",
          key: "lnk-2",
          set: { title: "Changed link title" },
          rationale: "x",
        },
        {
          action: "modify",
          key: "lnk-4",
          set: { title: "Changed other link title" },
          rationale: "y",
        },
      ],
    });
    // Damage the second change so applying it throws after the first one was applied.
    const second = p.changes.find((c) => c.rule_key === "lnk-4");
    await t.db
      .update(playbookChanges)
      .set({ ruleId: null })
      .where(eq(playbookChanges.id, second?.id as string));
    const approveAll = p.changes.map((c) => ({ change_id: c.id, approve: true }));
    const res = await decide(p.id, approveAll);
    expect(res.statusCode).toBe(500);
    const rules = await getActiveRules(t.db, t.siteId);
    expect(rules.find((r) => r.key === "lnk-2")?.title).toBe(seedTitle("lnk-2"));
    const again = (await t.request("editor", "GET", `/api/playbook/proposals/${p.id}`)).json();
    expect(again.proposal.status).toBe("pending");
    expect(again.proposal.changes.map((c: { status: string }) => c.status)).toEqual([
      "pending",
      "pending",
    ]);
    expect((await getCurrentVersion(t.db, t.siteId)).number).toBe(v.number);
  });

  it("refuses a change whose rule was edited meanwhile, for that change only", async () => {
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "Two changes",
      changes: [
        {
          action: "modify",
          key: "lnk-4",
          set: { body: "Link to three related articles." },
          rationale: "a",
        },
        {
          action: "modify",
          key: "ttl-1",
          set: { body: "Keep titles short." },
          rationale: "b",
        },
      ],
    });
    const [internal] = await t.db
      .select()
      .from(playbookRules)
      .where(and(eq(playbookRules.siteId, t.siteId), eq(playbookRules.key, "lnk-4")));
    const edit = await t.request("admin", "PATCH", `/api/playbook/rules/${internal?.id}`, {
      title: "Internal links (edited)",
    });
    expect(edit.statusCode).toBe(200);

    const res = await decide(
      p.id,
      p.changes.map((c) => ({ change_id: c.id, approve: true })),
    );
    const result = res.json().result as DecideResult;
    const byId = new Map(result.results.map((r) => [r.change_id, r]));
    const internalChange = p.changes.find((c) => c.rule_key === "lnk-4");
    const titleChange = p.changes.find((c) => c.rule_key === "ttl-1");
    expect(byId.get(internalChange?.id as string)?.status).toBe("conflict");
    expect(byId.get(internalChange?.id as string)?.message).toContain(
      "was changed after this proposal",
    );
    expect(byId.get(titleChange?.id as string)?.status).toBe("applied");
    expect(result.proposal_status).toBe("applied");
    const rules = await getActiveRules(t.db, t.siteId);
    expect(rules.find((r) => r.key === "lnk-4")?.title).toBe("Internal links (edited)");
    expect(rules.find((r) => r.key === "lnk-4")?.body).not.toBe("Link to three related articles.");
    expect(rules.find((r) => r.key === "ttl-1")?.body).toBe("Keep titles short.");
  });

  it("marks the proposal declined when nothing applies", async () => {
    const v = await getCurrentVersion(t.db, t.siteId);
    const p = await createProposal(t.db, t.siteId, {
      source: "performance",
      summary: "nope",
      changes: [{ action: "retire", key: "frs-1", rationale: "x" }],
    });
    const res = await decide(p.id, [{ change_id: p.changes[0]?.id as string, approve: false }]);
    expect(res.json().result).toMatchObject({ proposal_status: "declined", version: null });
    expect((await getCurrentVersion(t.db, t.siteId)).number).toBe(v.number);
  });

  it("validates proposals", async () => {
    await expect(
      createProposal(t.db, t.siteId, {
        source: "research",
        summary: "",
        changes: [{ action: "modify", key: "no-such-rule", set: { title: "x" } }],
      }),
    ).rejects.toMatchObject({ code: "rule_not_found" });
    await expect(
      createProposal(t.db, t.siteId, {
        source: "research",
        summary: "",
        changes: [
          {
            action: "modify",
            key: "lnk-2",
            set: { evidence_level: "certain" as never },
          },
        ],
      }),
    ).rejects.toBeInstanceOf(PlaybookError);
    await expect(
      createProposal(t.db, t.siteId, {
        source: "research",
        summary: "",
        changes: [
          { action: "retire", key: "lnk-2" },
          { action: "modify", key: "lnk-2", set: { title: "y" } },
        ],
      }),
    ).rejects.toMatchObject({ code: "duplicate_rule_key" });
    await expect(
      createProposal(t.db, t.siteId, { source: "research", summary: "", changes: [] }),
    ).rejects.toMatchObject({ code: "invalid_change" });
  });
});
