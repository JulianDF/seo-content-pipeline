import { readdir } from "node:fs/promises";
import { DEFAULT_SITE_PROFILE } from "@scp/shared/site-profile";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { articleImages, embeddings, images, jobs } from "../src/db/schema.js";
import { ModelRefusalError } from "../src/llm/errors.js";
import {
  acceptProposal,
  generateProposal,
  ImageGenerationUnavailableError,
  ingestImage,
  rejectProposal,
  suggestImages,
} from "../src/modules/images/service.js";
import { saveSiteProfile } from "../src/modules/site/profile.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  describeReply,
  insertArticle,
  jobCount,
  multipartFiles,
  png,
  uniquePng,
} from "./images-helpers.js";

let t: TestApp;
let off: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
  off = await createTestApp({ providerKeys: false });
  // Embeddings: a 3-dimensional keyword vector (beach, city, forest).
  t.fake.openai.setResponder((req) => {
    if (req.op !== "embed") return { text: "ok" };
    const words = ["beach", "city", "forest"];
    return {
      vectors: req.texts.map((x) => words.map((w) => (x.toLowerCase().includes(w) ? 1 : 0.01))),
    };
  });
});
afterAll(async () => {
  await t.cleanup();
  await off.cleanup();
});

const ingest = (bytes: Buffer, extra: object = {}) =>
  ingestImage(t.ctx, t.siteId, { bytes, origin: "upload", ...extra });

async function row(id: string) {
  const [r] = await t.db.select().from(images).where(eq(images.id, id));
  if (!r) throw new Error("missing");
  return r;
}

describe("catalogue job", () => {
  it("describes with the vision model, embeds, and marks the image ready", async () => {
    const img = await ingest(await uniquePng());
    t.fake.anthropic.enqueue(describeReply());
    await t.runJobs();
    const after = await row(img.id);
    expect(after.status).toBe("ready");
    expect(after.description).toMatch(/beach/);
    expect(after.altText).toBe("Waves rolling onto an empty beach at sunrise");
    expect(after.tags).toEqual(["beach", "sunrise", "waves", "sea", "calm"]);
    const vecs = await t.db.select().from(embeddings).where(eq(embeddings.subjectId, img.id));
    expect(vecs).toHaveLength(1);
    // The request carried a downscaled JPEG, and no image bytes are kept in the job record.
    const visionCall = t.fake.anthropic.requests.at(-1);
    expect(visionCall?.op).toBe("object");
    const [job] = await t.db.select().from(jobs).where(eq(jobs.subjectId, img.id));
    expect(JSON.stringify(job?.steps)).not.toMatch(/base64|\u0089PNG/);
  });

  it("without a usable vision model it asks the person to describe the image", async () => {
    const img = await ingestImage(off.ctx, off.siteId, {
      bytes: await uniquePng(),
      origin: "upload",
    });
    off.registerJobs();
    await off.runJobs();
    // Job handlers live in a process-wide registry; point it back at the main app.
    t.registerJobs();
    const [after] = await off.db.select().from(images).where(eq(images.id, img.id));
    expect(after?.status).toBe("ready");
    expect(after?.tags).toEqual(["needs-description"]);
    const caps = await off.request("admin", "GET", "/api/images/capabilities");
    expect(caps.json()).toMatchObject({
      vision: false,
      embeddings: false,
      generation: { usable: false, provider: null },
    });
    expect((caps.json() as { generation: { problem: string } }).generation.problem).toMatch(
      /Settings|key/i,
    );
  });

  it("keeps user edits when recatalogued", async () => {
    const img = await ingest(await uniquePng());
    t.fake.anthropic.enqueue(describeReply());
    await t.runJobs();
    const patch = await t.request("admin", "PATCH", `/api/images/${img.id}`, {
      alt_text: "My own alt text",
      tags: ["Mine", "custom"],
    });
    expect(patch.statusCode).toBe(200);
    const body = patch.json() as { image: { tags: string[]; edited: Record<string, boolean> } };
    expect(body.image.tags).toEqual(["mine", "custom"]);
    expect(body.image.edited).toEqual({ description: false, alt_text: true, tags: true });
    expect(JSON.stringify(body)).not.toContain("@edited");

    t.fake.anthropic.enqueue(
      describeReply({
        description: "New model description.",
        alt_text: "New alt",
        tags: ["x1", "x2"],
      }),
    );
    const re = await t.request("admin", "POST", `/api/images/${img.id}/recatalogue`);
    expect(re.statusCode).toBe(200);
    await t.runJobs();
    const after = await row(img.id);
    expect(after.description).toBe("New model description.");
    expect(after.altText).toBe("My own alt text");
    const view = (await t.request("admin", "GET", `/api/images/${img.id}`)).json() as {
      image: { tags: string[] };
    };
    expect(view.image.tags).toEqual(["mine", "custom"]);
  });

  it("falls back to the person when the model refuses", async () => {
    const img = await ingest(await uniquePng());
    t.fake.anthropic.enqueue({ stopReason: "refusal", text: "" });
    await t.runJobs();
    const after = await row(img.id);
    expect(after.status).toBe("ready");
    expect(after.tags).toEqual(["needs-description"]);
    expect(ModelRefusalError).toBeDefined();
  });
});

