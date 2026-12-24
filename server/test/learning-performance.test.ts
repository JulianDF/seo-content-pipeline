import type { Rule } from "@scp/shared/playbook";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  articles,
  events,
  jobs,
  notifications,
  playbookChanges,
  playbookProposals,
  searchMetrics,
  wpPosts,
} from "../src/db/schema.js";
import { PERFORMANCE_JOB } from "../src/modules/learning/common.js";
import { analyzeOutcomes, lengthChange, MIN_GROUP } from "../src/modules/learning/performance.js";
import type { ArticleOutcome } from "../src/modules/performance/service.js";
import { decideProposal, getActiveRules, getProposal } from "../src/modules/playbook/store.js";
import { SEED_NOT_ENFORCED } from "../src/seed/index.js";
import { setSetting } from "../src/settings/store.js";
import { createTestApp, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(playbookChanges);
  await t.db.delete(playbookProposals);
  await t.db.delete(searchMetrics);
  await t.db.delete(articles);
  await t.db.delete(wpPosts);
  await t.db.delete(jobs);
  await t.db.delete(events);
});

/** Word counts that land in each tercile when the three bands are equally large. */
const WORDS: Record<string, number> = { short: 300, medium: 1000, long: 2000 };

function outcome(band: string, clicks: number, over: Partial<ArticleOutcome> = {}): ArticleOutcome {
  return {
    article_id: crypto.randomUUID(),
    kind: "new",
    wp_post_id: crypto.randomUUID(),
    title: "x",
    attributes: {
      cluster: null,
      word_count: (WORDS[band] ?? 0) + (Math.round(clicks) % 50),
      intent: null,
      playbook_version: 1,
      revised: false,
      sources_verified: 1,
      experiment: {},
    },
    target_keyword: "k",
    pushed_at: "2026-01-01T00:00:00Z",
    days_since_push: 120,
    first_impression_date: "2026-01-02",
    clicks_28: clicks,
    impressions_28: 1000,
    clicks_29_56: 0,
    impressions_29_56: 0,
    window_28_complete: true,
    window_29_56_complete: true,
    never_appeared: false,
    comparable: true,
    keyword_position: null,
    confidence: "high",
    ...over,
  };
}

const many = (band: string, n: number, base: number) =>
  Array.from({ length: n }, (_, i) => outcome(band, base + (i % 3)));

