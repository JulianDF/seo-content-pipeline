import { pino } from "pino";
import { sites } from "../src/db/schema.js";
import { createTestDb } from "./db.js";

export const silentLog = pino({ level: "silent" });

export async function setupJobsDb() {
  const t = await createTestDb();
  const [site] = await t.db.insert(sites).values({ name: "Test site" }).returning();
  if (!site) throw new Error("site insert failed");
  return { ...t, siteId: site.id };
}

export async function until(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("condition not met in time");
}