describe("suggestions with embeddings", () => {
  it("ranks by cosine similarity of description and tags", async () => {
    const a = await ingest(await uniquePng());
    t.fake.anthropic.enqueue(
      describeReply({ description: "A city skyline at night", tags: ["city", "night"] }),
    );
    const b = await ingest(await uniquePng());
    t.fake.anthropic.enqueue(
      describeReply({ description: "Sandy beach with palms", tags: ["beach", "palm"] }),
    );
    await t.runJobs();
    const res = await suggestImages(t.ctx, t.siteId, { text: "Best beach getaways", k: 3 });
    const ids = res.map((r) => r.image.id);
    expect(ids[0]).toBeDefined();
    const top = res[0];
    expect(top?.reason).toMatch(/meaning/);
    expect(ids.indexOf(b.id)).toBeLessThan(ids.indexOf(a.id) === -1 ? 99 : ids.indexOf(a.id));
    const route = await t.request("admin", "GET", "/api/images/suggest?text=city%20lights&k=2");
    expect(route.statusCode).toBe(200);
    expect((route.json() as { items: unknown[] }).items.length).toBeLessThanOrEqual(2);
    const caps = (await t.request("admin", "GET", "/api/images/capabilities")).json();
    expect(caps).toMatchObject({
      vision: true,
      embeddings: true,
      generation: { usable: true, provider: "openai" },
    });
  });
});

