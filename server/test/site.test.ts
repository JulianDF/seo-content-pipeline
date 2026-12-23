import { DEFAULT_SITE_PROFILE, textDirection } from "@scp/shared/site-profile";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documents, events, llmCalls, signalSources } from "../src/db/schema.js";
import { setConnection, setConnectionStatus } from "../src/lib/connections.js";
import { createProposal } from "../src/modules/playbook/store.js";
import { getSiteProfile, saveSiteProfile } from "../src/modules/site/profile.js";
import { getSetting, setSetting } from "../src/settings/store.js";
import { createTestApp, multipartBody, type TestApp } from "./app.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.cleanup();
});

async function docx(text: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("textDirection", () => {
  it("returns rtl for right-to-left languages and scripts", () => {
    for (const l of ["ar", "ar-EG", "he", "fa", "ur", "ps", "yi", "ckb", "pa-Arab", "sd"]) {
      expect(textDirection(l), l).toBe("rtl");
    }
  });
  it("returns ltr otherwise, including for bad tags", () => {
    for (const l of ["en", "pt-BR", "zh-Hant-TW", "ja", "de", "uz-Cyrl", "x", ""]) {
      expect(textDirection(l), l).toBe("ltr");
    }
  });
});

describe("site profile", () => {
  it("returns defaults and requires login", async () => {
    expect((await t.request("anon", "GET", "/api/site/profile")).statusCode).toBe(401);
    const res = await t.request("editor", "GET", "/api/site/profile");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ profile: DEFAULT_SITE_PROFILE, direction: "ltr" });
  });

  const full = {
    ...DEFAULT_SITE_PROFILE,
    site_name: "Example Blog",
    site_url: "https://example.com",
    language: "he",
    audience: "Busy parents",
    topics_to_cover: ["sleep"],
    cta: { text: "Subscribe", url: "https://example.com/news" },
    seo_plugin: "yoast" as const,
    outline_review: true,
  };

  it("is admin-only to change and validates", async () => {
    expect((await t.request("editor", "PUT", "/api/site/profile", full)).statusCode).toBe(403);
    expect(
      (await t.request("admin", "PUT", "/api/site/profile", { ...full, language: "not a tag!" }))
        .statusCode,
    ).toBe(400);
    expect(
      (await t.request("admin", "PUT", "/api/site/profile", { ...full, seo_plugin: "aioseo" }))
        .statusCode,
    ).toBe(400);
    expect(
      (await t.request("admin", "PUT", "/api/site/profile", { ...full, site_url: "javascript:x" }))
        .statusCode,
    ).toBe(400);
    expect(
      (await t.request("admin", "PUT", "/api/site/profile", { site_name: "x" })).statusCode,
    ).toBe(400);
  });

  it("saves, returns direction, and keeps outline_review in its own setting", async () => {
    const put = await t.request("admin", "PUT", "/api/site/profile", full);
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ profile: full, direction: "rtl" });
    expect(await getSiteProfile(t.db, t.siteId)).toEqual(full);
    expect(await getSetting(t.db, t.siteId, "outline_review")).toEqual({ enabled: true });
    const stored = await getSetting(t.db, t.siteId, "site_profile");
    expect(stored).not.toHaveProperty("outline_review");

    // Changing the generic setting is reflected in the profile.
    await t.request("admin", "PUT", "/api/settings/outline_review", { value: { enabled: false } });
    expect((await getSiteProfile(t.db, t.siteId)).outline_review).toBe(false);

    const log = await t.db.select().from(events).where(eq(events.type, "site.profile_updated"));
    expect(log).toHaveLength(1);
  });
});

