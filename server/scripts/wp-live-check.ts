/**
 * Live check of the WordPress client against a real local WordPress. Not part of the test suite.
 * Start the site: see src/connectors/wordpress/dev/README.md.
 * Run: WP_LIVE_APP_PASSWORD=... npx tsx server/scripts/wp-live-check.ts
 * Env: WP_LIVE_URL (default http://127.0.0.1:8089), WP_LIVE_USER (default admin),
 * WP_LIVE_APP_PASSWORD (required). Never prints the password.
 */
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { WordPressClient, WordPressError } from "../src/connectors/wordpress/client.js";
import { getSeoAdapter } from "../src/connectors/wordpress/seo.js";
import { pushMarker, replaceImageSources } from "../src/modules/wordpress/push.js";

const url = process.env.WP_LIVE_URL ?? "http://127.0.0.1:8089";
const user = process.env.WP_LIVE_USER ?? "admin";
const password = process.env.WP_LIVE_APP_PASSWORD;
if (!password) {
  console.error("WP_LIVE_APP_PASSWORD is not set.");
  process.exit(2);
}
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) {
  console.error("Refusing to run against a non-local address.");
  process.exit(2);
}

const client = new WordPressClient({ baseUrl: url, username: user, applicationPassword: password });
let failures = 0;

