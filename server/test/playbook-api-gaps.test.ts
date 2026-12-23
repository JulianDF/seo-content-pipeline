import type { DecideResult, ProposalView } from "@scp/shared/playbook";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProposal, getActiveRules } from "../src/modules/playbook/store.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

type Dec = Record<string, unknown>;
const decide = (id: string, decisions: Dec[]) =>
  t.request("admin", "POST", `/api/playbook/proposals/${id}/decide`, { decisions });
const view = async (id: string) =>
  (await t.request("editor", "GET", `/api/playbook/proposals/${id}`)).json()
    .proposal as ProposalView;

const newRule = (key: string) => ({
  action: "add" as const,
  rule: {
    key,
    title: `Title ${key}`,
    body: `Body of ${key}.`,
    category: "other" as const,
    why: "Because.",
  },
  rationale: "r",
});

describe("decide: accept, reject, edit, partial", () => {
  it("accepts `decision: accept` with edits and rejects with a reason; both are stored", async () => {
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "two rules",
      changes: [newRule("gap-a"), newRule("gap-b")],
    });
    // Changes made in one insert can share a timestamp, so pick them by rule key, not position.
    const a = p.changes.find((c) => c.rule_key === "gap-a");
    const b = p.changes.find((c) => c.rule_key === "gap-b");
    const res = await decide(p.id, [
      {
        change_id: a?.id,
        decision: "accept",
        edited: { body: "Edited body.", set_aside_when: "Never.", title: "Edited title" },
      },
      { change_id: b?.id, decision: "reject", reason: "Too vague for us." },
    ]);
    expect(res.statusCode).toBe(200);
    const result = res.json().result as DecideResult;
    expect(result.proposal_status).toBe("applied");
    expect(result.results.map((r) => r.status)).toEqual(["applied", "declined"]);

    const rule = (await getActiveRules(t.db, t.siteId)).find((r) => r.key === "gap-a");
    expect(rule).toMatchObject({
      title: "Edited title",
      body: "Edited body.",
      set_aside_when: "Never.",
    });
    expect((await getActiveRules(t.db, t.siteId)).some((r) => r.key === "gap-b")).toBe(false);

    const v = await view(p.id);
    const va = v.changes.find((c) => c.id === a?.id);
    const vb = v.changes.find((c) => c.id === b?.id);
    expect(va).toMatchObject({
      status: "approved",
      decision_reason: null,
      edited: { body: "Edited body.", set_aside_when: "Never.", title: "Edited title" },
    });
    expect(va?.after?.body).toBe("Edited body.");
    expect(va?.evidence.edited_from).toMatchObject({ body: "Body of gap-a." });
    expect(vb).toMatchObject({
      status: "declined",
      decision_reason: "Too vague for us.",
      edited: null,
    });
  });

  it("keeps `approve` working and checks that approve and decision agree", async () => {
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "agree",
      changes: [newRule("gap-c")],
    });
    const id = p.changes[0]?.id;
    expect(
      (await decide(p.id, [{ change_id: id, approve: true, decision: "reject" }])).statusCode,
    ).toBe(400);
    expect((await decide(p.id, [{ change_id: id }])).statusCode).toBe(400);
    expect(
      (await decide(p.id, [{ change_id: id, approve: false, reason: "x".repeat(2001) }]))
        .statusCode,
    ).toBe(400);
    expect((await decide(p.id, [{ change_id: id, approve: true, reason: "no" }])).statusCode).toBe(
      400,
    );
    expect(
      (await decide(p.id, [{ change_id: id, approve: false, edited: { body: "x" } }])).statusCode,
    ).toBe(400);
    const ok = await decide(p.id, [{ change_id: id, approve: true, decision: "accept" }]);
    expect(ok.statusCode).toBe(200);
    expect((await view(p.id)).status).toBe("applied");
  });

  it("refuses edits on a retirement with edit_not_allowed and changes nothing", async () => {
    const p = await createProposal(t.db, t.siteId, {
      source: "performance",
      summary: "retire",
      changes: [{ action: "retire", key: "int-1", rationale: "r" }],
    });
    const res = await decide(p.id, [
      { change_id: p.changes[0]?.id, decision: "accept", edited: { body: "nope" } },
    ]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("edit_not_allowed");
    expect((await view(p.id)).status).toBe("pending");
    expect((await view(p.id)).changes[0]?.status).toBe("pending");
  });

  it("allows partial decisions: the rest stays pending, the proposal closes when none is left", async () => {
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "partial",
      changes: [newRule("gap-d"), newRule("gap-e"), newRule("gap-f")],
    });
    const ids = p.changes.map((c) => c.id);
    const first = await decide(p.id, [{ change_id: ids[0], approve: true }]);
    expect(first.statusCode).toBe(200);
    expect(first.json().result.proposal_status).toBe("pending");
    expect(first.json().result.version).not.toBeNull();
    let v = await view(p.id);
    expect(v.status).toBe("pending");
    expect(v.decided_at).toBeNull();
    expect(v.changes.map((c) => c.status).sort()).toEqual(["approved", "pending", "pending"]);
    const list = (
      await t.request("editor", "GET", "/api/playbook/proposals?status=pending")
    ).json();
    expect(list.proposals.some((x: { id: string }) => x.id === p.id)).toBe(true);

    // A change that is already decided cannot be decided again; duplicates are refused.
    expect((await decide(p.id, [{ change_id: ids[0], approve: false }])).statusCode).toBe(400);
    expect(
      (
        await decide(p.id, [
          { change_id: ids[1], approve: false },
          { change_id: ids[1], approve: false },
        ])
      ).statusCode,
    ).toBe(400);

    const second = await decide(p.id, [{ change_id: ids[1], decision: "reject", reason: "later" }]);
    expect(second.json().result).toMatchObject({ proposal_status: "pending", version: null });
    const last = await decide(p.id, [{ change_id: ids[2], approve: false }]);
    // One change was approved earlier, so the finished proposal counts as applied.
    expect(last.json().result.proposal_status).toBe("applied");
    v = await view(p.id);
    expect(v.status).toBe("applied");
    expect(v.decided_at).not.toBeNull();
    expect((await decide(p.id, [{ change_id: ids[2], approve: true }])).statusCode).toBe(409);
  });

  it("marks a proposal declined when every change is rejected over several calls", async () => {
    const p = await createProposal(t.db, t.siteId, {
      source: "research",
      summary: "all no",
      changes: [newRule("gap-g"), newRule("gap-h")],
    });
    const ids = p.changes.map((c) => c.id);
    expect(
      (await decide(p.id, [{ change_id: ids[0], approve: false }])).json().result.proposal_status,
    ).toBe("pending");
    expect(
      (await decide(p.id, [{ change_id: ids[1], approve: false }])).json().result.proposal_status,
    ).toBe("declined");
    expect((await view(p.id)).status).toBe("declined");
  });
});
