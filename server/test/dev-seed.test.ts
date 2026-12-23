import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");
const base = new URL(
  process.env.TEST_DATABASE_URL ?? "postgres://scp:scp@127.0.0.1:54329/postgres",
);
const name = `scp_dev_seedtest_${randomUUID().replaceAll("-", "")}`;
let media = "";

function urlFor(db: string): string {
  const u = new URL(base.toString());
  u.pathname = `/${db}`;
  return u.toString();
}

async function admin<T>(fn: (c: pg.Client) => Promise<T>, db = "postgres"): Promise<T> {
  const c = new pg.Client({ connectionString: urlFor(db) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  media = await mkdtemp(join(tmpdir(), "scp-seedtest-"));
  await admin((c) => c.query(`create database ${name}`));
});
afterAll(async () => {
  await admin((c) => c.query(`drop database if exists ${name} with (force)`));
  await rm(media, { recursive: true, force: true });
});

const seed = () =>
  run("npx", ["tsx", "server/scripts/dev-seed.ts"], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      DATABASE_URL: urlFor(name),
      MEDIA_DIR: media,
    },
    timeout: 120_000,
  });

const counts = () =>
  admin(async (c) => {
    const q = async (t: string) =>
      Number((await c.query(`select count(*)::int as n from ${t}`)).rows[0]?.n);
    return { ideas: await q("ideas"), articles: await q("articles"), events: await q("events") };
  }, name);

describe("dev seed", () => {
  it("does nothing on a seeded database, and cleans up an unfinished seed instead of doubling it", async () => {
    await seed();
    const first = await counts();
    expect(first.articles).toBeGreaterThan(10);

    // A finished seed is left alone.
    const again = await seed();
    expect(again.stdout).toContain("already seeded");
    expect(await counts()).toEqual(first);

    // A seed that stopped part-way leaves its marker in the "seeding" state. The next run
    // removes what is there and seeds once more: the totals are the same, not twice as many.
    await admin(
      (c) =>
        c.query(`update settings set value = '{"state":"seeding"}'::jsonb where key = 'dev_seed'`),
      name,
    );
    const redo = await seed();
    expect(redo.stdout).toContain("did not finish");
    expect(await counts()).toEqual(first);
    const marker = await admin(
      async (c) => (await c.query(`select value from settings where key = 'dev_seed'`)).rows,
      name,
    );
    expect(marker).toHaveLength(1);
    expect(marker[0]?.value.state).toBe("done");
  }, 120_000);

  it("writes editorial reports in the current shape, rule tiers, and no check data", async () => {
    await seed();
    const rows = await admin(
      async (c) =>
        (
          await c.query(
            `select status, editorial_report as report from articles where status in ('review','pushed','failed')`,
          )
        ).rows,
      name,
    );
    const verdicts = new Set<string>();
    for (const r of rows) {
      expect(r.report).not.toBeNull();
      expect(r.report).not.toHaveProperty("deterministic");
      expect(r.report).not.toHaveProperty("rounds");
      expect(["approve", "revised", "needs_person", "not_reviewed"]).toContain(r.report.verdict);
      verdicts.add(r.report.verdict);
    }
    // The editor outcomes are present, and one report keeps an open problem.
    expect(verdicts.has("approve")).toBe(true);
    expect(verdicts.has("revised")).toBe(true);
    expect(verdicts.has("needs_person")).toBe(true);
    const open = rows.filter((r) =>
      r.report.blocking?.some((b: { status: string }) => b.status === "open"),
    );
    expect(open.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.report.edits?.length > 0)).toBe(true);
    const tiers = await admin(
      async (c) => (await c.query(`select distinct tier from playbook_rules`)).rows,
      name,
    );
    expect(tiers.map((x) => x.tier).sort()).toEqual(["must", "nice", "should"]);

    const rules = await admin(
      async (c) =>
        (await c.query(`select key, body, origin from playbook_rules where status = 'active'`))
          .rows,
      name,
    );
    expect(rules.length).toBeGreaterThan(20);
    const text = JSON.stringify(rows) + JSON.stringify(rules);
    expect(text).not.toContain("\u2014");
  }, 120_000);
});
