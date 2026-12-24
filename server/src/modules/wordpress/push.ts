import { createHash, randomBytes } from "node:crypto";
import { type PushState, pushStateSchema } from "@scp/shared/wordpress";
import * as cheerio from "cheerio";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type WordPressClient,
  WordPressError,
  type WpMedia,
  type WpPost,
} from "../../connectors/wordpress/client.js";
import { getSeoAdapter, type SeoWriteResult } from "../../connectors/wordpress/seo.js";
import type { Db } from "../../db/client.js";
import {
  articleImages,
  articles,
  articleVersions,
  images,
  jobs,
  wpPosts,
} from "../../db/schema.js";
import type { JobContext } from "../../jobs/runner.js";
import { PermanentJobError } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import { sanitizeArticleHtml } from "../../lib/html.js";
import { readMedia } from "../../lib/media.js";
import { lockArticle, PUSH_JOB, type Tx } from "../articles/edit-lock.js";
import { getSiteProfile } from "../site/profile.js";
import type { AppContext } from "../types.js";
import { getWordPressClient } from "./service.js";

export { PUSH_JOB };

/**
 * What the person approved when they clicked push. Jobs queued before an upgrade have none of it;
 * they pin what they read at the start of their first run.
 */
const approvedSchema = z.object({
  revision: z.number().int().min(0),
  versionId: z.uuid().nullable(),
  /** Image slots do not move the revision, so the featured image is compared by itself. */
  featuredImageId: z.uuid().nullable(),
});
type Approved = z.infer<typeof approvedSchema>;
export const pushPayloadSchema = approvedSchema.partial().extend({ articleId: z.uuid() });
type PushPayload = z.infer<typeof pushPayloadSchema>;

const EDITED_DRAFT_WARNING =
  "The earlier draft was edited in WordPress, so it was left as it is and a new draft was created.";

type ArticleRow = typeof articles.$inferSelect;
type ImageRow = typeof images.$inferSelect;
type UploadedImage = { mediaId: number; url: string };