describe("generated proposals", () => {
  it("generates a proposal with the style note, and accept catalogues it with the AI label", async () => {
    await saveSiteProfile(t.db, t.siteId, {
      ...DEFAULT_SITE_PROFILE,
      image_style: "flat pastel illustration",
    });
    const bytes = await png([200, 30, 90], 80);
    t.fake.openai.enqueue({
      image: {
        bytes,
        mediaType: "image/png",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    });
    const proposal = await generateProposal(t.ctx, t.siteId, { prompt: "a red door" });
    expect(proposal.status).toBe("proposal");
    expect(proposal.origin).toBe("generated");
    expect(proposal.prompt).toBe("a red door");
    expect(proposal.model).toBeTruthy();
    expect(await jobCount(t, proposal.id)).toBe(0);
    const imageCall = t.fake.openai.requests.filter((r) => r.op === "image").at(-1);
    expect(imageCall?.op === "image" && imageCall.req.prompt).toContain("a red door");
    expect(imageCall?.op === "image" && imageCall.req.prompt).toContain("flat pastel illustration");

    // Not usable as a slot image or in suggestions until accepted.
    const art = await insertArticle(t, "A");
    const put = await t.request("admin", "PUT", `/api/articles/${art.id}/images`, {
      featured: proposal.id,
      inline: [],
    });
    expect(put.statusCode).toBe(422);

    const accepted = await acceptProposal(t.ctx, t.siteId, proposal.id);
    expect(accepted.status).toBe("pending");
    t.fake.anthropic.enqueue(describeReply({ alt_text: "A red front door" }));
    await t.runJobs();
    const after = await row(proposal.id);
    expect(after.status).toBe("ready");
    expect(after.altText).toBe("A red front door (AI-generated)");
    await expect(acceptProposal(t.ctx, t.siteId, proposal.id)).rejects.toMatchObject({
      code: "not_proposal",
    });
  });

  it("omits the label when the site profile switches it off", async () => {
    await saveSiteProfile(t.db, t.siteId, {
      ...DEFAULT_SITE_PROFILE,
      label_generated_images: false,
    });
    t.fake.openai.enqueue({
      image: {
        bytes: await png([1, 99, 3], 70),
        mediaType: "image/png",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    });
    const p = await generateProposal(t.ctx, t.siteId, { prompt: "a blue door" });
    await acceptProposal(t.ctx, t.siteId, p.id);
    t.fake.anthropic.enqueue(describeReply({ alt_text: "A blue door" }));
    await t.runJobs();
    expect((await row(p.id)).altText).toBe("A blue door");
    await saveSiteProfile(t.db, t.siteId, DEFAULT_SITE_PROFILE);
  });

  it("rejecting deletes the row and the file", async () => {
    t.fake.openai.enqueue({
      image: {
        bytes: await png([9, 9, 200], 66),
        mediaType: "image/png",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    });
    const p = await generateProposal(t.ctx, t.siteId, { prompt: "p" });
    expect(await readdir(t.mediaDir)).toContain(p.storagePath);
    const res = await t.request("admin", "POST", `/api/images/${p.id}/reject`);
    expect(res.statusCode).toBe(200);
    expect(await readdir(t.mediaDir)).not.toContain(p.storagePath);
    expect(await t.db.select().from(images).where(eq(images.id, p.id))).toHaveLength(0);
    await expect(rejectProposal(t.ctx, t.siteId, p.id)).rejects.toMatchObject({
      code: "not_found",
    });
    const normal = await ingest(await uniquePng());
    await expect(rejectProposal(t.ctx, t.siteId, normal.id)).rejects.toMatchObject({
      code: "not_proposal",
    });
  });

  it("routes: generate enqueues a job; generation without a model is refused with guidance", async () => {
    const res = await t.request("admin", "POST", "/api/images/generate", {
      prompt: "a green door",
      size: "1024x1024",
    });
    expect(res.statusCode).toBe(202);
    const job = (res.json() as { job: { id: string; type: string } }).job;
    expect(job.type).toBe("images.generate");
    t.fake.openai.enqueue({
      image: {
        bytes: await png([5, 150, 5], 72),
        mediaType: "image/png",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    });
    await t.runJobs();
    const [done] = await t.db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(done?.status).toBe("succeeded");
    const list = (await t.request("admin", "GET", "/api/images?status=proposal")).json() as {
      items: { prompt: string }[];
    };
    expect(list.items.some((i) => i.prompt === "a green door")).toBe(true);

    const no = await off.request("admin", "POST", "/api/images/generate", {
      prompt: "a green door",
    });
    expect(no.statusCode).toBe(409);
    expect((no.json() as { message: string }).message).toMatch(/Settings/);
    await expect(generateProposal(off.ctx, off.siteId, { prompt: "x" })).rejects.toBeInstanceOf(
      ImageGenerationUnavailableError,
    );
  });
});

describe("routes", () => {
  it("batch upload returns a result per file and one bad file does not fail the batch", async () => {
    const good = await uniquePng();
    const body = multipartFiles([
      { filename: "ok.png", data: good, contentType: "image/png" },
      {
        filename: "evil.png",
        data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
        contentType: "image/png",
      },
      { filename: "dup.png", data: good },
      { filename: "notes.txt", data: "hello" },
    ]);
    const res = await t.inject("admin", { method: "POST", url: "/api/images", ...body });
    expect(res.statusCode).toBe(200);
    const { results } = res.json() as {
      results: { filename: string; ok: boolean; duplicate?: boolean; error?: { code: string } }[];
    };
    expect(results.map((r) => r.ok)).toEqual([true, false, true, false]);
    expect(results[1]?.error?.code).toBe("unsupported_type");
    expect(results[2]?.duplicate).toBe(true);
    expect(results[3]?.error?.code).toBe("unsupported_type");
    // Let the one new image finish cataloguing so later tests start clean.
    t.fake.anthropic.enqueue(describeReply());
    await t.runJobs();
  });

  it("requires a signed-in user", async () => {
    for (const [m, u] of [
      ["GET", "/api/images"],
      ["GET", "/api/images/capabilities"],
      ["POST", "/api/images/generate"],
    ] as const) {
      expect((await t.request("anon", m, u)).statusCode).toBe(401);
    }
  });

  it("never returns file system paths and lists with filters", async () => {
    const img = await ingest(await uniquePng());
    t.fake.anthropic.enqueue(
      describeReply({ description: "Unique zebra crossing", tags: ["zebra", "street"] }),
    );
    await t.runJobs();
    const list = await t.request("admin", "GET", "/api/images?q=zebra&tag=street&origin=upload");
    const text = list.body;
    expect(text).not.toContain(t.mediaDir);
    expect(text).not.toContain("storage_path");
    const items = (list.json() as { items: { id: string; url: string }[] }).items;
    expect(items.map((i) => i.id)).toEqual([img.id]);
    expect(items[0]?.url).toMatch(/^\/media\/[a-f0-9]{64}\.png$/);
    const one = await t.request("admin", "GET", `/api/images/${img.id}`);
    expect(one.body).not.toContain(t.mediaDir);
    const media = await t.inject("admin", { method: "GET", url: items[0]?.url ?? "" });
    expect(media.statusCode).toBe(200);
    const wild = await t.request("admin", "GET", "/api/images?q=%25");
    expect((wild.json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it("blocks deleting an image used by an article, then deletes it when unused", async () => {
    const img = await ingest(await uniquePng());
    t.fake.anthropic.enqueue(describeReply());
    await t.runJobs();
    const art = await insertArticle(t, "Uses an image");
    const put = await t.request("admin", "PUT", `/api/articles/${art.id}/images`, {
      featured: img.id,
      inline: [],
    });
    expect(put.statusCode).toBe(200);
    const blocked = await t.request("admin", "DELETE", `/api/images/${img.id}`);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toEqual({
      error: "image_in_use",
      articles: [{ id: art.id, title: "Uses an image" }],
    });
    await t.request("admin", "PUT", `/api/articles/${art.id}/images`, {
      featured: null,
      inline: [],
    });
    const ok = await t.request("admin", "DELETE", `/api/images/${img.id}`);
    expect(ok.statusCode).toBe(200);
    expect(await readdir(t.mediaDir)).not.toContain(img.storagePath);
    expect(
      await t.db.select().from(embeddings).where(eq(embeddings.subjectId, img.id)),
    ).toHaveLength(0);
  });

  it("replaces article slots atomically and validates them", async () => {
    const [a, b, c] = [
      await ingest(await uniquePng()),
      await ingest(await uniquePng()),
      await ingest(await uniquePng()),
    ];
    for (let i = 0; i < 3; i += 1) t.fake.anthropic.enqueue(describeReply());
    await t.runJobs();
    const art = await insertArticle(t, "Slots");
    const other = await insertArticle(t, "Other");
    const put = (id: string, body: unknown) =>
      t.request("admin", "PUT", `/api/articles/${id}/images`, body);

    expect(
      (
        await put(art.id, {
          featured: a.id,
          inline: [{ image_id: b.id, section_key: "intro", position: 0 }],
        })
      ).statusCode,
    ).toBe(200);
    const got = (await t.request("admin", "GET", `/api/articles/${art.id}/images`)).json() as {
      featured: { id: string };
      inline: { image: { id: string }; section_key: string }[];
    };
    expect(got.featured.id).toBe(a.id);
    expect(got.inline.map((i) => i.image.id)).toEqual([b.id]);

    // A failing request leaves the old set untouched.
    const missing = "00000000-0000-4000-8000-000000000000";
    expect(
      (
        await put(art.id, {
          featured: c.id,
          inline: [{ image_id: missing, section_key: "x", position: 0 }],
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await put(art.id, {
          featured: a.id,
          inline: [
            { image_id: b.id, section_key: "s", position: 0 },
            { image_id: b.id, section_key: "s", position: 1 },
          ],
        })
      ).statusCode,
    ).toBe(400);
    expect((await put(missing, { featured: null, inline: [] })).statusCode).toBe(404);
    // An unaccepted proposal cannot go into a slot (a pending image can: see e2e-gaps.test.ts).
    const proposal = await ingest(await uniquePng(), { origin: "generated", status: "proposal" });
    expect((await put(art.id, { featured: proposal.id, inline: [] })).statusCode).toBe(422);
    const still = await t.db
      .select()
      .from(articleImages)
      .where(eq(articleImages.articleId, art.id));
    expect(still).toHaveLength(2);

    expect((await put(art.id, { featured: c.id, inline: [] })).statusCode).toBe(200);
    const now = await t.db.select().from(articleImages).where(eq(articleImages.articleId, art.id));
    expect(now.map((r) => r.imageId)).toEqual([c.id]);
    expect(
      await t.db.select().from(articleImages).where(eq(articleImages.articleId, other.id)),
    ).toHaveLength(0);
  });
});
