import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { articles, topicClusters } from "../src/db/schema.js";
import { createTestApp, type TestApp } from "./app.js";
import { installWeb, type Scripted, scripted, userText } from "./articles-helpers.js";
import { reset, seedIdea } from "./ideas-helpers.js";

let t: TestApp;
let s: Scripted;

beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await reset(t);
  s = scripted(t);
  installWeb();
});

async function cluster(name: string): Promise<string> {
  const [row] = await t.db
    .insert(topicClusters)
    .values({ siteId: t.siteId, name, terms: [], score: 1 } as never)
    .returning({ id: topicClusters.id });
  if (!row) throw new Error("no cluster");
  return row.id;
}

describe("cluster_id filter", () => {
  it("lists only ideas of that cluster and validates the id", async () => {
    const c1 = await cluster("Soil");
    const id1 = await seedIdea(t, { title: "In cluster" });
    await seedIdea(t, { title: "Elsewhere" });
    const { ideas } = await import("../src/db/schema.js");
    await t.db.update(ideas).set({ clusterId: c1 }).where(eq(ideas.id, id1));
    const res = await t.request("admin", "GET", `/api/ideas?cluster_id=${c1}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().ideas.map((i: { title: string }) => i.title)).toEqual(["In cluster"]);
    expect(res.json().total).toBe(1);
    const bad = await t.request("admin", "GET", "/api/ideas?cluster_id=nope");
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: "invalid_request" });
  });
});

describe("decided_by", () => {
  it("is the username of who rejected or accepted, null while open", async () => {
    const open = await seedIdea(t, { title: "Still open" });
    const toReject = await seedIdea(t, { title: "To reject" });
    const toAccept = await seedIdea(t, { title: "To accept" });
    expect(
      (await t.request("admin", "GET", `/api/ideas/${open}`)).json().idea.decided_by,
    ).toBeNull();
    const rej = await t.request("editor", "POST", `/api/ideas/${toReject}/reject`, {
      reason: "off_topic",
    });
    expect(rej.json().idea.decided_by).toBe(t.editor.username);
    expect((await t.request("admin", "POST", `/api/ideas/${toAccept}/accept`, {})).statusCode).toBe(
      200,
    );
    const list = (await t.request("admin", "GET", "/api/ideas?status=all")).json();
    const by = Object.fromEntries(
      list.ideas.map((i: { title: string; decided_by: string | null }) => [i.title, i.decided_by]),
    );
    expect(by).toEqual({
      "Still open": null,
      "To reject": t.editor.username,
      "To accept": t.admin.username,
    });
  });
});

describe("target_words and writer_notes", () => {
  it("are stored on create, shown in views, changed and cleared on edit", async () => {
    const created = await t.request("admin", "POST", "/api/ideas", {
      title: "Composting for renters",
      target_words: 900,
      writer_notes: "  Mention balcony bins.  ",
    });
    expect(created.statusCode).toBe(201);
    const idea = created.json().idea;
    expect(idea.target_words).toBe(900);
    expect(idea.writer_notes).toBe("Mention balcony bins.");
    const got = (await t.request("admin", "GET", `/api/ideas/${idea.id}`)).json().idea;
    expect(got.target_words).toBe(900);
    expect(got.writer_notes).toBe("Mention balcony bins.");

    const edited = await t.request("admin", "PATCH", `/api/ideas/${idea.id}`, {
      target_words: 1500,
    });
    expect(edited.json().idea.target_words).toBe(1500);
    expect(edited.json().idea.writer_notes).toBe("Mention balcony bins.");
    const cleared = await t.request("admin", "PATCH", `/api/ideas/${idea.id}`, {
      target_words: null,
      writer_notes: null,
    });
    expect(cleared.json().idea.target_words).toBeNull();
    expect(cleared.json().idea.writer_notes).toBeNull();

    const plain = (await t.request("admin", "POST", "/api/ideas", { title: "No extras" })).json();
    expect(plain.idea.target_words).toBeNull();
    expect(plain.idea.writer_notes).toBeNull();
  });

  it("validates range and length", async () => {
    const id = await seedIdea(t, { title: "Valid idea" });
    for (const body of [
      { title: "Valid title", target_words: 149 },
      { title: "Valid title", target_words: 8001 },
      { title: "Valid title", target_words: 900.5 },
      { title: "Valid title", target_words: "900" },
      { title: "Valid title", writer_notes: "x".repeat(2001) },
      { title: "Valid title", writer_notes: 4 },
    ]) {
      const res = await t.request("admin", "POST", "/api/ideas", body);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "invalid_request" });
    }
    const patch = await t.request("admin", "PATCH", `/api/ideas/${id}`, { target_words: 10 });
    expect(patch.statusCode).toBe(400);
    const ok = await t.request("admin", "PATCH", `/api/ideas/${id}`, { target_words: 200 });
    expect(ok.statusCode).toBe(200);
    const max = await t.request("admin", "PATCH", `/api/ideas/${id}`, {
      target_words: 5000,
      writer_notes: "x".repeat(2000),
    });
    expect(max.statusCode).toBe(200);
  });

  it("reach the article attributes and the draft prompt", async () => {
    const created = await t.request("admin", "POST", "/api/ideas", {
      title: "Composting for renters",
      target_keyword: "compost bins",
      target_words: 1200,
      writer_notes: "Always mention balcony bins.",
    });
    const id = created.json().idea.id;
    const accepted = await t.request("admin", "POST", `/api/ideas/${id}/accept`, {});
    expect(accepted.statusCode).toBe(200);
    const articleId = accepted.json().article_id;
    const [row] = await t.db.select().from(articles).where(eq(articles.id, articleId));
    expect(row?.attributes).toMatchObject({
      target_word_count: 1200,
      writer_notes: "Always mention balcony bins.",
    });
    await t.runJobs();
    const draft = userText(s.calls.draft[0] as never);
    expect(draft).toContain("## Notes from the person who requested the article");
    expect(draft).toContain("<notes>\nAlways mention balcony bins.\n</notes>");
    expect(draft).toContain(
      "Length: about 1200 words. Treat this as a budget: up to 10% over is fine, more is not.",
    );
  });

  it("leave the prompts unchanged when no notes were given", async () => {
    const created = await t.request("admin", "POST", "/api/ideas", {
      title: "Composting basics",
      target_keyword: "compost bins",
    });
    await t.request("admin", "POST", `/api/ideas/${created.json().idea.id}/accept`, {});
    await t.runJobs();
    expect(userText(s.calls.draft[0] as never)).not.toContain(
      "Notes from the person who requested",
    );
  });
});