const MEDIA_SRC = /(?:^|\/)media\/([a-f0-9]{64}\.(?:jpg|png|gif|webp|avif|svg))(?:[?#].*)?$/i;

/** The stored file name of an image whose src points at this app's `/media/<file>` route. */
export function mediaFileFromSrc(src: string): string | null {
  return MEDIA_SRC.exec(src.trim())?.[1]?.toLowerCase() ?? null;
}

/**
 * Replaces image `src` values by image identity: the `/media/<file>` name is looked up in
 * `byFile`. Never by position. An image whose file is not in the map throws.
 */
export function replaceImageSources(html: string, byFile: Map<string, string>): string {
  const $ = cheerio.load(html, null, false);
  $("img").each((_, el) => {
    const src = $(el).attr("src");
    if (src === undefined) return;
    const file = mediaFileFromSrc(src);
    if (file === null) return;
    const target = byFile.get(file);
    if (!target)
      throw new PermanentJobError(`Image ${file} is not known to this app.`, "image_missing");
    $(el).attr("src", target);
  });
  return $.html();
}

/** Marker stored in the post content. Used to find the post again after a crash. */
export function pushMarker(token: string): string {
  return `scp-push-${token}`;
}

const newToken = () => randomBytes(12).toString("hex");

/**
 * A hash of what a person can edit in a draft, from the raw values WordPress returned. The
 * modified time and the meta fields are left out: the SEO step and plugins change those.
 */
function fingerprint(p: WpPost): string | undefined {
  if (!p.raw) return undefined;
  const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);
  return createHash("sha256")
    .update(
      JSON.stringify([
        p.title,
        p.content,
        p.excerpt,
        p.slug,
        sorted(p.categories),
        sorted(p.tags),
        p.featuredMedia,
      ]),
    )
    .digest("hex");
}

/** WordPress stores `&` as `&amp;` for accounts without the unfiltered_html capability. */
const textHash = (title: string, content: string): string =>
  createHash("sha256")
    .update(JSON.stringify([title, content]).replaceAll("&amp;", "&"))
    .digest("hex");

/** Client errors that a retry cannot fix are permanent. The rest are retried by the queue. */
function toJobError(err: unknown): never {
  if (err instanceof WordPressError) {
    const permanent = [
      "unauthorized",
      "forbidden",
      "bad_request",
      "too_large",
      "invalid_url",
      "redirect",
      "not_found",
      "rest_unavailable",
    ];
    if (permanent.includes(err.code))
      throw new PermanentJobError(err.message, `wordpress_${err.code}`);
    throw err;
  }
  throw err;
}

function slugPart(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s || "image";
}

async function ensureUploaded(
  ctx: AppContext,
  client: WordPressClient,
  img: ImageRow,
  warnings: string[],
): Promise<UploadedImage> {
  if (img.wpMediaId) {
    const existing = await client.getMedia(img.wpMediaId);
    if (existing?.sourceUrl) return { mediaId: existing.id, url: existing.sourceUrl };
  }
  const ext = img.storagePath.split(".").pop() ?? "bin";
  const slug = `${slugPart(img.altText || img.description)}-${img.sha256.slice(0, 12)}`;
  // A crash after the upload and before the id was saved leaves a file with this slug.
  let media: WpMedia | null = await client.findMediaBySlug(slug);
  const texts = { altText: img.altText, title: img.description.slice(0, 150) };
  if (media) {
    // The upload and its texts are two requests, so the texts can be missing.
    if (
      (texts.altText && media.altText !== texts.altText) ||
      (texts.title && media.title !== texts.title)
    ) {
      try {
        media = await client.updateMedia(media.id, texts);
      } catch (err) {
        // An Author may use a file another account uploaded, but not change it.
        if (!(err instanceof WordPressError && err.code === "forbidden")) throw err;
        warnings.push(
          "An image was already in WordPress, and the connected account may not change its title and alt text there. The alt text in the article is not affected.",
        );
      }
    }
  } else {
    const bytes = await readMedia(ctx.config.mediaDir, img.storagePath);
    media = await client.uploadMedia({
      bytes,
      filename: `${slug}.${ext}`,
      mediaType: img.mediaType,
      ...texts,
    });
  }
  if (!media.sourceUrl) {
    throw new PermanentJobError(
      "WordPress did not return a usable address for the uploaded image.",
      "image_upload_failed",
    );
  }
  await ctx.db
    .update(images)
    .set({ wpMediaId: media.id, updatedAt: new Date() })
    .where(and(eq(images.id, img.id), eq(images.siteId, img.siteId)));
  return { mediaId: media.id, url: media.sourceUrl };
}

async function saveState(db: Db, articleId: string, siteId: string, state: PushState) {
  await db
    .update(articles)
    .set({ pushState: state, updatedAt: new Date() })
    .where(and(eq(articles.id, articleId), eq(articles.siteId, siteId)));
}

function readState(article: ArticleRow): PushState | null {
  const parsed = pushStateSchema.safeParse(article.pushState);
  return parsed.success ? parsed.data : null;
}

/**
 * Maps term names (or ids) to WordPress term ids, by case-insensitive name. Missing tags are
 * created when `create` is given. Missing categories are never created: they are reported as a
 * warning and left out.
 */
async function resolveTerms(
  names: unknown,
  list: () => Promise<{ id: number; name: string }[]>,
  kind: "Category" | "Tag",
  warnings: string[],
  create?: (name: string) => Promise<{ id: number; name: string }>,
): Promise<number[] | undefined> {
  if (!Array.isArray(names) || names.length === 0) return undefined;
  const ids: number[] = [];
  let terms: { id: number; name: string }[] | null = null;
  for (const n of names) {
    if (typeof n === "number" && Number.isInteger(n)) {
      ids.push(n);
    } else if (typeof n === "string" && n.trim() !== "") {
      terms ??= await list();
      const name = n.trim();
      const hit = terms.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (hit) {
        ids.push(hit.id);
      } else if (create) {
        const made = await create(name);
        terms.push(made);
        ids.push(made.id);
      } else {
        warnings.push(
          `${kind} "${name}" does not exist on the site and was left out. Categories are never created automatically; add it in WordPress or choose an existing one.`,
        );
      }
    }
  }
  return [...new Set(ids)];
}

/** The state of an article that a push sends, to compare with later. */
export async function approvedState(db: Db | Tx, article: ArticleRow): Promise<Approved> {
  const [featured] = await db
    .select({ imageId: articleImages.imageId })
    .from(articleImages)
    .where(
      and(
        eq(articleImages.siteId, article.siteId),
        eq(articleImages.articleId, article.id),
        eq(articleImages.slot, "featured"),
      ),
    )
    .orderBy(asc(articleImages.position))
    .limit(1);
  return {
    revision: article.revision,
    versionId: article.currentVersionId,
    featuredImageId: featured?.imageId ?? null,
  };
}

function sameState(a: Approved, b: Approved): boolean {
  return (
    a.revision === b.revision &&
    a.versionId === b.versionId &&
    a.featuredImageId === b.featuredImageId
  );
}

function changedSincePush(): PermanentJobError {
  return new PermanentJobError(
    "The article changed after this push was started, so it was not marked as pushed. Push it again to send the current version.",
    "changed_since_push",
  );
}

/**
 * The approved state of this job. A job without one pins the state it finds and keeps it in its
 * payload, so its retries compare with the same state. When an earlier attempt, made before the
 * upgrade, already finished steps, those belong to the version in the push state.
 */
async function pinApproved(
  job: JobContext<PushPayload>,
  article: ArticleRow,
  current: Approved,
  previous: PushState | null,
): Promise<Approved> {
  const given = approvedSchema.safeParse(job.payload);
  if (given.success) return given.data;
  const resumed = job.job.steps.some((s) => s.status === "succeeded");
  if (resumed && previous?.version_id && previous.version_id !== article.currentVersionId) {
    throw changedSincePush();
  }
  await job.db
    .update(jobs)
    .set({ payload: sql`${jobs.payload} || ${JSON.stringify(current)}::jsonb` })
    .where(eq(jobs.id, job.job.id));
  return current;
}

export async function runPush(
  ctx: AppContext,
  job: JobContext<PushPayload>,
): Promise<Record<string, unknown>> {
  const { db, siteId } = job;
  const { articleId } = job.payload;
  const [article] = await db
    .select()
    .from(articles)
    .where(and(eq(articles.id, articleId), eq(articles.siteId, siteId)))
    .limit(1);
  if (!article) throw new PermanentJobError("Article not found.", "not_found");
  const previous = readState(article);
  if (article.status === "pushed" && previous?.phase === "finalized") {
    return { already_pushed: true, wp_post_id: article.wpPostId };
  }
  if (article.status !== "review") {
    throw new PermanentJobError(
      `Only articles that are ready for review can be pushed. This article is ${article.status}.`,
      "not_reviewable",
    );
  }

  // Finished steps of an earlier attempt are reused, so they must be about this same article state.
  const current = await approvedState(db, article);
  const approved = await pinApproved(job, article, current, previous);
  if (!sameState(approved, current)) throw changedSincePush();

  const client = await getWordPressClient(ctx, siteId);
  if (!client) throw new PermanentJobError("WordPress is not connected.", "not_connected");

  const [version] = article.currentVersionId
    ? await db
        .select()
        .from(articleVersions)
        .where(
          and(eq(articleVersions.id, article.currentVersionId), eq(articleVersions.siteId, siteId)),
        )
        .limit(1)
    : await db
        .select()
        .from(articleVersions)
        .where(and(eq(articleVersions.articleId, article.id), eq(articleVersions.siteId, siteId)))
        .orderBy(asc(articleVersions.number))
        .limit(1);
  if (!version) throw new PermanentJobError("The article has no text yet.", "no_version");

  let refreshTarget: { wpId: number; title: string; url: string; slug: string } | null = null;
  if (article.kind === "refresh") {
    const [target] = article.refreshPostId
      ? await db
          .select()
          .from(wpPosts)
          .where(and(eq(wpPosts.id, article.refreshPostId), eq(wpPosts.siteId, siteId)))
          .limit(1)
      : [];
    if (!target)
      throw new PermanentJobError("The post to refresh is not known.", "refresh_target_missing");
    refreshTarget = { wpId: target.wpId, title: target.title, url: target.url, slug: target.slug };
  }

  // 1. Write the intent BEFORE any WordPress call.
  let state: PushState =
    !previous || previous.phase === "finalized"
      ? {
          token: newToken(),
          phase: "intent",
          mode: refreshTarget ? "refresh" : "create",
          version_id: version.id,
          started_at: new Date().toISOString(),
        }
      : { ...previous, version_id: version.id };
  await saveState(db, article.id, siteId, state);
  const warnings: string[] = [];

  // 2. Images first. If one fails, no post exists yet.
  const uploaded = await job.step("images", async () => {
    const rows = await db
      .select({ image: images, slot: articleImages.slot })
      .from(articleImages)
      .innerJoin(images, eq(images.id, articleImages.imageId))
      .where(and(eq(articleImages.articleId, article.id), eq(articleImages.siteId, siteId)))
      .orderBy(asc(articleImages.position));
    const wanted = new Map<string, ImageRow>();
    for (const r of rows) wanted.set(r.image.storagePath, r.image);
    const $ = cheerio.load(version.html, null, false);
    const inHtml: string[] = [];
    $("img").each((_, el) => {
      const file = mediaFileFromSrc($(el).attr("src") ?? "");
      if (file) inHtml.push(file);
    });
    for (const file of inHtml) {
      if (wanted.has(file)) continue;
      const [img] = await db
        .select()
        .from(images)
        .where(and(eq(images.siteId, siteId), eq(images.storagePath, file)))
        .limit(1);
      if (!img)
        throw new PermanentJobError(`Image ${file} is not known to this app.`, "image_missing");
      wanted.set(file, img);
    }
    const byFile: Record<string, UploadedImage> = {};
    for (const [file, img] of wanted) {
      job.signal.throwIfAborted();
      try {
        byFile[file] = await ensureUploaded(ctx, client, img, warnings);
      } catch (err) {
        if (err instanceof WordPressError) {
          const msg = `Image upload failed (${img.altText || file}): ${err.message}`;
          if (["network", "timeout", "server_error", "rate_limited"].includes(err.code)) {
            throw new WordPressError(err.code, msg, { status: err.status, wpCode: err.wpCode });
          }
          throw new PermanentJobError(msg, "image_upload_failed");
        }
        throw err;
      }
    }
    const featured = rows.find((r) => r.slot === "featured");
    return {
      byFile,
      featuredMediaId: featured ? (byFile[featured.image.storagePath]?.mediaId ?? null) : null,
    };
  });

  const html = replaceImageSources(
    sanitizeArticleHtml(version.html),
    new Map(Object.entries(uploaded.byFile).map(([f, u]) => [f, u.url])),
  );
  const contentFor = (token: string) => `${html}\n<!-- ${pushMarker(token)} -->`;

  const attrs = article.attributes;
  const categories = await resolveTerms(
    attrs.categories,
    () => client.listCategories(),
    "Category",
    warnings,
  ).catch(toJobError);
  // Tags are resolved and created in a step, so a retry does not create them twice.
  const tags =
    article.kind === "refresh"
      ? undefined
      : await job
          .step("tags", async () => {
            const ids = await resolveTerms(
              attrs.tags,
              () => client.listTags(),
              "Tag",
              warnings,
              (name) => client.createTag(name),
            );
            return ids ?? null;
          })
          .then((ids) => ids ?? undefined)
          .catch(toJobError);

  // 3. The post.
  const target = await job
    .step("post", async () => {
      if (state.mode === "refresh" && refreshTarget) {
        try {
          // The id must still be the post that was synced, or the text lands on another post.
          const live = await client.getPost(refreshTarget.wpId, "view");
          if (live?.slug !== refreshTarget.slug) {
            throw new PermanentJobError(
              "The post to refresh is missing in WordPress or has another address than at the last sync. Sync WordPress and try again.",
              "refresh_target_changed",
            );
          }
          await client.saveAutosave(refreshTarget.wpId, {
            title: article.title,
            content: contentFor(state.token),
            excerpt: article.excerpt,
          });
          return {
            postId: refreshTarget.wpId,
            url: refreshTarget.url,
            editUrl: client.editUrl(refreshTarget.wpId),
            mode: "refresh" as const,
            untouchedStatus: null,
          };
        } catch (err) {
          if (!(err instanceof WordPressError) || err.wpCode === "rest_post_invalid_id") throw err;
          if (!["forbidden", "not_found", "rest_unavailable", "bad_request"].includes(err.code))
            throw err;
          warnings.push(
            "WordPress would not take the refresh as a saved revision, so it was created as a separate draft.",
          );
          state = { ...state, mode: "refresh_draft" };
          await saveState(db, article.id, siteId, state);
        }
      }
      const title =
        state.mode === "refresh_draft" && refreshTarget
          ? `Refresh of "${refreshTarget.title}" (post ${refreshTarget.wpId}): ${article.title}`
          : article.title;
      const fields = {
        title,
        content: contentFor(state.token),
        excerpt: article.excerpt,
        ...(article.slug ? { slug: article.slug } : {}),
        ...(categories ? { categories } : {}),
        ...(tags ? { tags } : {}),
        ...(uploaded.featuredMediaId ? { featuredMedia: uploaded.featuredMediaId } : {}),
      };
      // Look for a post from an earlier attempt: by the saved id first, then by the marker.
      const saved = state.wp_post_id ? await client.getPost(state.wp_post_id) : null;
      const marker = pushMarker(state.token);
      let existing =
        saved && (state.fingerprint !== undefined || saved.content.includes(marker))
          ? saved
          : ((await client.findPostsByMarker(marker))[0] ?? null);
      const isDraft = existing?.status === "draft" || existing?.status === "auto-draft";
      // The fingerprint belongs to the saved id, not to a post found by its marker.
      if (existing && existing === saved && isDraft && state.fingerprint !== undefined) {
        // An update whose answer was lost changed the draft too: that text is ours. When WordPress
        // stored it differently we cannot tell, and an extra draft is better than a lost edit.
        const edited =
          fingerprint(existing) !== state.fingerprint &&
          textHash(existing.title, existing.content) !== state.sent;
        if (edited) {
          // A new marker, saved before the new draft is created, so a retry finds that draft and
          // not the edited one. The warning is kept in the state for the same reason.
          const { wp_post_id: _id, fingerprint: _print, sent: _sent, ...fresh } = state;
          state = {
            ...fresh,
            token: newToken(),
            phase: "intent",
            warnings: [...new Set([...(state.warnings ?? []), EDITED_DRAFT_WARNING])],
          };
          fields.content = contentFor(state.token);
          existing = null;
        } else {
          state = { ...state, sent: textHash(title, fields.content) };
        }
        await saveState(db, article.id, siteId, state);
      }
      let post: Awaited<ReturnType<WordPressClient["createDraft"]>>;
      let untouchedStatus: string | null = null;
      if (existing) {
        // Only a post that is still a draft is updated. Anything else (published, scheduled,
        // private, pending) was moved on by a person: leave it and its SEO fields alone.
        if (isDraft) {
          post = await client.updatePost(existing.id, fields);
        } else {
          post = existing;
          untouchedStatus = existing.status || "unknown";
          warnings.push(
            `The post from an earlier attempt has status "${untouchedStatus}", so it was left as it is. Nothing was changed on it.`,
          );
        }
      } else {
        post = await client.createDraft(fields);
      }
      state = {
        ...state,
        phase: "created",
        wp_post_id: post.id,
        sent: undefined,
        ...(untouchedStatus ? {} : { fingerprint: fingerprint(post) }),
      };
      await saveState(db, article.id, siteId, state);
      return {
        postId: post.id,
        url: post.link,
        editUrl: client.editUrl(post.id),
        mode: state.mode,
        untouchedStatus,
      };
    })
    .catch(toJobError);

  // 4. SEO fields.
  const seo = await job.step("seo", async (): Promise<SeoWriteResult> => {
    if (target.mode === "refresh") {
      return {
        written: false,
        reason:
          "The refresh is stored as a revision of the live post, and SEO fields cannot be stored in a revision. Copy them in when you apply the revision.",
      };
    }
    if (target.untouchedStatus) {
      return {
        written: false,
        reason: `The post has status "${target.untouchedStatus}", so no SEO fields were written to it.`,
      };
    }
    if (!article.metaTitle && !article.metaDescription && !article.targetKeyword.trim()) {
      return {
        written: false,
        reason: "The article has no SEO title, description or target keyword.",
      };
    }
    const profile = await getSiteProfile(db, siteId);
    return getSeoAdapter(profile.seo_plugin).write(client, target.postId, {
      title: article.metaTitle,
      description: article.metaDescription,
      focusKeyword: article.targetKeyword,
    });
  });
  if (!seo.written) warnings.push(`SEO fields not written: ${seo.reason}`);
  else if (seo.warnings) warnings.push(...seo.warnings);
  if (target.mode === "refresh") {
    warnings.push("Featured image, categories and tags are not changed by a refresh.");
  }

  warnings.unshift(...(state.warnings ?? []));

  // 5. Finish. Every article_versions row stays.
  const finished: PushState = {
    ...state,
    phase: "finalized",
    wp_post_id: target.postId,
    seo: seo.written ? { written: true } : { written: false, reason: seo.reason },
    warnings,
  };
  const finalized = await db.transaction(async (tx) => {
    const fresh = await lockArticle(tx, siteId, article.id);
    // Another run of this push finished it first (this worker had lost the job).
    if (fresh?.status === "pushed" && readState(fresh)?.phase === "finalized") return false;
    if (fresh?.status !== "review" || !sameState(approved, await approvedState(tx, fresh))) {
      throw changedSincePush();
    }
    await tx
      .update(articles)
      .set({
        status: "pushed",
        wpPostId: target.postId,
        wpUrl: target.url,
        wpEditUrl: target.editUrl,
        pushedAt: new Date(),
        pushState: finished,
        lastJobId: job.job.id,
        updatedAt: new Date(),
      })
      .where(and(eq(articles.id, article.id), eq(articles.siteId, siteId)));
    await recordEvent(tx as unknown as Db, {
      siteId,
      type: "article.pushed",
      subjectType: "article",
      subjectId: article.id,
      actorUserId: job.job.createdBy,
      data: {
        wp_post_id: target.postId,
        mode: target.mode,
        seo_written: seo.written,
        revision: article.revision,
      },
    });
    return true;
  });
  if (!finalized) return { already_pushed: true, wp_post_id: target.postId };
  return { wp_post_id: target.postId, mode: target.mode, seo_written: seo.written, warnings };
}
