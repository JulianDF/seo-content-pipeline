import { randomUUID } from "node:crypto";
import pg from "pg";
import { createDb } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";

function testUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error("TEST_DATABASE_URL is not set. Start the test database (see CONTRIBUTING.md).");
  }
  return url;
}

/** Creates a uniquely named database, migrates it, and returns a handle plus a cleanup. */
export async function createTestDb() {
  const base = new URL(testUrl());
  const name = `scp_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();

  const url = new URL(base.toString());
  url.pathname = `/${name}`;
  const { db, pool } = createDb(url.toString());
  await runMigrations(db);

  const cleanup = async () => {
    await pool.end();
    const a = new pg.Client({ connectionString: base.toString() });
    await a.connect();
    await a.query(`drop database if exists ${name} with (force)`);
    await a.end();
  };
  return { db, pool, url: url.toString(), cleanup };
}
