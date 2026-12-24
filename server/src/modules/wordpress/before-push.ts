import type { BeforePush } from "@scp/shared/wordpress";
import { and, eq, inArray } from "drizzle-orm";
import { images, wpPosts } from "../../db/schema.js";
import {
  extractImages,
  extractLinks,
  isReadableHtml,
  resolveRelativeUrls,
} from "../../lib/html.js";
import { isElement, parseSanitized, walk } from "../../lib/html-parse.js";
import { normalizeUrl } from "../articles/links.js";
import { type ArticleRow, getCurrentVersionRow } from "../articles/service.js";
import { type Ctx, getArticleImages } from "../images/service.js";
import { mediaFileFromSrc } from "./push.js";
import { getWordPressClient } from "./service.js";

/** A person waits for this answer, so WordPress gets one short try. */
const LIVE_POST_TIMEOUT_MS = 5000;
const EMBEDS = new Set(["iframe", "video", "audio", "object", "embed", "form"]);
/** The end of the names this app gives the files it uploads (see `ensureUploaded` in push.ts). */
const UPLOADED_NAME = /-([a-f0-9]{12})(?:-\d+)?$/;

/** An image's file name without extension and WordPress size suffix, else its address. */
function imageName(src: string): string {
  const path = src.split(/[?#]/)[0] ?? "";
  let file = path.slice(path.lastIndexOf("/") + 1);
  try {
    file = decodeURIComponent(file);
  } catch {
    // Not valid percent-encoding: compared as it is.
  }
  const name = file.toLowerCase().replace(/(\.(jpe?g|png|gif|webp|avif|svg))+$/, "");
  if (name === file.toLowerCase()) return normalizeUrl(src) ?? src;
  return name.replace(/-\d+x\d+$/, "").replace(/-scaled$/, "");
}

/** Embeds, counting one inside another (an embed in an object) once. */
function embedCount(html: string): number {
  let count = 0;
  walk(parseSanitized(html), (n) => {
    if (!isElement(n) || !EMBEDS.has(n.name)) return undefined;
    count += 1;
    return false;
  });
  return count;
}

/** The addresses a text links to, comparable, without links to the post itself. */
function linkTargets(html: string, postUrl: string): Set<string> {
  const self = normalizeUrl(postUrl);
  const targets = extractLinks(html).map(({ href }) =>
    /^(mailto|tel):/i.test(href) ? href.toLowerCase() : normalizeUrl(href),
  );
  return new Set(targets.filter((t) => t !== null && t !== self) as string[]);
}

/** WordPress sends GMT times without a zone. */
const gmtTime = (v: string | null) => (v ? Date.parse(/Z$/i.test(v) ? v : `${v}Z`) : Number.NaN);

/** What the live post has that the new version lacks. Null when it could not be read. */
async function compareWithLive(
  ctx: Ctx,
  siteId: string,
  article: ArticleRow,
  html: string,
): Promise<BeforePush["live_post"]> {
  if (article.kind !== "refresh" || !article.refreshPostId) return null;
  const [post] = await ctx.db
    .select({ wpId: wpPosts.wpId, url: wpPosts.url, modifiedAt: wpPosts.modifiedAt })
    .from(wpPosts)
    .where(and(eq(wpPosts.id, article.refreshPostId), eq(wpPosts.siteId, siteId)))
    .limit(1);
  if (!post) return null;
  let live: { content: string; modifiedGmt: string | null } | null;
  try {
    const client = await getWordPressClient(ctx, siteId, {
      timeoutMs: LIVE_POST_TIMEOUT_MS,
      retries: 0,
    });
    live = (await client?.getPost(post.wpId, "view")) ?? null;
  } catch (err) {
    ctx.log.warn(
      { articleId: article.id, reason: err instanceof Error ? err.message : "unknown error" },
      "The live post could not be compared with its refresh",
    );
    return null;
  }
  if (!live || !isReadableHtml(live.content)) return null;
  const liveHtml = resolveRelativeUrls(live.content, post.url);

  // An image of this app's library is in WordPress under the name of its upload or its original.
  const kept = new Set<string>();
  const files: string[] = [];
  for (const { src } of extractImages(html)) {
    const file = mediaFileFromSrc(src);
    if (file) files.push(file);
    else kept.add(imageName(src));
  }
  if (files.length > 0) {
    const rows = await ctx.db
      .select({ sha256: images.sha256, sourceUrl: images.sourceUrl })
      .from(images)
      .where(and(eq(images.siteId, siteId), inArray(images.storagePath, files)));
    for (const r of rows) {
      kept.add(r.sha256.slice(0, 12));
      if (r.sourceUrl) kept.add(imageName(r.sourceUrl));
    }
  }
  const lostImages = [...new Set(extractImages(liveHtml).map((i) => imageName(i.src)))].filter(
    (name) => !kept.has(name) && !kept.has(UPLOADED_NAME.exec(name)?.[1] ?? name),
  );
  const links = linkTargets(resolveRelativeUrls(html, post.url), post.url);
  const modified = gmtTime(live.modifiedGmt);
  return {
    lost_images: lostImages.length,
    lost_embeds: Math.max(0, embedCount(liveHtml) - embedCount(html)),
    lost_links: [...linkTargets(liveHtml, post.url)].filter((l) => !links.has(l)).length,
    // After the last sync counts too: the writer worked from the synced text.
    modified:
      modified > article.createdAt.getTime() ||
      (post.modifiedAt !== null && modified > post.modifiedAt.getTime()),
  };
}

/** What is open for one article before a person pushes it. Facts, never a refusal. */
export async function beforePush(
  ctx: Ctx,
  siteId: string,
  article: ArticleRow,
): Promise<BeforePush> {
  const html = (await getCurrentVersionRow(ctx.db, article))?.html ?? "";
  const slots = ((await getArticleImages(ctx, siteId, article.id)) ?? []).filter(
    (s) => s.image.altText.trim() === "",
  );
  // An image that is in a slot and in the text counts once, in its slot.
  const slotFiles = new Set(slots.map((s) => s.image.storagePath));
  const inText = extractImages(html)
    .filter((i) => i.alt.trim() === "")
    .map((i) => mediaFileFromSrc(i.src) ?? i.src)
    .filter((file) => !slotFiles.has(file));
  return {
    images_without_alt: {
      featured: slots.some((s) => s.slot === "featured"),
      sections: slots.filter((s) => s.slot !== "featured").length,
      text: new Set(inText).size,
    },
    refresh: article.kind === "refresh",
    live_post: await compareWithLive(ctx, siteId, article, html),
  };
}
