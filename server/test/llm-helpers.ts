import { parseConfig } from "../src/config.js";
import type { Db } from "../src/db/client.js";
import { sites } from "../src/db/schema.js";
import { createFakeAdapter, type FakeAdapter } from "../src/llm/providers/fake.js";
import { createGoogleAdapter } from "../src/llm/providers/google.js";
import type { AdapterMap } from "../src/llm/types.js";

export const APP_SECRET = "s".repeat(40);

export function testConfig(
  dbUrl: string,
  keys: { ANTHROPIC_API_KEY?: string; OPENAI_API_KEY?: string; GOOGLE_API_KEY?: string } = {},
) {
  return parseConfig({
    DATABASE_URL: dbUrl,
    APP_SECRET,
    ADMIN_PASSWORD: "a-long-enough-password",
    LOG_LEVEL: "silent",
    ...keys,
  });
}

export async function insertSite(db: Db): Promise<string> {
  const [row] = await db.insert(sites).values({ name: "Test site" }).returning({ id: sites.id });
  if (!row) throw new Error("site insert failed");
  return row.id;
}

/** Fake text adapter under "anthropic", fake embeddings/image adapter under "openai", real Google stub. */
export function fakeAdapters(): {
  adapters: AdapterMap;
  anthropic: FakeAdapter;
  openai: FakeAdapter;
} {
  const anthropic = createFakeAdapter({
    provider: "anthropic",
    capabilities: { embeddings: false, image: false },
  });
  const openai = createFakeAdapter({ provider: "openai", maxEmbedBatch: 2 });
  return {
    adapters: { anthropic, openai, google: createGoogleAdapter() },
    anthropic,
    openai,
  };
}
