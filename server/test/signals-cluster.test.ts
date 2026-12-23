import { DEFAULT_SITE_PROFILE } from "@scp/shared/site-profile";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  embeddings,
  jobs,
  modelRoles,
  signalRows,
  signalSources,
  topicClusters,
} from "../src/db/schema.js";
import type { FakeRequest } from "../src/llm/providers/fake.js";
import {
  type Candidate,
  clusterByVectors,
  mergeGroupsByName,
  scoreClusters,
} from "../src/modules/signals/cluster.js";
import { activateRun } from "../src/modules/signals/job.js";
import {
  getActiveClusters,
  getAudienceContext,
  REBUILD_JOB,
  signalsStatus,
} from "../src/modules/signals/service.js";
import { saveSiteProfile } from "../src/modules/site/profile.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;

function objectRequests(name: string): FakeRequest[] {
  return t.fake.anthropic.requests.filter((r) => r.op === "object" && r.req.schemaName === name);
}

function userText(r: FakeRequest): string {
  if (r.op !== "object") return "";
  const c = r.req.messages[0]?.content;
  return typeof c === "string" ? c : "";
}

function installFakes() {
  t.fake.anthropic.setResponder((r) => {
    if (r.op !== "object") return { text: "ok" };
    const text = userText(r);
    if (r.req.schemaName === "cluster_names") {
      const clusters = [...text.matchAll(/^cluster (\d+): (.*)$/gm)].map((m) => {
        const id = Number(m[1]);
        const line = m[2] ?? "";
        const first = line.split("; ")[0] ?? "";
        return {
          id,
          name: line.includes("poker") ? "Gambling: poker" : `Topic: ${first}`,
          summary: `About ${first}`,
          relevance: line.includes("knitting") ? 0.3 : 0.9,
          avoided: line.includes("casino"),
        };
      });
      return { text: JSON.stringify({ clusters }) };
    }
    if (r.req.schemaName === "term_groups") {
      const lines = [...text.matchAll(/^(\d+)\t(.*)$/gm)];
      const by = new Map<string, number[]>();
      for (const m of lines) {
        const term = m[2] ?? "";
        const key = term.includes("yoga") ? "Yoga" : term.includes("run") ? "Running" : "Other";
        by.set(key, [...(by.get(key) ?? []), Number(m[1])]);
      }
      return {
        text: JSON.stringify({ groups: [...by.entries()].map(([name, ids]) => ({ name, ids })) }),
      };
    }
    if (r.req.schemaName === "related_searches") {
      return {
        text: JSON.stringify({
          terms: [
            { term: "yoga for beginners", kind: "keyword" },
            { term: "how to start yoga", kind: "question" },
            { term: "running tips", kind: "keyword" },
          ],
        }),
      };
    }
    return { text: "{}" };
  });
  t.fake.openai.setResponder((r) => {
    if (r.op !== "embed") return { text: "ok" };
    return {
      vectors: r.texts.map((x) =>
        x.includes("yoga")
          ? [1, 0, 0]
          : x.includes("run")
            ? [0, 1, 0]
            : x.includes("casino") || x.includes("poker")
              ? [0, 0, 1]
              : [0.5, 0.5, 0.5],
      ),
    };
  });
}

async function addSource(
  name: string,
  weight: number,
  rows: {
    term: string;
    kind?: "keyword" | "question" | "topic" | "website" | "account" | "page";
    weight: number;
    volume?: number;
    url?: string;
  }[],
) {
  const [s] = await t.db
    .insert(signalSources)
    .values({ siteId: t.siteId, name, format: "csv", weight, rowCount: rows.length })
    .returning();
  if (!s) throw new Error("no source");
  await t.db.insert(signalRows).values(
    rows.map((r) => ({
      siteId: t.siteId,
      sourceId: s.id,
      term: r.term,
      kind: r.kind ?? "keyword",
      weight: r.weight,
      volume: r.volume ?? null,
      url: r.url ?? null,
    })),
  );
  return s;
}