describe("analyzeOutcomes", () => {
  it("needs at least 8 articles per group", () => {
    const n = MIN_GROUP - 1;
    const a = analyzeOutcomes([
      ...many("long", n, 50),
      ...many("medium", n, 20),
      ...many("short", n, 5),
    ]);
    expect(a.findings).toHaveLength(0);
    expect(a.inconclusive).toBe(0);
  });

  it("reports a difference only when the interval excludes zero", () => {
    const clear = analyzeOutcomes([
      ...many("long", 8, 50),
      ...many("medium", 8, 20),
      ...many("short", 8, 5),
    ]);
    const f = clear.findings.find((x) => x.dimension === "length_band");
    expect(f?.better.value).toBe("long");
    expect(f?.low).toBeGreaterThan(0);
    // The same groups with overlapping values: no finding.
    const noisy = analyzeOutcomes([
      ...Array.from({ length: 8 }, (_, i) => outcome("long", i * 10)),
      ...Array.from({ length: 8 }, (_, i) => outcome("medium", i * 10 + 2)),
      ...Array.from({ length: 8 }, (_, i) => outcome("short", i * 10 + 5)),
    ]);
    expect(noisy.findings.filter((x) => x.dimension === "length_band")).toHaveLength(0);
    expect(noisy.inconclusive).toBeGreaterThan(0);
  });

  it("ignores articles that are not old enough to compare", () => {
    const a = analyzeOutcomes([
      ...many("long", 8, 50).map((o) => ({ ...o, comparable: false })),
      ...many("medium", 8, 20),
      ...many("short", 8, 5),
    ]);
    expect(a.articles).toBe(16);
    // The incomplete articles (50 clicks) are not in any group.
    expect(a.groups.length_band.every((g) => g.median_clicks < 50)).toBe(true);
  });

  it("compares only new articles, not refreshes of old posts", () => {
    const group = () => [...many("long", 8, 50), ...many("medium", 8, 20), ...many("short", 8, 5)];
    const refreshes = group().map((o) => ({
      ...o,
      kind: "refresh" as const,
    }));
    const a = analyzeOutcomes(refreshes);
    expect(a.articles).toBe(0);
    expect(a.findings).toHaveLength(0);
    const mixed = analyzeOutcomes([...refreshes, ...group()]);
    expect(mixed.articles).toBe(24);
    expect(mixed.groups.length_band.map((g) => g.n)).toEqual([8, 8, 8]);
  });

  it("widens every interval for the number of comparisons in the run", () => {
    // Three bands, one dimension: three comparisons, so each runs at 1 - 0.05 / 3.
    const a = analyzeOutcomes([
      ...many("long", 8, 50),
      ...many("medium", 8, 20),
      ...many("short", 8, 5),
    ]);
    expect(a.comparisons).toBe(3);
    expect(a.findings).toHaveLength(3);
    for (const f of a.findings) expect(f.level).toBeCloseTo(98.33, 1);
    // A second dimension adds its comparisons to the same count.
    const withIntent = analyzeOutcomes(
      [...many("long", 8, 50), ...many("medium", 8, 20), ...many("short", 8, 5)].map((o, i) => ({
        ...o,
        attributes: { ...o.attributes, intent: i % 2 === 0 ? "guide" : "list" },
      })),
    );
    expect(withIntent.comparisons).toBe(4);
  });

  it("proposes a length rule only when the winner beats every other eligible band", async () => {
    const rules = await getActiveRules(t.db, t.siteId);
    const clear = analyzeOutcomes([
      ...many("long", 8, 50),
      ...many("medium", 8, 20),
      ...many("short", 8, 5),
    ]);
    const c = lengthChange(clear, rules, []);
    expect(c.change?.action).toBe("add");
    expect(c.change?.rationale).toMatch(/3 comparisons/);
    expect(c.change?.rationale).toMatch(/98\.33% bootstrap interval/);
    // Long clearly beats short but cannot be told apart from medium: no rule change.
    const unclear = analyzeOutcomes([
      ...Array.from({ length: 8 }, (_, i) => outcome("long", 50 + i)),
      ...Array.from({ length: 8 }, (_, i) => outcome("medium", 49 + i)),
      ...many("short", 8, 5),
    ]);
    expect(
      unclear.findings.some((f) => f.better.value === "long" && f.worse.value === "short"),
    ).toBe(true);
    expect(lengthChange(unclear, rules, []).change).toBeNull();
  });

  it("proposes adding a length advice rule, with numbers, interval and confounders", async () => {
    const a = analyzeOutcomes([
      ...many("long", 8, 50),
      ...many("medium", 8, 20),
      ...many("short", 8, 5),
    ]);
    const rules = await getActiveRules(t.db, t.siteId);
    expect(rules.some((r) => r.key === "length-from-performance")).toBe(false);
    const c = lengthChange(a, rules, []);
    expect(c.change?.action).toBe("add");
    expect(c.change?.rationale).toMatch(/98\.33% bootstrap interval/);
    expect(c.change?.rationale).toMatch(/3 comparisons/);
    expect(c.change?.rationale).toMatch(/age of the articles/);
    expect(c.change?.rationale).toMatch(/groups are small/);
    if (c.change?.action === "add") {
      const rule = c.change.rule;
      expect(rule.key).toBe("length-from-performance");
      expect(rule.category).toBe("depth");
      expect(rule.evidence_level).toBe("site_data");
      expect(rule.acted_by).toBe("planner");
      // The longest third of this site's articles, in words taken from the data (not fixed).
      expect(rule.body).toMatch(
        /On this site, articles of 2,000 words or more \(the longest third/,
      );
      expect(rule.body).toMatch(/across 24 articles/);
      expect(rule.body).toMatch(/correlation from the site's own data, not a controlled test/);
      // A neutral statement, not advice.
      for (const text of [rule.title, rule.body, rule.why, rule.set_aside_when]) {
        expect(text).not.toMatch(/\b(aim|should|write|consider|must)\b/i);
      }
      // Advice, not a check: the rule has no machine check.
      expect(rule).not.toHaveProperty("check");
      expect(rule).not.toHaveProperty("applicability");
    }
  });

  const LENGTH_KEY = "length-from-performance";
  const longWins = () =>
    analyzeOutcomes([...many("long", 8, 50), ...many("medium", 8, 20), ...many("short", 8, 5)]);
  async function withRule(body: string): Promise<Rule[]> {
    const rules = await getActiveRules(t.db, t.siteId);
    const base = rules[0];
    if (!base) throw new Error("no rules");
    return [...rules, { ...base, key: LENGTH_KEY, body }];
  }

  it("modifies an existing rule only when another third of the articles wins", async () => {
    const other = await withRule("On this site, articles of the shortest third did better.");
    const c = lengthChange(longWins(), other, []);
    expect(c.change).toMatchObject({
      action: "modify",
      key: LENGTH_KEY,
      set: { body: expect.stringMatching(/2,000 words or more/), acted_by: "planner" },
    });
    // The same third with other cut points and another article count is not a new finding.
    const same = await withRule(
      "On this site, articles of 1,211 words or more (the longest third by length) had a higher median, across 37 articles.",
    );
    expect(lengthChange(longWins(), same, []).change).toBeNull();
    // A person rewrote the rule: it is left alone while a difference is there.
    const rewritten = await withRule("Our long guides do well.");
    expect(lengthChange(longWins(), rewritten, []).change).toBeNull();
  });

  it("proposes to retire the rule when the difference is gone, not when data is missing", async () => {
    const rules = await withRule("Articles of 2,000 words or more (the longest third by length).");
    const equal = analyzeOutcomes([
      ...many("long", 8, 20),
      ...many("medium", 8, 20),
      ...many("short", 8, 20),
    ]);
    expect(lengthChange(equal, rules, []).change).toMatchObject({
      action: "retire",
      key: LENGTH_KEY,
    });
    const few = analyzeOutcomes([
      ...many("long", 3, 20),
      ...many("medium", 3, 20),
      ...many("short", 3, 20),
    ]);
    expect(lengthChange(few, rules, []).change).toBeNull();
  });

  it("does not propose what the playbook lists as not enforced", async () => {
    const rules = await getActiveRules(t.db, t.siteId);
    const c = lengthChange(longWins(), rules, SEED_NOT_ENFORCED);
    expect(c).toMatchObject({
      change: null,
      reason: expect.stringContaining("Minimum or maximum word counts"),
    });
  });
});

async function runPerf() {
  await t.ctx.enqueue({
    siteId: t.siteId,
    type: PERFORMANCE_JOB,
    payload: {},
    subjectType: "site",
    subjectId: t.siteId,
    dedupe: true,
  });
  await t.runJobs();
  const [j] = await t.db.select().from(jobs).where(eq(jobs.type, PERFORMANCE_JOB));
  if (!j) throw new Error("no job");
  return j;
}

const day = (base: string, n: number) =>
  new Date(Date.parse(`${base}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function seedPushed(n: number, band: string, clicksPerDay: number, offset: number) {
  for (let i = 0; i < n; i++) {
    const wpId = offset + i;
    const url = `https://site.example.com/p-${wpId}`;
    const [post] = await t.db
      .insert(wpPosts)
      .values({
        siteId: t.siteId,
        wpId,
        url,
        slug: `p-${wpId}`,
        title: `P ${wpId}`,
        status: "publish",
        wordCount: (WORDS[band] ?? 0) + i,
      })
      .returning({ id: wpPosts.id });
    await t.db.insert(articles).values({
      siteId: t.siteId,
      title: `A ${wpId}`,
      status: "pushed",
      wpPostId: wpId,
      pushedAt: new Date("2026-03-01T00:00:00Z"),
      attributes: { playbook_version: 1 },
    });
    await t.db.insert(searchMetrics).values(
      Array.from({ length: 60 }, (_, d) => ({
        siteId: t.siteId,
        pageUrl: url,
        wpPostId: post?.id ?? null,
        date: day("2026-03-02", d),
        clicks: clicksPerDay + (i % 2),
        impressions: 100,
      })),
    );
  }
}

describe("learning.performance job", () => {
  // The seed lists word counts as not enforced; these runs are about a site that removed that.
  beforeEach(async () => {
    await setSetting(t.db, t.siteId, "playbook_not_enforced", []);
  });

  it("skips with a reason when there is no performance data", async () => {
    const j = await runPerf();
    expect(j.status).toBe("succeeded");
    expect(j.result).toMatchObject({ skipped: "no_performance_data", proposal_id: null });
  });

  it("records not enough data with the group sizes", async () => {
    await seedPushed(3, "long", 5, 100);
    const j = await runPerf();
    expect(String((j.result as { reason: string }).reason)).toMatch(/Not enough data yet/);
    expect(await t.db.select().from(playbookProposals)).toHaveLength(0);
  });

  it("creates one performance proposal when the length groups differ clearly", async () => {
    await seedPushed(8, "long", 5, 200);
    await seedPushed(8, "medium", 3, 250);
    await seedPushed(8, "short", 1, 300);
    const j = await runPerf();
    const id = (j.result as { proposal_id: string | null }).proposal_id;
    expect(id).toBeTruthy();
    const p = await getProposal(t.db, t.siteId, id as string);
    expect(p?.source).toBe("performance");
    expect(p?.changes).toHaveLength(1);
    expect(p?.changes[0]?.rationale).toMatch(/\(8 articles\)/);
    const raised = await t.db
      .select()
      .from(notifications)
      .where(eq(notifications.subjectId, id as string));
    expect(raised.map((n) => n.kind)).toEqual(["playbook_proposal_pending"]);
  });

  it("proposes to retire an accepted length rule once the difference is gone", async () => {
    await seedPushed(8, "long", 5, 200);
    await seedPushed(8, "medium", 3, 250);
    await seedPushed(8, "short", 1, 300);
    const first = await runPerf();
    const id = (first.result as { proposal_id: string }).proposal_id;
    const p = await getProposal(t.db, t.siteId, id);
    await decideProposal(
      t.db,
      t.siteId,
      id,
      (p?.changes ?? []).map((c) => ({ change_id: c.id, approve: true, reason: "" })),
      null,
    );
    await t.db.delete(jobs);
    // The same data again leads to nothing.
    expect((await runPerf()).result).toMatchObject({ proposal_id: null });

    await t.db.update(searchMetrics).set({ clicks: 3 });
    await t.db.delete(jobs);
    const later = await runPerf();
    const retire = await getProposal(
      t.db,
      t.siteId,
      (later.result as { proposal_id: string }).proposal_id,
    );
    expect(retire?.changes).toMatchObject([
      { action: "retire", rationale: expect.stringContaining("no longer finds") },
    ]);
    // Accepting it takes the rule out of the playbook (and leaves it as the other tests expect).
    await decideProposal(
      t.db,
      t.siteId,
      retire?.id ?? "",
      (retire?.changes ?? []).map((c) => ({ change_id: c.id, approve: true, reason: "" })),
      null,
    );
    const rules = await getActiveRules(t.db, t.siteId);
    expect(rules.some((r) => r.key === "length-from-performance")).toBe(false);
  });

  it("does not propose a rejected change again until the support has doubled", async () => {
    await seedPushed(8, "long", 5, 200);
    await seedPushed(8, "medium", 3, 250);
    await seedPushed(8, "short", 1, 300);
    const first = await runPerf();
    const id = (first.result as { proposal_id: string }).proposal_id;
    const p = await getProposal(t.db, t.siteId, id);
    await decideProposal(
      t.db,
      t.siteId,
      id,
      (p?.changes ?? []).map((c) => ({ change_id: c.id, approve: false, reason: "no" })),
      null,
    );
    await t.db.delete(jobs);
    const again = await runPerf();
    expect(again.result).toMatchObject({
      proposal_id: null,
      skipped_rejected: [{ action: p?.changes[0]?.action }],
    });
    expect(String((again.result as { reason: string }).reason)).toMatch(/rejected the same/);
    expect(await t.db.select().from(playbookProposals)).toHaveLength(1);

    // 24 articles were behind the rejected change; with 24 more there are 48.
    await seedPushed(8, "long", 5, 400);
    await seedPushed(8, "medium", 3, 450);
    await seedPushed(8, "short", 1, 500);
    await t.db.delete(jobs);
    const third = await runPerf();
    expect((third.result as { proposal_id: string | null }).proposal_id).toBeTruthy();
  });
});
