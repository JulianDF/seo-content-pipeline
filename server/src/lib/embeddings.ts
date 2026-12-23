import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { embeddings } from "../db/schema.js";
import {
  RoleDisabledError,
  RoleNotConfiguredError,
  StoredKeyUnreadableError,
} from "../llm/errors.js";
import type { AppContext } from "../modules/types.js";

type Ctx = Pick<AppContext, "db" | "llm">;

const UPSERT_BATCH = 64;
const MAX_TEXT_CHARS = 24_000;

export type EmbeddingItem = { subjectType: string; subjectId: string; text: string };

/**
 * True when the embeddings role can run now. It checks the role setup without calling a
 * provider and never throws for setup problems (disabled, no key, unreadable key).
 */
export async function embeddingsAvailable(ctx: Ctx, siteId: string): Promise<boolean> {
  try {
    await ctx.llm({ siteId }).embed({ texts: [] });
    return true;
  } catch (err) {
    if (
      err instanceof RoleDisabledError ||
      err instanceof RoleNotConfiguredError ||
      err instanceof StoredKeyUnreadableError
    ) {
      return false;
    }
    throw err;
  }
}

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function prepare(text: string): string {
  return text.trim().slice(0, MAX_TEXT_CHARS);
}

/** Cosine similarity of two vectors of the same length. Zero vectors give 0. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) throw new Error("Vectors must have the same length.");
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export type UpsertResult = { embedded: number; skipped: number; model: string };

/**
 * Stores an embedding per item. Items whose text hash is unchanged for the current model are
 * skipped. Empty text is skipped. Calls the provider in batches. Throws when embeddings are
 * not available.
 */
export async function upsertEmbeddings(
  ctx: Ctx,
  siteId: string,
  items: readonly EmbeddingItem[],
): Promise<UpsertResult> {
  const llm = ctx.llm({ siteId });
  const { model } = await llm.embed({ texts: [] });
  const wanted = items
    .map((i) => ({ ...i, text: prepare(i.text) }))
    .filter((i) => i.text !== "")
    .map((i) => ({ ...i, hash: hashText(i.text) }));
  let skipped = items.length - wanted.length;

  const existing = new Map<string, string>();
  const types = [...new Set(wanted.map((w) => w.subjectType))];
  for (const type of types) {
    const ids = wanted.filter((w) => w.subjectType === type).map((w) => w.subjectId);
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await ctx.db
        .select({ id: embeddings.subjectId, hash: embeddings.textHash })
        .from(embeddings)
        .where(
          and(
            eq(embeddings.siteId, siteId),
            eq(embeddings.subjectType, type),
            eq(embeddings.model, model),
            inArray(embeddings.subjectId, ids.slice(i, i + 500)),
          ),
        );
      for (const r of rows) existing.set(`${type}:${r.id}`, r.hash);
    }
  }
  const todo = wanted.filter((w) => existing.get(`${w.subjectType}:${w.subjectId}`) !== w.hash);
  skipped += wanted.length - todo.length;

  let embedded = 0;
  for (let i = 0; i < todo.length; i += UPSERT_BATCH) {
    const batch = todo.slice(i, i + UPSERT_BATCH);
    const res = await llm.embed({ texts: batch.map((b) => b.text) });
    if (res.vectors.length !== batch.length) {
      throw new Error("The embeddings provider returned a different number of vectors.");
    }
    for (const [j, item] of batch.entries()) {
      const vector = res.vectors[j] as number[];
      await ctx.db
        .insert(embeddings)
        .values({
          siteId,
          subjectType: item.subjectType,
          subjectId: item.subjectId,
          model: res.model,
          dims: vector.length,
          vector,
          textHash: item.hash,
        })
        .onConflictDoUpdate({
          target: [embeddings.subjectType, embeddings.subjectId, embeddings.model],
          set: { dims: vector.length, vector, textHash: item.hash },
        });
      embedded += 1;
    }
  }
  return { embedded, skipped, model };
}

export type NearestQuery = {
  subjectTypes: readonly string[];
  k: number;
  minScore?: number;
  /** Restrict to one embedding model. Required when searching with a `vector`. */
  model?: string;
} & ({ text: string; vector?: never } | { vector: readonly number[]; text?: never });

export type Neighbour = { subjectType: string; subjectId: string; score: number };

/** The k most similar stored embeddings, by cosine similarity computed in the app. */
export async function nearest(ctx: Ctx, siteId: string, q: NearestQuery): Promise<Neighbour[]> {
  let vector: readonly number[];
  let model: string;
  if (q.vector) {
    if (!q.model) throw new Error("`model` is required when searching with a vector.");
    vector = q.vector;
    model = q.model;
  } else {
    const res = await ctx.llm({ siteId }).embed({ texts: [prepare(q.text)] });
    const first = res.vectors[0];
    if (!first) throw new Error("The embeddings provider returned no vector.");
    vector = first;
    model = q.model ?? res.model;
  }
  if (q.subjectTypes.length === 0 || q.k < 1) return [];
  const rows = await ctx.db
    .select({
      subjectType: embeddings.subjectType,
      subjectId: embeddings.subjectId,
      vector: embeddings.vector,
    })
    .from(embeddings)
    .where(
      and(
        eq(embeddings.siteId, siteId),
        eq(embeddings.model, model),
        inArray(embeddings.subjectType, [...q.subjectTypes]),
        eq(embeddings.dims, vector.length),
      ),
    );
  const scored = rows
    .map((r) => ({
      subjectType: r.subjectType,
      subjectId: r.subjectId,
      score: cosine(vector, r.vector),
    }))
    .filter((r) => q.minScore === undefined || r.score >= q.minScore);
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, q.k);
}