async function rebuild() {
  t.registerJobs();
  const job = await t.ctx.enqueue({
    siteId: t.siteId,
    type: REBUILD_JOB,
    payload: {},
    subjectType: "site",
    subjectId: t.siteId,
    dedupe: true,
  });
  await t.runJobs();
  const [row] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
  if (!row) throw new Error("no job");
  return row;
}

async function reset() {
  await t.db.delete(signalSources).where(eq(signalSources.siteId, t.siteId));
  await t.db.delete(topicClusters).where(eq(topicClusters.siteId, t.siteId));
  await t.db.delete(embeddings).where(eq(embeddings.siteId, t.siteId));
  await t.db.delete(modelRoles).where(eq(modelRoles.siteId, t.siteId));
  await t.db.delete(jobs).where(eq(jobs.siteId, t.siteId));
  t.fake.anthropic.requests.length = 0;
  t.fake.openai.requests.length = 0;
  await saveSiteProfile(t.db, t.siteId, {
    ...DEFAULT_SITE_PROFILE,
    site_name: "Calm Body",
    audience: "People starting a healthy routine",
    topics_to_cover: ["yoga", "running"],
    topics_to_avoid: ["gambling"],
  });
  installFakes();
}

const ROWS = [
  { term: "yoga poses", weight: 0.9, volume: 1000 },
  { term: "yoga for beginners", weight: 0.8, volume: 500 },
  { term: "running shoes", weight: 0.7, volume: 800 },
  { term: "running tips", weight: 0.6, volume: 200 },
  { term: "how to run faster", kind: "question" as const, weight: 0.5, volume: 100 },
  { term: "casino bonus", weight: 0.95, volume: 5000 },
];

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(reset);

describe("rebuild with embeddings", () => {
  it("clusters, names, drops avoided topics, scores and records the weights", async () => {
    await addSource("Report", 1, ROWS);
    const job = await rebuild();
    expect(job.status).toBe("succeeded");
    const result = job.result as Record<string, unknown>;
    expect(result).toMatchObject({ clusters: 2, dropped: 1, mode: "embeddings", seed_path: false });
    expect(result.weights_used).toMatchObject({ volume_present: true });
    expect(objectRequests("term_groups")).toHaveLength(0);

    const clusters = await getActiveClusters(t.db, t.siteId);
    expect(clusters.map((c) => c.name)).toEqual(["Topic: yoga poses", "Topic: running shoes"]);
    const [yoga, running] = clusters;
    expect(yoga?.score).toBeGreaterThan(running?.score ?? 1);
    expect(yoga?.score).toBeCloseTo(0.9 * (0.5 * 0.85 + 0.3 + 0.2 * (2 / 3)), 2);
    expect(running?.evidence).toMatchObject({
      sources: [{ name: "Report", rows: 3 }],
      total_volume: 1100,
      questions: ["how to run faster"],
      estimated: false,
      relevance: 0.9,
    });
    expect(running?.terms[0]).toMatchObject({
      term: "running shoes",
      kind: "keyword",
      source: "Report",
      volume: 800,
    });
    const stored = await t.db
      .select()
      .from(embeddings)
      .where(eq(embeddings.subjectType, "signal_row"));
    expect(stored).toHaveLength(6);
  });

  it("archives the previous run and activates the new one", async () => {
    const src = await addSource("Report", 1, ROWS);
    const first = await rebuild();
    const firstIds = (await getActiveClusters(t.db, t.siteId)).map((c) => c.id);
    await t.db.insert(signalRows).values({
      siteId: t.siteId,
      sourceId: src.id,
      term: "yoga mats",
      kind: "keyword",
      weight: 0.4,
    });
    const second = await rebuild();
    expect(second.id).not.toBe(first.id);
    const active = await getActiveClusters(t.db, t.siteId);
    expect(active).toHaveLength(2);
    expect(active.every((c) => c.runId === second.id)).toBe(true);
    const archived = await t.db
      .select()
      .from(topicClusters)
      .where(and(eq(topicClusters.siteId, t.siteId), eq(topicClusters.status, "archived")));
    expect(archived.map((c) => c.id).sort()).toEqual(firstIds.sort());
    // Embeddings of unchanged terms are reused: only the new row was embedded again.
    const embedCalls = t.fake.openai.requests.filter((r) => r.op === "embed" && r.texts.length > 0);
    expect(embedCalls.map((r) => (r.op === "embed" ? r.texts.length : 0))).toEqual([6, 1]);
  });

  it("drops a cluster whose name matches an avoided topic even when the model does not flag it", async () => {
    await addSource("Report", 1, [...ROWS.slice(0, 2), { term: "poker strategy", weight: 0.9 }]);
    const job = await rebuild();
    expect(job.result).toMatchObject({ clusters: 1, dropped: 1 });
    expect((await getActiveClusters(t.db, t.siteId)).map((c) => c.name)).toEqual([
      "Topic: yoga poses",
    ]);
  });

  it("multiplies the score by relevance", async () => {
    await addSource("Report", 1, [{ term: "knitting yoga", weight: 0.8 }]);
    await rebuild();
    const [c] = await getActiveClusters(t.db, t.siteId);
    expect(c?.evidence.relevance).toBe(0.3);
    expect(c?.score).toBeCloseTo(0.3 * (0.7143 * 0.8 + 0.2857 * 1), 2);
  });

  it("weights terms by their source weight and skips sources with weight 0", async () => {
    await addSource("Main", 1, [{ term: "yoga poses", weight: 0.5 }]);
    await addSource("Muted", 0, [{ term: "running shoes", weight: 1 }]);
    await rebuild();
    const clusters = await getActiveClusters(t.db, t.siteId);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.terms[0]?.weight).toBe(0.5);
  });

  it("fails with a clear error when the model returns unusable naming", async () => {
    await addSource("Report", 1, ROWS.slice(0, 2));
    t.fake.anthropic.enqueue(
      { text: JSON.stringify({ clusters: [] }) },
      { text: JSON.stringify({ clusters: [] }) },
    );
    t.registerJobs();
    await t.ctx.enqueue({ siteId: t.siteId, type: REBUILD_JOB, payload: {}, maxAttempts: 1 });
    await t.runJobs();
    const [job] = await t.db.select().from(jobs).where(eq(jobs.type, REBUILD_JOB));
    expect(job?.status).toBe("failed");
    expect(JSON.stringify(job?.error)).toContain("invalid_output");
    expect(await getActiveClusters(t.db, t.siteId)).toHaveLength(0);
  });
});

