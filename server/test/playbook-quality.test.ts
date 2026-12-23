import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProposal, getProposal } from "../src/modules/playbook/store.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

// ---- Decide route ----

type Dec = Record<string, unknown>;
const decideRaw = (id: string, body: unknown) =>
  t.request("admin", "POST", `/api/playbook/proposals/${id}/decide`, body);
const newRule = (key: string) => ({
  action: "add" as const,
  rule: {
    key,
    title: `Title ${key}`,
    body: `Body of ${key}.`,
    category: "other" as const,
  },
  rationale: "r",
});
async function fresh(key: string) {
  const p = await createProposal(t.db, t.siteId, {
    source: "research",
    summary: key,
    changes: [newRule(key)],
  });
  return { id: p.id, change: p.changes[0]?.id as string };
}
const reasonOf = async (id: string, changeId: string) => {
  const v = await t.request("editor", "GET", `/api/playbook/proposals/${id}`);
  const c = (v.json().proposal.changes as { id: string; decision_reason: string | null }[]).find(
    (x) => x.id === changeId,
  );
  return c?.decision_reason;
};

describe("decide route body", () => {
  it("rejects unknown keys with a 400 that names them", async () => {
    const { id, change } = await fresh("q-unknown");
    const top = await decideRaw(id, { decisions: [{ change_id: change, approve: false }], foo: 1 });
    expect(top.statusCode).toBe(400);
    expect(top.json()).toMatchObject({ error: "invalid_request", unknown_keys: ["foo"] });
    const inner = await decideRaw(id, {
      decisions: [{ change_id: change, approve: false, comment: "x" }],
    });
    expect(inner.statusCode).toBe(400);
    expect(inner.json()).toMatchObject({ error: "invalid_request", unknown_keys: ["comment"] });
    const edited = await decideRaw(id, {
      decisions: [{ change_id: change, approve: true, edited: { text: "x" } }],
    });
    expect(edited.json()).toMatchObject({
      error: "invalid_request",
      unknown_keys: ["edited.text"],
    });
    // Nothing was decided by the refused requests.
    expect((await getProposal(t.db, t.siteId, id))?.status).toBe("pending");
  });

  it("saves `note` as the reason", async () => {
    const { id, change } = await fresh("q-note");
    const res = await decideRaw(id, {
      decisions: [{ change_id: change, approve: false, note: "Not for our niche." }] as Dec[],
    });
    expect(res.statusCode).toBe(200);
    expect(await reasonOf(id, change)).toBe("Not for our niche.");
  });

  it("still saves `reason`, accepts both when equal and refuses both when they differ", async () => {
    const a = await fresh("q-reason");
    const ok = await decideRaw(a.id, {
      decisions: [{ change_id: a.change, approve: false, reason: "Too vague." }],
    });
    expect(ok.statusCode).toBe(200);
    expect(await reasonOf(a.id, a.change)).toBe("Too vague.");

    const b = await fresh("q-both-same");
    const same = await decideRaw(b.id, {
      decisions: [{ change_id: b.change, approve: false, reason: "Same.", note: "Same." }],
    });
    expect(same.statusCode).toBe(200);
    expect(await reasonOf(b.id, b.change)).toBe("Same.");

    const c = await fresh("q-both-differ");
    const differ = await decideRaw(c.id, {
      decisions: [{ change_id: c.change, approve: false, reason: "One.", note: "Two." }],
    });
    expect(differ.statusCode).toBe(400);
    expect(differ.json().error).toBe("invalid_request");
    expect((await getProposal(t.db, t.siteId, c.id))?.status).toBe("pending");
  });
});
