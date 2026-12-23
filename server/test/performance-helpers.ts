import { generateKeyPairSync } from "node:crypto";
import { articles, searchMetrics, searchQueries, wpPosts } from "../src/db/schema.js";
import { addDays } from "../src/modules/performance/dates.js";
import type { TestApp } from "./app.js";

export const SA_EMAIL = "reader@project.iam.gserviceaccount.com";
export const PROPERTY = "sc-domain:example.test";

/** A throwaway RSA key in the shape of a service account key file. */
export function makeKeyJson(email = SA_EMAIL): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    type: "service_account",
    project_id: "demo",
    private_key_id: "kid1",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    client_email: email,
  });
}

export function utc(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export async function seedPost(
  t: TestApp,
  p: { wpId: number; title?: string; publishedDaysAgo?: number; url?: string },
): Promise<string> {
  const [row] = await t.db
    .insert(wpPosts)
    .values({
      siteId: t.siteId,
      wpId: p.wpId,
      url: p.url ?? `https://example.test/post-${p.wpId}/`,
      slug: `post-${p.wpId}`,
      title: p.title ?? `Post ${p.wpId}`,
      status: "publish",
      publishedAt: new Date(Date.now() - (p.publishedDaysAgo ?? 400) * 86_400_000),
    })
    .returning({ id: wpPosts.id });
  if (!row) throw new Error("no post");
  return row.id;
}

/** One metrics row per day from `start` for `days` days. */
export async function seedMetrics(
  t: TestApp,
  m: {
    postId: string | null;
    url: string;
    start: string;
    days: number;
    clicks: number;
    impressions: number;
    position?: number;
  },
): Promise<void> {
  const rows = Array.from({ length: m.days }, (_, i) => ({
    siteId: t.siteId,
    pageUrl: m.url,
    wpPostId: m.postId,
    date: addDays(m.start, i),
    clicks: m.clicks,
    impressions: m.impressions,
    ctr: m.impressions > 0 ? m.clicks / m.impressions : 0,
    position: m.position ?? 5,
  }));
  await t.db.insert(searchMetrics).values(rows);
}

export async function seedQuery(
  t: TestApp,
  q: {
    url: string;
    query: string;
    start: string;
    end: string;
    clicks: number;
    impressions: number;
    position: number;
  },
): Promise<void> {
  await t.db.insert(searchQueries).values({
    siteId: t.siteId,
    pageUrl: q.url,
    query: q.query,
    periodStart: q.start,
    periodEnd: q.end,
    clicks: q.clicks,
    impressions: q.impressions,
    position: q.position,
  });
}

export async function seedArticle(
  t: TestApp,
  a: {
    wpId: number;
    pushedAt: Date;
    attributes?: Record<string, unknown>;
    keyword?: string;
    kind?: "new" | "refresh";
  },
): Promise<string> {
  const [row] = await t.db
    .insert(articles)
    .values({
      siteId: t.siteId,
      title: `Article ${a.wpId}`,
      targetKeyword: a.keyword ?? "",
      status: "pushed",
      kind: a.kind ?? "new",
      wpPostId: a.wpId,
      pushedAt: a.pushedAt,
      attributes: a.attributes ?? {},
    })
    .returning({ id: articles.id });
  if (!row) throw new Error("no article");
  return row.id;
}
