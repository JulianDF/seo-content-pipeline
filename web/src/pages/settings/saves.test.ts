import { afterEach, describe, expect, it, vi } from "vitest";
import { saveWriterSettings } from "./writer.js";

afterEach(() => vi.unstubAllGlobals());

describe("saveWriterSettings", () => {
  it("applies the change to a freshly read value", async () => {
    const value = {
      default_words: 1500,
      auto_generate_images: true,
      editor_edits: false,
      searches_per_article: 1,
      seo_searches_per_article: 1,
      search_cap_per_article: 4,
      exemplar_post_ids: [] as string[],
    };
    let sent: unknown;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "PUT") sent = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ key: "writer_settings", value }), {
          headers: { "content-type": "application/json" },
        });
      }),
    );
    await saveWriterSettings({ exemplar_post_ids: ["a"] });
    expect(sent).toEqual({ value: { ...value, exemplar_post_ids: ["a"] } });
  });
});
