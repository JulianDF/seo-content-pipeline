import { eq } from "drizzle-orm";
import {
  articles,
  embeddings,
  events,
  ideas,
  jobs,
  modelRoles,
  settings,
  topicClusters,
  wpPosts,
} from "../src/db/schema.js";
import { upsertEmbeddings } from "../src/lib/embeddings.js";
import type { FakeRequest } from "../src/llm/providers/fake.js";
import type { TestApp } from "./app.js";

export type PlanItem = {
  title: string;
  angle?: string;
  keyword: string;
  cluster: string;
  secondary?: string[];
};

/** What the fake model proposes, by call. Tests set `plan.items`. */
export const plan: {
  items: PlanItem[];
  /** Decides a borderline pair in the duplicate judging call. */
  judge: (a: string, b: string) => boolean;
} = { items: [], judge: () => false };

const TOPICS = [
  "yoga",
  "running",
  "sleep",
  "nutrition",
  "meditation",
  "hydration",
  "stretching",
  "cycling",
];

/** A one-hot vector for the first topic word in the text, so equal topics are identical. */
export function topicVector(text: string): number[] {
  const lower = text.toLowerCase();
  const v = new Array<number>(TOPICS.length + 1).fill(0);
  const i = TOPICS.findIndex((w) => lower.includes(w));
  v[i < 0 ? TOPICS.length : i] = 1;
  return v;
}

function userText(r: FakeRequest): string {
  if (r.op !== "object") return "";
  const c = r.req.messages[0]?.content;
  return typeof c === "string" ? c : "";
}

export function objectRequests(t: TestApp, schemaName: string): FakeRequest[] {
  return t.fake.anthropic.requests.filter(
    (r) => r.op === "object" && r.req.schemaName === schemaName,
  );
}

export function installFakes(t: TestApp): void {
  t.fake.anthropic.setResponder((r) => {
    if (r.op !== "object") return { text: "ok" };
    const text = userText(r);
    if (r.req.schemaName === "article_ideas") {
      const names = [...text.matchAll(/^Cluster "(.*?)" \(/gm)].map((m) => m[1] ?? "");
      const items = plan.items
        .filter((i) => names.includes(i.cluster))
        .map((i) => ({
          title: i.title,
          angle: i.angle ?? "A practical guide for readers who want to start.",
          target_keyword: i.keyword,
          secondary_keywords: i.secondary ?? [],
          intent: "informational",
          cluster: i.cluster,
          rationale: `Readers search for ${i.keyword}.`,
        }));
      return { text: JSON.stringify({ ideas: items }) };
    }
    if (r.req.schemaName === "duplicate_judgement") {
      const pairs = [...text.matchAll(/^(\d+)\tA: (.*)\tB: (.*)$/gm)].map((m) => ({
        id: Number(m[1]),
        same: plan.judge(m[2] ?? "", m[3] ?? ""),
      }));
      return { text: JSON.stringify({ pairs }) };
    }
    if (r.req.schemaName === "refresh_angles") {
      const updates = [...text.matchAll(/^(\d+)\t/gm)].map((m) => ({
        id: Number(m[1]),
        angle: "Add fresh examples and correct outdated advice.",
      }));
      return { text: JSON.stringify({ updates }) };
    }
    return { text: "{}" };
  });
  t.fake.openai.setResponder((r) => {
    if (r.op !== "embed") return { text: "ok" };
    return { vectors: r.texts.map(topicVector) };
  });
}

export async function reset(t: TestApp): Promise<void> {
  for (const table of [
    articles,
    ideas,
    topicClusters,
    wpPosts,
    embeddings,
    events,
    jobs,
    modelRoles,
    settings,
  ]) {
    await t.db.delete(table).where(eq(table.siteId, t.siteId));
  }
  plan.items = [];
  plan.judge = () => false;
  t.fake.anthropic.requests.length = 0;
  t.fake.openai.requests.length = 0;
}

export async function seedCluster(
  t: TestApp,
  c: { name: string; score: number; terms: string[]; questions?: string[]; estimated?: boolean },
): Promise<string> {
  const [row] = await t.db
    .insert(topicClusters)
    .values({
      siteId: t.siteId,
      name: c.name,
      summary: `About ${c.name}`,
      score: c.score,
      terms: c.terms.map((term, i) => ({
        term,
        weight: 1 - i * 0.1,
        volume: 1000 - i * 100,
        kind: "keyword",
        source: "Audience export",
      })),
      evidence: {
        sources: [{ name: "Audience export", rows: c.terms.length }],
        total_volume: 5000,
        questions: c.questions ?? [],
        estimated: c.estimated ?? false,
        relevance: 0.9,
      },
    })
    .returning({ id: topicClusters.id });
  if (!row) throw new Error("no cluster");
  return row.id;
}

export async function seedPost(
  t: TestApp,
  p: { title: string; wpId: number; embed?: boolean; excerpt?: string },
): Promise<string> {
  const [row] = await t.db
    .insert(wpPosts)
    .values({
      siteId: t.siteId,
      wpId: p.wpId,
      url: `https://example.test/${p.wpId}`,
      slug: `post-${p.wpId}`,
      title: p.title,
      excerpt: p.excerpt ?? "",
      contentText: `${p.title} body text`,
      status: "publish",
      publishedAt: new Date(),
    })
    .returning({ id: wpPosts.id });
  if (!row) throw new Error("no post");
  if (p.embed !== false) {
    await upsertEmbeddings(t.ctx, t.siteId, [
      { subjectType: "wp_post", subjectId: row.id, text: `${p.title}\n\n${p.title} body text` },
    ]);
  }
  return row.id;
}

export async function seedIdea(
  t: TestApp,
  i: {
    title: string;
    keyword?: string;
    angle?: string;
    status?: "open" | "accepted" | "rejected" | "archived";
    decidedAt?: Date;
    rejectReason?: string;
    rejectNote?: string;
    kind?: "new" | "refresh";
    refreshPostId?: string;
    score?: number;
    siteId?: string;
  },
): Promise<string> {
  const [row] = await t.db
    .insert(ideas)
    .values({
      siteId: i.siteId ?? t.siteId,
      title: i.title,
      angle: i.angle ?? "A practical guide for readers who want to start.",
      targetKeyword: i.keyword ?? i.title.toLowerCase(),
      status: i.status ?? "open",
      decidedAt: i.decidedAt ?? null,
      rejectReason: i.rejectReason ?? null,
      rejectNote: i.rejectNote ?? null,
      kind: i.kind ?? "new",
      refreshPostId: i.refreshPostId ?? null,
      score: i.score ?? 0,
      evidence: {
        cluster: null,
        terms: [],
        questions: [],
        similar_posts: [],
        rationale: "seeded",
        estimated: false,
      },
    })
    .returning({ id: ideas.id });
  if (!row) throw new Error("no idea");
  return row.id;
}

/** Disables a model role in Settings so it counts as unusable. */
export async function disableRole(
  t: TestApp,
  role: "writing" | "embeddings" | "fast",
): Promise<void> {
  await t.db
    .insert(modelRoles)
    .values({ siteId: t.siteId, role, provider: "anthropic", model: "fake-model", enabled: false });
}

/** Enqueues `ideas.generate`, runs the queue, and returns the finished job. */
export async function generate(t: TestApp, count?: number, maxAttempts = 1) {
  const job = await t.ctx.enqueue({
    siteId: t.siteId,
    type: "ideas.generate",
    payload: count === undefined ? {} : { count },
    maxAttempts,
  });
  await t.runJobs();
  const [done] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
  if (!done) throw new Error("job vanished");
  return done;
}
