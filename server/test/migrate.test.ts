import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureDefaultSite } from "../src/db/ensure-site.js";
import { sites } from "../src/db/schema.js";
import { ensureStarterPlaybook } from "../src/modules/playbook/store.js";
import { createTestDb } from "./db.js";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.cleanup();
});

const TABLES = [
  "sites",
  "users",
  "sessions",
  "settings",
  "provider_credentials",
  "model_roles",
  "jobs",
  "events",
  "llm_calls",
  "documents",
  "connections",
  "schedules",
  "embeddings",
  "signal_sources",
  "signal_rows",
  "topic_clusters",
  "wp_posts",
  "ideas",
  "articles",
  "article_versions",
  "article_comments",
  "suggestions",
  "images",
  "article_images",
  "playbook_rules",
  "playbook_versions",
  "playbook_proposals",
  "playbook_changes",
  "search_metrics",
  "search_queries",
  "experiments",
  "notifications",
  "reference_texts",
];

describe("migrations", () => {
  it("creates every table", async () => {
    const r = await t.pool.query(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const names = r.rows.map((x: { table_name: string }) => x.table_name);
    for (const table of TABLES) expect(names).toContain(table);
  });

  it("gives every table except sites, users and sessions a site_id column", async () => {
    const r = await t.pool.query(
      `select table_name from information_schema.tables t where table_schema = 'public'
       and table_name not in ('sites', 'users', 'sessions', '__drizzle_migrations')
       and not exists (select 1 from information_schema.columns c where c.table_schema = 'public'
         and c.table_name = t.table_name and c.column_name = 'site_id')`,
    );
    expect(r.rows).toEqual([]);
  });

  it("adds the review-fix columns and the idempotency index", async () => {
    const cols = await t.pool.query(
      `select table_name || '.' || column_name as c, is_nullable, column_default
       from information_schema.columns where table_schema = 'public'`,
    );
    const by = new Map(cols.rows.map((r: { c: string }) => [r.c, r]));
    for (const c of [
      "articles.revision",
      "article_comments.deleted_at",
      "suggestions.job_id",
      "suggestions.instruction",
      "wp_posts.content_html",
      "images.edited_fields",
      "images.proposal_article_id",
      "images.proposal_section_key",
    ]) {
      expect(by.has(c), c).toBe(true);
    }
    expect(by.get("articles.revision")).toMatchObject({ is_nullable: "NO", column_default: "0" });
    const idx = await t.pool.query(
      "select indexdef from pg_indexes where indexname = 'suggestions_job_section_uq'",
    );
    expect(idx.rows[0]?.indexdef).toContain("UNIQUE");
  });

  it("adds the rule actor and the reference texts on an empty database", async () => {
    const cols = await t.pool.query(
      `select column_default, is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'playbook_rules' and column_name = 'acted_by'`,
    );
    expect(cols.rows[0]).toMatchObject({ is_nullable: "NO", column_default: "'writer'::text" });
    await ensureDefaultSite(t.db);
    const [site] = await t.db.select().from(sites);
    if (!site) throw new Error("no site");
    await ensureStarterPlaybook(t.db, site.id);
    const actors = await t.pool.query(
      "select acted_by, count(*)::int as n from playbook_rules group by acted_by order by acted_by",
    );
    const by = Object.fromEntries(
      actors.rows.map((r: { acted_by: string; n: number }) => [r.acted_by, r.n]),
    );
    expect(by.writer).toBeGreaterThan(0);
    expect(by.planner).toBeGreaterThan(0);
    expect(by.publisher).toBeGreaterThan(0);
    const ref = await t.pool.query(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'reference_texts'`,
    );
    expect(ref.rows.map((r: { column_name: string }) => r.column_name).sort()).toEqual(
      [
        "created_at",
        "id",
        "label",
        "note",
        "pinned",
        "site_id",
        "source_url",
        "text",
        "updated_at",
        "word_count",
      ].sort(),
    );
  });

  it("ensureDefaultSite is idempotent", async () => {
    await ensureDefaultSite(t.db);
    await ensureDefaultSite(t.db);
    const rows = await t.db.select().from(sites);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("My site");
  });
});
