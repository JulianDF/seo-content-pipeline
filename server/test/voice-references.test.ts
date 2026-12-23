import { MAX_REFERENCE_TEXTS } from "@scp/shared/style-guide";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { referenceTexts } from "../src/db/schema.js";
import type { RawRequest, RawResponse } from "../src/lib/fetch.js";
import { setReferenceFetchHooks } from "../src/modules/voice/references.js";
import { createTestApp, type TestApp } from "./app.js";
import { pageHtml, words } from "./articles-helpers.js";

let t: TestApp;
let fetched: string[];

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(async () => {
  await t.db.delete(referenceTexts);
  fetched = [];
  const pages: Record<string, string> = {
    "https://magazine.example.org/column": pageHtml("A column", `Column text. ${words(60)}`),
  };
  setReferenceFetchHooks({
    request: async (req: RawRequest): Promise<RawResponse> => {
      const url = req.url.toString();
      fetched.push(url);
      const body = pages[url];
      return {
        status: body ? 200 : 404,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: (async function* () {
          yield Buffer.from(body ?? "<html><body>Not found</body></html>");
        })(),
        destroy() {},
      };
    },
    resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
  });
});
afterEach(() => {
  setReferenceFetchHooks(undefined);
});

describe("reference texts", () => {
  it("adds pasted text, lists, edits and deletes it", async () => {
    const add = await t.request("admin", "POST", "/api/voice/references", {
      label: "Favourite column",
      note: "tone only",
      text: "  Short, warm sentences that talk straight to the reader.  ",
    });
    expect(add.statusCode).toBe(201);
    const ref = add.json().reference;
    expect(ref).toMatchObject({
      label: "Favourite column",
      note: "tone only",
      source_url: null,
      text: "Short, warm sentences that talk straight to the reader.",
      word_count: 9,
      pinned: true,
    });
    const list = await t.request("editor", "GET", "/api/voice/references");
    expect(list.json().references).toHaveLength(1);
    const patch = await t.request("admin", "PATCH", `/api/voice/references/${ref.id}`, {
      pinned: false,
      text: "New text here.",
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().reference).toMatchObject({ pinned: false, word_count: 3 });
    const del = await t.request("admin", "DELETE", `/api/voice/references/${ref.id}`);
    expect(del.statusCode).toBe(204);
    const gone = await t.request("admin", "DELETE", `/api/voice/references/${ref.id}`);
    expect(gone.statusCode).toBe(404);
  });

  it("fetches a URL once and keeps the page's main text", async () => {
    const add = await t.request("admin", "POST", "/api/voice/references", {
      label: "Magazine",
      url: "https://magazine.example.org/column",
    });
    expect(add.statusCode).toBe(201);
    const ref = add.json().reference;
    expect(ref.source_url).toBe("https://magazine.example.org/column");
    expect(ref.text).toContain("Column text.");
    expect(ref.text).not.toContain("Copyright");
    expect(fetched).toEqual(["https://magazine.example.org/column"]);
    await t.request("admin", "GET", "/api/voice/references");
    expect(fetched).toHaveLength(1);
  });

  it("says when the page cannot be loaded", async () => {
    const add = await t.request("admin", "POST", "/api/voice/references", {
      label: "Missing",
      url: "https://magazine.example.org/missing",
    });
    expect(add.statusCode).toBe(400);
    expect(add.json()).toMatchObject({ error: "fetch_failed" });
  });

  it("rejects bad requests and editors", async () => {
    for (const body of [
      { label: "Both", text: "x", url: "https://magazine.example.org/column" },
      { label: "Neither" },
      { label: "", text: "x" },
      { label: "Bad url", url: "ftp://magazine.example.org/x" },
    ]) {
      const r = await t.request("admin", "POST", "/api/voice/references", body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
    const editor = await t.request("editor", "POST", "/api/voice/references", {
      label: "x",
      text: "y",
    });
    expect(editor.statusCode).toBe(403);
    const empty = await t.request(
      "admin",
      "PATCH",
      "/api/voice/references/00000000-0000-4000-8000-000000000001",
      {},
    );
    expect(empty.statusCode).toBe(400);
  });

  it("keeps at most the set number per site", async () => {
    await t.db.insert(referenceTexts).values(
      Array.from({ length: MAX_REFERENCE_TEXTS }, (_, i) => ({
        siteId: t.siteId,
        label: `Text ${i}`,
        text: "x",
        wordCount: 1,
      })),
    );
    const r = await t.request("admin", "POST", "/api/voice/references", {
      label: "One more",
      text: "y",
    });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: "too_many" });
  });
});