describe("rebuild without embeddings", () => {
  beforeEach(async () => {
    await t.db.insert(modelRoles).values({
      siteId: t.siteId,
      role: "embeddings",
      provider: "openai",
      model: "x",
      enabled: false,
    });
  });

  it("asks the fast model to group the terms and repairs an incomplete answer", async () => {
    await addSource("Report", 1, ROWS);
    // First grouping answer leaves most ids out: the client asks again with the problems listed.
    t.fake.anthropic.enqueue({ text: JSON.stringify({ groups: [{ name: "Yoga", ids: [0] }] }) });
    const job = await rebuild();
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ clusters: 2, dropped: 1, mode: "model" });
    expect(objectRequests("term_groups")).toHaveLength(2);
    expect(
      t.fake.openai.requests.filter((r) => r.op === "embed" && r.texts.length > 0),
    ).toHaveLength(0);
    const names = (await getActiveClusters(t.db, t.siteId)).map((c) => c.name).sort();
    expect(names).toEqual(["Topic: running shoes", "Topic: yoga poses"]);
  });

  it("fails the job when the model keeps returning an invalid grouping", async () => {
    await addSource("Report", 1, ROWS);
    const bad = { text: JSON.stringify({ groups: [{ name: "Yoga", ids: [0, 0] }] }) };
    t.fake.anthropic.enqueue(bad, bad);
    t.registerJobs();
    await t.ctx.enqueue({ siteId: t.siteId, type: REBUILD_JOB, payload: {}, maxAttempts: 1 });
    await t.runJobs();
    const [job] = await t.db.select().from(jobs).where(eq(jobs.type, REBUILD_JOB));
    expect(job?.status).toBe("failed");
  });
});