describe("site documents", () => {
  let id = "";

  it("creates from JSON (admin only) and lists without content", async () => {
    const body = { kind: "brand_brief", title: "Brief", content: "We write calmly." };
    expect((await t.request("editor", "POST", "/api/site/documents", body)).statusCode).toBe(403);
    const res = await t.request("admin", "POST", "/api/site/documents", body);
    expect(res.statusCode).toBe(201);
    id = res.json().document.id;
    expect(res.json().document).toMatchObject({
      kind: "brand_brief",
      source: "manual",
      content: "We write calmly.",
    });
    const list = await t.request("editor", "GET", "/api/site/documents");
    expect(list.json().documents).toHaveLength(1);
    expect(list.json().documents[0]).not.toHaveProperty("content");
    const one = await t.request("editor", "GET", `/api/site/documents/${id}`);
    expect(one.json().document.content).toBe("We write calmly.");
  });

  it("updates and deletes", async () => {
    const upd = await t.request("admin", "PUT", `/api/site/documents/${id}`, { title: "Brief v2" });
    expect(upd.json().document.title).toBe("Brief v2");
    expect((await t.request("admin", "PUT", `/api/site/documents/${id}`, {})).statusCode).toBe(400);
    expect(
      (await t.request("admin", "PUT", "/api/site/documents/not-a-uuid", { title: "x" }))
        .statusCode,
    ).toBe(400);
    expect((await t.request("admin", "DELETE", `/api/site/documents/${id}`)).statusCode).toBe(204);
    expect((await t.request("admin", "DELETE", `/api/site/documents/${id}`)).statusCode).toBe(404);
    expect((await t.request("admin", "GET", `/api/site/documents/${id}`)).statusCode).toBe(404);
  });

  it("rejects bad input and text over 500 KB", async () => {
    expect(
      (
        await t.request("admin", "POST", "/api/site/documents", {
          kind: "nope",
          title: "x",
          content: "y",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await t.request("admin", "POST", "/api/site/documents", {
          kind: "other",
          title: "",
          content: "y",
        })
      ).statusCode,
    ).toBe(400);
    const big = await t.request("admin", "POST", "/api/site/documents", {
      kind: "other",
      title: "big",
      content: "a".repeat(500 * 1024 + 1),
    });
    expect(big.statusCode).toBe(400);
  });

  it("converts .txt, .md and .docx uploads to text", async () => {
    const txt = multipartBody(
      { kind: "voice_profile", title: "Voice" },
      { name: "file", filename: "voice.txt", data: "\uFEFFPlain and kind." },
    );
    const a = await t.inject("admin", { method: "POST", url: "/api/site/documents", ...txt });
    expect(a.statusCode).toBe(201);
    expect(a.json().document).toMatchObject({
      source: "upload",
      filename: "voice.txt",
      content: "Plain and kind.",
      title: "Voice",
    });

    const md = multipartBody(
      { kind: "other" },
      { name: "file", filename: "notes.md", data: "# Title\n\ntext" },
    );
    const b = await t.inject("admin", { method: "POST", url: "/api/site/documents", ...md });
    expect(b.statusCode).toBe(201);
    expect(b.json().document).toMatchObject({ title: "notes.md", content: "# Title\n\ntext" });

    const word = multipartBody(
      { kind: "brand_brief" },
      { name: "file", filename: "brief.docx", data: await docx("Hello from Word") },
    );
    const c = await t.inject("admin", { method: "POST", url: "/api/site/documents", ...word });
    expect(c.statusCode).toBe(201);
    expect(c.json().document.content).toContain("Hello from Word");
  });

  it("rejects other file types, broken docx, missing fields and oversized text", async () => {
    const pdf = multipartBody({ kind: "other" }, { name: "file", filename: "a.pdf", data: "%PDF" });
    expect(
      (await t.inject("admin", { method: "POST", url: "/api/site/documents", ...pdf })).json()
        .error,
    ).toBe("unsupported_file_type");

    const broken = multipartBody(
      { kind: "other" },
      { name: "file", filename: "a.docx", data: "not a zip" },
    );
    const r = await t.inject("admin", { method: "POST", url: "/api/site/documents", ...broken });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("unreadable_document");

    const nokind = multipartBody({}, { name: "file", filename: "a.txt", data: "x" });
    expect(
      (await t.inject("admin", { method: "POST", url: "/api/site/documents", ...nokind }))
        .statusCode,
    ).toBe(400);

    const nofile = multipartBody({ kind: "other" });
    expect(
      (await t.inject("admin", { method: "POST", url: "/api/site/documents", ...nofile }))
        .statusCode,
    ).toBe(400);

    const bigText = multipartBody(
      { kind: "other" },
      { name: "file", filename: "big.txt", data: "a".repeat(500 * 1024 + 1) },
    );
    const big = await t.inject("admin", { method: "POST", url: "/api/site/documents", ...bigText });
    expect(big.statusCode).toBe(413);
    expect(big.json().error).toBe("document_too_large");
  });

  it("rejects a file over 10 MB with 413", async () => {
    const huge = multipartBody(
      { kind: "other" },
      { name: "file", filename: "h.txt", data: Buffer.alloc(10 * 1024 * 1024 + 10, 97) },
    );
    const res = await t.inject("admin", { method: "POST", url: "/api/site/documents", ...huge });
    expect(res.statusCode).toBe(413);
  });

  it("lets same-origin multipart through and blocks cross-origin multipart", async () => {
    const body = multipartBody({ kind: "other" }, { name: "file", filename: "a.txt", data: "x" });
    const same = await t.inject("admin", {
      method: "POST",
      url: "/api/site/documents",
      ...body,
      headers: {
        ...body.headers,
        origin: new URL(t.config.baseUrl).origin,
        "sec-fetch-site": "same-origin",
      },
    });
    expect(same.statusCode).toBe(201);
    const cross = await t.inject("admin", {
      method: "POST",
      url: "/api/site/documents",
      ...body,
      headers: { ...body.headers, origin: "https://evil.example" },
    });
    expect(cross.statusCode).toBe(403);
    const crossSite = await t.inject("admin", {
      method: "POST",
      url: "/api/site/documents",
      ...body,
      headers: { ...body.headers, "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.statusCode).toBe(403);
    const anon = await t.inject("anon", { method: "POST", url: "/api/site/documents", ...body });
    expect(anon.statusCode).toBe(401);
  });

  it("only touches documents of its own site", async () => {
    const rows = await t.db.select().from(documents);
    expect(rows.every((r) => r.siteId === t.siteId)).toBe(true);
  });
});

describe("setup status", () => {
  it("reports each first-run step", async () => {
    const before = await t.request("editor", "GET", "/api/site/setup-status");
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({
      profile_filled: true,
      brief_present: true,
      audience_data_present: false,
      wordpress_connected: false,
      text_model_usable: true,
      embeddings_usable: true,
      image_generation_usable: true,
      pending_playbook_proposals: 0,
    });
    const audience = (r: { json(): { steps: { key: string; hint: string | null }[] } }) =>
      r.json().steps.find((s) => s.key === "audience");
    expect(audience(before)?.hint).toBe("No audience file is imported and no seed topics are set.");

    await t.db.insert(signalSources).values({ siteId: t.siteId, name: "s", format: "csv" });
    await setConnection(t.ctx, t.siteId, "wordpress", { config: {}, secret: "x" });
    await setConnectionStatus(t.db, t.siteId, "wordpress", { ok: true });
    const after = await t.request("editor", "GET", "/api/site/setup-status");
    expect(after.json()).toMatchObject({ audience_data_present: true, wordpress_connected: true });
    expect(after.json().steps.find((s: { key: string }) => s.key === "audience").hint).toBe(
      "Using 1 imported audience file.",
    );
    expect(after.json().steps.find((s: { key: string }) => s.key === "wordpress").hint).toBe(
      "No posts synced yet.",
    );
  });

  it("counts pending playbook proposals and treats seed topics as audience data", async () => {
    await createProposal(t.db, t.siteId, {
      source: "manual",
      summary: "x",
      changes: [
        {
          action: "add",
          rule: {
            key: "setup-status-rule",
            title: "T",
            body: "B",
            category: "other",
            sources: [],
          },
          rationale: "r",
        },
      ],
    });
    const before = await getSiteProfile(t.db, t.siteId);
    await t.db.delete(signalSources).where(eq(signalSources.siteId, t.siteId));
    await saveSiteProfile(t.db, t.siteId, { ...before, seed_topics: ["composting"] });
    const res = await t.request("editor", "GET", "/api/site/setup-status");
    expect(res.json()).toMatchObject({
      pending_playbook_proposals: 1,
      audience_data_present: true,
    });
    // The hint says which source counts.
    expect(res.json().steps.find((s: { key: string }) => s.key === "audience").hint).toBe(
      "Using 1 seed topic from the site profile. No audience file is imported.",
    );
    await saveSiteProfile(t.db, t.siteId, before);
  });

  it("is false for models on a fresh site without keys", async () => {
    const bare = await createTestApp({ providerKeys: false });
    try {
      const res = await bare.request("admin", "GET", "/api/site/setup-status");
      expect(res.json()).toMatchObject({
        profile_filled: false,
        brief_present: false,
        audience_data_present: false,
        wordpress_connected: false,
        text_model_usable: false,
        embeddings_usable: false,
        image_generation_usable: false,
        pending_playbook_proposals: 0,
      });
      expect((await bare.request("anon", "GET", "/api/site/setup-status")).statusCode).toBe(401);
    } finally {
      await bare.cleanup();
    }
  });
});

describe("usage limit status", () => {
  it("reports the limit, this month's spend and unknown-cost calls", async () => {
    expect((await t.request("anon", "GET", "/api/usage/limit-status")).statusCode).toBe(401);
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: 2 });
    await t.db.insert(llmCalls).values([
      {
        siteId: t.siteId,
        role: "writing",
        provider: "anthropic",
        status: "ok",
        model: "m",
        costUsd: "2.5",
      },
      {
        siteId: t.siteId,
        role: "fast",
        provider: "anthropic",
        status: "ok",
        model: "m2",
        costUsd: null,
      },
    ]);
    const res = await t.request("editor", "GET", "/api/usage/limit-status");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ monthly_usd: 2, spent_usd: 2.5, reached: true });
    expect(res.json().unknown_cost_calls).toBeGreaterThanOrEqual(1);
    await setSetting(t.db, t.siteId, "usage_limit", { monthly_usd: null });
    const open = await t.request("editor", "GET", "/api/usage/limit-status");
    expect(open.json()).toMatchObject({ monthly_usd: null, reached: false });
    await t.db.delete(llmCalls).where(eq(llmCalls.siteId, t.siteId));
  });
});

describe("documents source", () => {
  it("marks a document as manual when it is edited", async () => {
    const [row] = await t.db
      .insert(documents)
      .values({
        siteId: t.siteId,
        kind: "voice_profile",
        title: "Voice",
        content: "generated",
        source: "generated",
      })
      .returning();
    if (!row) throw new Error("insert failed");
    const res = await t.request("admin", "PUT", `/api/site/documents/${row.id}`, {
      content: "my edit",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().document.source).toBe("manual");
  });
});

describe("zip bomb guard on docx uploads", () => {
  it("refuses a docx that declares a huge size", async () => {
    const buf = await docx("hello");
    for (let i = 0; i + 4 <= buf.length; i++) {
      if (buf.readUInt32LE(i) === 0x02014b50) buf.writeUInt32LE(40 * 1024 * 1024, i + 24);
    }
    const body = multipartBody({ kind: "other" }, { name: "file", filename: "b.docx", data: buf });
    const res = await t.inject("admin", { method: "POST", url: "/api/site/documents", ...body });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("unreadable_document");
    expect(res.json().message).toMatch(/30 MB/);
  });
});
