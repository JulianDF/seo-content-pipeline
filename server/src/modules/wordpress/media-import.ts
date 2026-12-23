import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { WordPressError } from "../../connectors/wordpress/client.js";
import { images } from "../../db/schema.js";
import { type JobContext, PermanentJobError } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import { ImageError, ingestImageDetailed } from "../images/service.js";
import type { AppContext } from "../types.js";
import { getWordPressClient } from "./service.js";

export const MEDIA_IMPORT_JOB = "wordpress.import_media";
export const mediaImportPayloadSchema = z.object({
  limit: z.number().int().min(1).max(2000).optional(),
});
type Payload = z.infer<typeof mediaImportPayloadSchema>;

export const DEFAULT_MEDIA_IMPORT_LIMIT = 200;
const PER_PAGE = 20;
const MAX_ERROR_SAMPLES = 5;
/** Alt text longer than this is cut, like the cataloguing step does. */
const ALT_MAX = 300;

type PageResult = {
  /** Newly stored images. */
  imported: number;
  /** Already in the library (same media id or same file content). */
  skipped: number;
  failed: number;
  errors: string[];
  /** True when this was the last page to read. */
  done: boolean;
};

/**
 * Imports the site's WordPress media library (images only, newest first) into the image
 * library. Each page is its own step, so a retry continues where it stopped. Images are stored
 * with their WordPress media id, so a later push reuses the upload instead of sending it again.
 */
export async function runMediaImport(
  ctx: AppContext,
  job: JobContext<Payload>,
): Promise<Record<string, unknown>> {
  const { db, siteId } = job;
  const client = await getWordPressClient(ctx, siteId);
  if (!client) throw new PermanentJobError("WordPress is not connected.", "not_connected");
  const limit = job.payload.limit ?? DEFAULT_MEDIA_IMPORT_LIMIT;

  const total: Omit<PageResult, "done"> = { imported: 0, skipped: 0, failed: 0, errors: [] };
  let pages = 0;
  for (let page = 1; (page - 1) * PER_PAGE < limit; page += 1) {
    const r = await job.step(`page-${page}`, async (): Promise<PageResult> => {
      job.signal.throwIfAborted();
      const take = Math.min(PER_PAGE, limit - (page - 1) * PER_PAGE);
      let list: Awaited<ReturnType<typeof client.listMedia>>;
      try {
        list = await client.listMedia({ page, perPage: PER_PAGE, mediaType: "image" });
      } catch (err) {
        throw asJobError(err);
      }
      const out: PageResult = { imported: 0, skipped: 0, failed: 0, errors: [], done: false };
      for (const m of list.media.slice(0, take)) {
        job.signal.throwIfAborted();
        const [known] = await db
          .select({ id: images.id })
          .from(images)
          .where(and(eq(images.siteId, siteId), eq(images.wpMediaId, m.id)))
          .limit(1);
        if (known) {
          out.skipped += 1;
          continue;
        }
        if (!m.sourceUrl) {
          fail(out, `Media ${m.id} has no usable address.`);
          continue;
        }
        try {
          const file = await client.downloadMedia(m.sourceUrl);
          const alt = m.altText.trim().slice(0, ALT_MAX);
          const title = m.title.trim();
          const { image, created } = await ingestImageDetailed(ctx, siteId, {
            bytes: file.bytes,
            origin: "wordpress",
            sourceUrl: m.sourceUrl,
            wpMediaId: m.id,
            ...(alt ? { altText: alt, editedFields: ["alt_text"] } : {}),
            ...(title ? { description: title } : {}),
          });
          if (created) {
            out.imported += 1;
          } else {
            out.skipped += 1;
            // The same file is already here (for example an upload). Remember the WordPress copy.
            if (image.wpMediaId === null) {
              await db
                .update(images)
                .set({ wpMediaId: m.id, sourceUrl: image.sourceUrl ?? m.sourceUrl })
                .where(
                  and(eq(images.siteId, siteId), eq(images.id, image.id), isNull(images.wpMediaId)),
                );
            }
          }
        } catch (err) {
          if (err instanceof ImageError) {
            fail(out, `Media ${m.id}: ${err.message}`);
          } else if (
            err instanceof WordPressError &&
            ["not_found", "too_large", "invalid_url"].includes(err.code)
          ) {
            fail(out, `Media ${m.id}: ${err.message}`);
          } else {
            throw asJobError(err);
          }
        }
      }
      out.done = list.media.length < PER_PAGE || page >= list.totalPages;
      return out;
    });
    pages += 1;
    total.imported += r.imported;
    total.skipped += r.skipped;
    total.failed += r.failed;
    for (const e of r.errors) if (total.errors.length < MAX_ERROR_SAMPLES) total.errors.push(e);
    if (r.done) break;
  }
  await recordEvent(db, {
    siteId,
    type: "wordpress.media_imported",
    data: { imported: total.imported, skipped: total.skipped, failed: total.failed },
  });
  return { ...total, pages, limit };
}

function fail(out: PageResult, message: string): void {
  out.failed += 1;
  if (out.errors.length < MAX_ERROR_SAMPLES) out.errors.push(message);
}

/** Errors a retry cannot fix stop the job. Network trouble is retried by the queue. */
function asJobError(err: unknown): unknown {
  if (
    err instanceof WordPressError &&
    [
      "unauthorized",
      "forbidden",
      "bad_request",
      "invalid_url",
      "redirect",
      "rest_unavailable",
    ].includes(err.code)
  ) {
    return new PermanentJobError(err.message, `wordpress_${err.code}`);
  }
  return err;
}