describe("rebuild from seed topics", () => {
  it("expands seed topics with the model when there are no sources", async () => {
    await saveSiteProfile(t.db, t.siteId, {
      ...DEFAULT_SITE_PROFILE,
      site_name: "Calm Body",
      audience: "Beginners",
      seed_topics: ["yoga", "running"],
    });
    const job = await rebuild();
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ seed_path: true, mode: "embeddings" });
    const used = (job.result as { weights_used: Record<string, number | boolean> }).weights_used;
    expect(used.volume_present).toBe(false);
    expect(used.volume).toBe(0);
    expect(used.source_weight).toBeCloseTo(0.5 / 0.7, 5);
    const clusters = await getActiveClusters(t.db, t.siteId);
    expect(clusters.length).toBeGreaterThan(0);
    const yoga = clusters.find((c) => c.terms.some((x) => x.term === "yoga for beginners"));
    expect(yoga?.evidence.estimated).toBe(true);
    expect(yoga?.terms.some((x) => x.source === "model")).toBe(true);
    expect(yoga?.evidence.total_volume).toBeNull();
    expect(yoga?.evidence.questions).toContain("how to start yoga");
  });

  it("creates no clusters and archives old ones when there is no input at all", async () => {
    await t.db
      .insert(topicClusters)
      .values({ siteId: t.siteId, name: "Old", status: "active", runId: t.siteId });
    const job = await rebuild();
    expect(job.result).toMatchObject({ clusters: 0, reason: "no_input" });
    expect(await getActiveClusters(t.db, t.siteId)).toHaveLength(0);
  });
});

describe("languages", () => {
  it("states the site language in the prompts and keeps Hebrew terms intact", async () => {
    await saveSiteProfile(t.db, t.siteId, {
      ...DEFAULT_SITE_PROFILE,
      language: "he",
      site_name: "גוף רגוע",
      audience: "מתחילים",
    });
    await addSource("Report", 1, [
      { term: "איך להתחיל יוגה", kind: "keyword", weight: 0.9 },
      { term: "יוגה למתחילים", weight: 0.8 },
    ]);
    await rebuild();
    const req = objectRequests("cluster_names")[0];
    expect(req?.op === "object" && req.req.system).toContain("Hebrew");
    const [c] = await getActiveClusters(t.db, t.siteId);
    expect(c?.terms.map((x) => x.term).sort()).toEqual(["איך להתחיל יוגה", "יוגה למתחילים"].sort());
  });
});

describe("activateRun", () => {
  const good = (name: string) => ({
    name,
    summary: "s",
    score: 0.5,
    terms: [],
    evidence: { sources: [], total_volume: null, questions: [], estimated: false, relevance: 1 },
  });

  it("keeps the previous clusters when activating the new run fails", async () => {
    const runA = "00000000-0000-4000-8000-0000000000a1";
    const runB = "00000000-0000-4000-8000-0000000000b2";
    await activateRun(t.db, t.siteId, runA, [good("A1"), good("A2")]);
    const broken = { ...good("B1"), name: null as unknown as string };
    await expect(activateRun(t.db, t.siteId, runB, [good("B0"), broken])).rejects.toThrow();
    const active = await getActiveClusters(t.db, t.siteId);
    expect(active.map((c) => c.name).sort()).toEqual(["A1", "A2"]);
    await activateRun(t.db, t.siteId, runB, [good("B1")]);
    expect((await getActiveClusters(t.db, t.siteId)).map((c) => c.name)).toEqual(["B1"]);
    // Running the same run again does not duplicate it.
    await activateRun(t.db, t.siteId, runB, [good("B1")]);
    expect(await getActiveClusters(t.db, t.siteId)).toHaveLength(1);
  });
});

