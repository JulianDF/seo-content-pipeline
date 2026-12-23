import {
  type CreateReferenceTextBody,
  MAX_REFERENCE_TEXT_CHARS,
  MAX_REFERENCE_TEXTS,
  type PatchReferenceTextBody,
  type ReferenceText,
} from "@scp/shared/style-guide";
import { and, asc, count, eq } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { referenceTexts } from "../../db/schema.js";
import { ACCEPT_HTML, FetchError, type FetchOptions, fetchPublicUrl } from "../../lib/fetch.js";
import { pageText } from "../articles/sources.js";

/**
 * Reference texts: examples of voice a person adds by hand, pasted or fetched once from a public
 * URL and stored as text. The writer gets pinned ones as voice examples, told to take voice and
 * rhythm from them and never content or phrasing.
 */

export type ReferenceRow = typeof referenceTexts.$inferSelect;

/** Test hooks for the one-time fetch of a reference text's URL. */
let fetchHooks: Pick<FetchOptions, "resolver" | "request"> | undefined;
export function setReferenceFetchHooks(
  hooks: Pick<FetchOptions, "resolver" | "request"> | undefined,
): void {
  fetchHooks = hooks;
}

/** A request the person can fix: shown to them as the message. */
export class ReferenceTextError extends Error {
  constructor(
    readonly code: "too_many" | "fetch_failed" | "no_text",
    message: string,
  ) {
    super(message);
    this.name = "ReferenceTextError";
  }
}

function wordsIn(text: string): number {
  return text.split(/\s+/).filter((w) => w !== "").length;
}

export function referenceView(r: ReferenceRow): ReferenceText {
  return {
    id: r.id,
    label: r.label,
    note: r.note,
    source_url: r.sourceUrl,
    text: r.text,
    word_count: r.wordCount,
    pinned: r.pinned,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

export async function listReferenceRows(
  db: Db,
  siteId: string,
  opts: { pinnedOnly?: boolean } = {},
): Promise<ReferenceRow[]> {
  return db
    .select()
    .from(referenceTexts)
    .where(
      and(
        eq(referenceTexts.siteId, siteId),
        opts.pinnedOnly ? eq(referenceTexts.pinned, true) : undefined,
      ),
    )
    .orderBy(asc(referenceTexts.createdAt), asc(referenceTexts.id));
}

/** The page's main text, loaded once through the SSRF-safe fetcher. */
async function fetchText(url: string): Promise<string> {
  try {
    const page = await fetchPublicUrl(url, {
      accept: ACCEPT_HTML,
      timeoutMs: 15_000,
      maxBytes: 3_000_000,
      ...(fetchHooks ?? {}),
    });
    if (page.status < 200 || page.status >= 300) {
      throw new ReferenceTextError("fetch_failed", `The page answered with HTTP ${page.status}.`);
    }
    return pageText(page.text).text;
  } catch (err) {
    if (err instanceof ReferenceTextError) throw err;
    if (err instanceof FetchError) {
      throw new ReferenceTextError("fetch_failed", `The page could not be loaded: ${err.message}`);
    }
    throw err;
  }
}

function clip(text: string): string {
  return text.trim().slice(0, MAX_REFERENCE_TEXT_CHARS).trim();
}

export async function addReferenceText(
  db: Db,
  siteId: string,
  body: CreateReferenceTextBody,
): Promise<ReferenceRow> {
  const [n] = await db
    .select({ n: count() })
    .from(referenceTexts)
    .where(eq(referenceTexts.siteId, siteId));
  if ((n?.n ?? 0) >= MAX_REFERENCE_TEXTS) {
    throw new ReferenceTextError(
      "too_many",
      `A site can keep up to ${MAX_REFERENCE_TEXTS} reference texts. Delete one first.`,
    );
  }
  const text = clip(body.url !== undefined ? await fetchText(body.url) : (body.text ?? ""));
  if (text === "") throw new ReferenceTextError("no_text", "The page has no readable text.");
  const [row] = await db
    .insert(referenceTexts)
    .values({
      siteId,
      label: body.label,
      note: body.note,
      sourceUrl: body.url ?? null,
      text,
      wordCount: wordsIn(text),
      pinned: body.pinned,
    })
    .returning();
  if (!row) throw new Error("reference text insert failed");
  return row;
}

export async function updateReferenceText(
  db: Db,
  siteId: string,
  id: string,
  body: PatchReferenceTextBody,
): Promise<ReferenceRow | null> {
  const text = body.text !== undefined ? clip(body.text) : undefined;
  const [row] = await db
    .update(referenceTexts)
    .set({
      ...(body.label !== undefined ? { label: body.label } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      ...(body.pinned !== undefined ? { pinned: body.pinned } : {}),
      ...(text !== undefined ? { text, wordCount: wordsIn(text) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(referenceTexts.siteId, siteId), eq(referenceTexts.id, id)))
    .returning();
  return row ?? null;
}

export async function deleteReferenceText(db: Db, siteId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(referenceTexts)
    .where(and(eq(referenceTexts.siteId, siteId), eq(referenceTexts.id, id)))
    .returning({ id: referenceTexts.id });
  return rows.length > 0;
}