async function check(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    console.log(`PASS ${name}: ${await fn()}`);
  } catch (err) {
    failures += 1;
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`FAIL ${name}: ${msg.split(password as string).join("[redacted]")}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const state: { postId?: number; mediaId?: number; mediaUrl?: string } = {};

await check("testConnection", async () => {
  const r = await client.testConnection();
  assert(r.ok, `not ok: ${r.error}`);
  assert(r.seoPlugins.yoast, "yoast not detected");
  return `site="${r.siteName}" wp=${r.wpVersion ?? "unknown"} user="${r.user}" caps=${JSON.stringify(r.capabilities)} seo=${JSON.stringify(r.seoPlugins)}`;
});

await check("wrong password is a typed 401", async () => {
  const bad = new WordPressClient({
    baseUrl: url,
    username: user,
    applicationPassword: "nope nope",
  });
  try {
    await bad.getCurrentUser();
  } catch (err) {
    assert(err instanceof WordPressError && err.status === 401, "expected 401");
    assert(!err.message.includes("nope"), "password leaked");
    return `code=${err.code} message="${err.message}"`;
  }
  throw new Error("no error");
});

await check("sync listing and pagination", async () => {
  const first = await client.listPosts({ status: "publish", perPage: 2, context: "view" });
  assert(first.total >= 4, `total ${first.total}`);
  assert(first.totalPages >= 2, `pages ${first.totalPages}`);
  let n = 0;
  for await (const batch of client.iteratePosts({ status: "publish", perPage: 2 }))
    n += batch.length;
  assert(n === first.total, `walked ${n} of ${first.total}`);
  const future = await client.listPosts({
    status: "publish",
    modifiedAfter: new Date(Date.now() + 3_600_000).toISOString(),
  });
  assert(future.posts.length === 0, "modified_after returned posts");
  const beyond = await client.listPosts({ status: "publish", page: 999 });
  assert(beyond.posts.length === 0, "page past the end");
  return `total=${first.total} pages=${first.totalPages} walked=${n} cats=${(await client.listCategories()).length} tags=${(await client.listTags()).length}`;
});

await check("upload media (reuse by slug)", async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } })
    .png()
    .toBuffer();
  const slug = `scp-live-check-${randomBytes(4).toString("hex")}`;
  const media = await client.uploadMedia({
    bytes: png,
    filename: `${slug}.png`,
    mediaType: "image/png",
    altText: "A blue square",
  });
  assert(media.altText === "A blue square", "alt text not stored");
  const found = await client.findMediaBySlug(slug);
  assert(found?.id === media.id, `slug lookup gave ${found?.id} (media slug "${media.slug}")`);
  state.mediaId = media.id;
  state.mediaUrl = media.sourceUrl;
  const dl = await client.downloadMedia(media.sourceUrl);
  assert(dl.bytes.equals(png), "downloaded bytes differ");
  return `id=${media.id} slug=${media.slug}`;
});

const token = randomBytes(12).toString("hex");
const marker = pushMarker(token);

await check("create draft with image and featured media", async () => {
  const mediaId = state.mediaId as number;
  const html = replaceImageSources(
    `<p>Body</p><img src="/media/${"a".repeat(64)}.png" alt="x">`,
    new Map([[`${"a".repeat(64)}.png`, state.mediaUrl as string]]),
  );
  const post = await client.createDraft({
    title: "Live check draft",
    content: `${html}\n<!-- ${marker} -->`,
    excerpt: "An excerpt.",
    slug: "live-check-draft",
    featuredMedia: mediaId,
  });
  assert(post.status === "draft", `status ${post.status}`);
  assert(post.featuredMedia === mediaId, "featured media not set");
  assert(post.content.includes(state.mediaUrl as string), "image src not in content");
  state.postId = post.id;
  return `id=${post.id} status=${post.status}`;
});

await check("idempotent retry finds the post by marker", async () => {
  const found = await client.findPostsByMarker(marker);
  assert(found.length === 1, `found ${found.length}`);
  assert(found[0]?.id === state.postId, "different post");
  const updated = await client.updatePost(found[0].id, { title: "Live check draft (retry)" });
  assert(updated.status === "draft", "status changed");
  const again = await client.findPostsByMarker(marker);
  assert(again.length === 1, "duplicate created");
  const none = await client.findPostsByMarker(pushMarker("0".repeat(24)));
  assert(none.length === 0, "unknown marker matched");
  return "one post with the marker, update kept status draft";
});

await check("Yoast fields written and read back", async () => {
  const adapter = getSeoAdapter("yoast");
  const det = await adapter.detect(client);
  assert(det.installed && det.writable, `detect ${JSON.stringify(det)}`);
  const r = await adapter.write(client, state.postId as number, {
    title: "SEO title %%sep%% Live",
    description: "SEO meta description for the live check.",
  });
  assert(r.written, `not written: ${"reason" in r ? r.reason : ""}`);
  const post = await client.getPost(state.postId as number);
  assert(post?.meta._yoast_wpseo_title === "SEO title %%sep%% Live", "title not stored");
  assert(
    post?.meta._yoast_wpseo_metadesc === "SEO meta description for the live check.",
    "description not stored",
  );
  const none = await getSeoAdapter("none").write(client, state.postId as number, {
    title: "a",
    description: "b",
  });
  assert(!none.written, "none adapter wrote");
  return "stored and read back through core meta";
});

await check("refresh does not change the public page", async () => {
  const { posts } = await client.listPosts({
    status: "publish",
    perPage: 1,
    orderby: "id",
    order: "asc",
  });
  const target = posts[0];
  assert(target, "no published post");
  const pageUrl = target.link;
  const before = await (await fetch(pageUrl)).text();
  const live = await client.getPost(target.id);
  const { autosaveId } = await client.saveAutosave(target.id, {
    title: "PROPOSED REFRESH TITLE",
    content: "<p>PROPOSED REFRESH CONTENT</p>",
    excerpt: "proposed",
  });
  const after = await (await fetch(pageUrl)).text();
  assert(before === after, "public page HTML changed");
  assert(!after.includes("PROPOSED REFRESH"), "proposed text is public");
  const liveAfter = await client.getPost(target.id);
  assert(liveAfter?.content === live?.content && liveAfter?.title === live?.title, "post changed");
  const autosave = await client.getLatestAutosave(target.id);
  assert(autosave?.id === autosaveId, "autosave not listed");
  assert(autosave.content.includes("PROPOSED REFRESH CONTENT"), "autosave content differs");
  await client.saveAutosave(target.id, {
    title: "PROPOSED REFRESH TITLE 2",
    content: "<p>second</p>",
  });
  const second = await client.getLatestAutosave(target.id);
  assert(
    second?.id === autosaveId && second.title === "PROPOSED REFRESH TITLE 2",
    "second save did not replace the first",
  );
  return `post ${target.id} unchanged, autosave ${autosaveId} replaced in place`;
});

console.log(failures === 0 ? "ALL PASSED" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