describe("service exports", () => {
  it("returns audience context, status and ordered clusters", async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      term: `site${i}.example`,
      kind: "website" as const,
      weight: 1 - i / 100,
    }));
    await addSource("Report", 1, [
      ...many,
      { term: "@acct", kind: "account", weight: 0.5 },
      { term: "Guide", kind: "page", weight: 0.9, url: "https://example.com/guide" },
      { term: "https://example.com/other", kind: "page", weight: 0.4 },
      { term: "yoga poses", weight: 0.9, volume: 10 },
    ]);
    const ctxData = await getAudienceContext(t.db, t.siteId);
    expect(ctxData.websites).toHaveLength(20);
    expect(ctxData.websites[0]).toBe("site0.example");
    expect(ctxData.accounts).toEqual(["@acct"]);
    expect(ctxData.pages).toEqual([
      { url: "https://example.com/guide", title: "Guide" },
      { url: "https://example.com/other" },
    ]);
    expect(await signalsStatus(t.db, t.siteId)).toMatchObject({
      sources: 1,
      rows: 29,
      clusters: 0,
      lastRebuildAt: null,
    });
    await rebuild();
    const status = await signalsStatus(t.db, t.siteId);
    expect(status.clusters).toBe(1);
    expect(status.lastRebuildAt).toBeInstanceOf(Date);
    const res = await t.request("editor", "GET", "/api/signals/clusters");
    expect(res.json().clusters).toHaveLength(1);
    expect(res.json().clusters[0].evidence.estimated).toBe(false);
    const st = await t.request("editor", "GET", "/api/signals/status");
    expect(st.json()).toMatchObject({
      sources: 1,
      clusters: 1,
      can_rebuild: true,
      embeddings_available: true,
    });
  });

  it("scopes everything by site", async () => {
    const other = "11111111-1111-4111-8111-111111111111";
    expect(await getActiveClusters(t.db, other)).toEqual([]);
    expect(await signalsStatus(t.db, other)).toMatchObject({ sources: 0, rows: 0, clusters: 0 });
  });
});

describe("cluster algorithms", () => {
  it("caps the number of clusters", () => {
    const vectors = Array.from({ length: 100 }, (_, i) => {
      const v = new Array<number>(100).fill(0);
      v[i] = 1;
      return v;
    });
    const groups = clusterByVectors(vectors, 0.6, 40);
    expect(groups).toHaveLength(40);
    expect(groups.flat().sort((a, b) => a - b)).toEqual(vectors.map((_, i) => i));
  });

  it("groups similar vectors and is deterministic", () => {
    const vs = [
      [1, 0],
      [0.9, 0.1],
      [0, 1],
      [0.1, 0.9],
    ];
    expect(clusterByVectors(vs)).toEqual([
      [0, 1],
      [2, 3],
    ]);
    expect(clusterByVectors(vs)).toEqual(clusterByVectors(vs));
  });

  it("merges batch groups by similar names", () => {
    const merged = mergeGroupsByName(
      [
        { name: "Yoga for beginners", members: [0, 1] },
        { name: "yoga for beginners", members: [5] },
        { name: "Running", members: [2] },
        { name: "Beginner yoga", members: [7] },
      ],
      "en",
    );
    expect(merged.map((g) => g.members)).toEqual([[0, 1, 5], [2], [7]].map((m) => m));
    const capped = mergeGroupsByName(
      Array.from({ length: 50 }, (_, i) => ({ name: `Topic ${i}`, members: [i] })),
      "en",
      40,
    );
    expect(capped).toHaveLength(40);
  });

  it("redistributes the volume weight when no cluster has volume", () => {
    const c = (score: number, volume: number | null): Candidate => ({
      id: "x",
      subjectType: "signal_row",
      term: "t",
      kind: "keyword",
      score,
      volume,
      source: "s",
      sourceNames: ["s"],
      estimated: false,
    });
    const weights = { source_weight: 0.5, volume: 0.3, breadth: 0.2 };
    const noVol = scoreClusters([{ members: [c(0.8, null)], relevance: 1 }], weights);
    expect(noVol.used.volume).toBe(0);
    expect(noVol.used.source_weight + noVol.used.breadth).toBeCloseTo(1);
    expect(noVol.scores[0]).toBeCloseTo((0.5 * 0.8 + 0.2 * 1) / 0.7, 3);
    const withVol = scoreClusters([{ members: [c(0.8, 100)], relevance: 1 }], weights);
    expect(withVol.used.volume).toBeCloseTo(0.3);
  });
});
