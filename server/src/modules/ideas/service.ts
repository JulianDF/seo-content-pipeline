import {
  type CreateIdeaBody,
  type IdeaEvidence,
  type IdeaView,
  ideaEvidenceSchema,
  type PatchIdeaBody,
  type RejectReason,
} from "@scp/shared/ideas";
import { and, count, desc, eq, ilike, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { articles, events, ideas, users, wpPosts } from "../../db/schema.js";
import { embeddingsAvailable } from "../../lib/embeddings.js";
import { recordEvent } from "../../lib/events.js";
import { roleUsable } from "../../lib/roles.js";
import { wrapUntrusted } from "../../lib/untrusted.js";
import { getSetting } from "../../settings/store.js";
import { startingWords, WRITE_TIMEOUT_SECONDS } from "../articles/service.js";
import {
  findRankingOverlap,
  loadRankingIndex,
  type RankingOverlap,
} from "../performance/service.js";
import { getCurrentVersion } from "../playbook/store.js";
import { getActiveClusters } from "../signals/service.js";
import { getSiteProfile } from "../site/profile.js";
import type { AppContext } from "../types.js";

export const GENERATE_JOB = "ideas.generate";
export const TOPUP_JOB = "ideas.topup";
export const ARTICLE_WRITE_JOB = "article.write";
export const PAGE_SIZE = 25;
/** How many past decisions feed the prompt. */
export const FEEDBACK_DECISIONS = 60;
const FEEDBACK_ADJUSTMENTS = 10;
const FEEDBACK_NOTES = 10;
const FEEDBACK_TITLES = 8;

export class IdeaError extends Error {
  constructor(
    readonly code: "not_found" | "not_open" | "not_rejected" | "article_missing",
    readonly statusCode: 404 | 409,
  ) {
    super(code);
    this.name = "IdeaError";
  }
}

export type IdeaRow = typeof ideas.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export function emptyEvidence(rationale: string): IdeaEvidence {
  return {
    cluster: null,
    terms: [],
    questions: [],
    similar_posts: [],
    rationale,
    estimated: false,
  };
}

export function ideaView(
  r: IdeaRow,
  articleId: string | null,
  decidedBy: string | null = null,
): IdeaView {
  const evidence = ideaEvidenceSchema.parse(r.evidence);
  return {
    id: r.id,
    title: r.title,
    angle: r.angle,
    target_keyword: r.targetKeyword,
    secondary_keywords: r.secondaryKeywords,
    intent: r.intent,
    cluster_id: r.clusterId,
    kind: r.kind,
    refresh_post_id: r.refreshPostId,
    evidence,
    score: r.score,
    status: r.status,
    reject_reason: r.rejectReason,
    reject_note: r.rejectNote,
    decided_at: r.decidedAt?.toISOString() ?? null,
    decided_by: decidedBy,
    target_words: evidence.editor_inputs?.target_words ?? null,
    writer_notes: evidence.editor_inputs?.writer_notes ?? null,
    language: r.language ?? null,
    article_id: articleId,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

async function articleIdsFor(
  db: Db,
  siteId: string,
  ideaIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ideaIds.length === 0) return out;
  const rows = await db
    .select({ id: articles.id, ideaId: articles.ideaId })
    .from(articles)
    .where(and(eq(articles.siteId, siteId), inArray(articles.ideaId, ideaIds)))
    .orderBy(desc(articles.createdAt));
  for (const r of rows) if (r.ideaId) out.set(r.ideaId, r.id);
  return out;
}

/** Usernames of the people who decided the given ideas, keyed by idea id. */
async function deciderNames(db: Db, rows: readonly IdeaRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => (r.decidedBy ? [r.decidedBy] : [])))];
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const found = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(inArray(users.id, ids));
  const byUser = new Map(found.map((u) => [u.id, u.username]));
  for (const r of rows) {
    const name = r.decidedBy ? byUser.get(r.decidedBy) : undefined;
    if (name) out.set(r.id, name);
  }
  return out;
}

/** The view of one stored row, with the decider's username and the article id resolved. */
async function viewOf(db: Db, row: IdeaRow, articleId: string | null = null): Promise<IdeaView> {
  const names = await deciderNames(db, [row]);
  return ideaView(row, articleId, names.get(row.id) ?? null);
}

/** The length each idea's article starts with when the idea sets none, keyed by idea id. */
async function defaultWordsFor(
  db: Db,
  siteId: string,
  rows: readonly Pick<IdeaRow, "id" | "refreshPostId">[],
): Promise<Map<string, number>> {
  const { default_words } = await getSetting(db, siteId, "writer_settings");
  const postIds = rows.flatMap((r) => (r.refreshPostId ? [r.refreshPostId] : []));
  const posts =
    postIds.length === 0
      ? []
      : await db
          .select({ id: wpPosts.id, words: wpPosts.wordCount })
          .from(wpPosts)
          .where(and(eq(wpPosts.siteId, siteId), inArray(wpPosts.id, postIds)));
  const words = new Map(posts.map((p) => [p.id, p.words]));
  return new Map(
    rows.map((r) => [r.id, startingWords(default_words, words.get(r.refreshPostId ?? ""))]),
  );
}

function escapeLike(s: string): string {
  return s.replaceAll(/[\\%_]/g, (c) => `\\${c}`);
}

export async function listIdeas(
  db: Db,
  siteId: string,
  q: {
    status: IdeaRow["status"] | "all";
    kind?: IdeaRow["kind"];
    q?: string;
    clusterId?: string;
    page: number;
  },
): Promise<{ ideas: IdeaView[]; total: number }> {
  const conds: SQL[] = [eq(ideas.siteId, siteId)];
  if (q.status !== "all") conds.push(eq(ideas.status, q.status));
  if (q.kind) conds.push(eq(ideas.kind, q.kind));
  if (q.clusterId) conds.push(eq(ideas.clusterId, q.clusterId));
  if (q.q) {
    const like = `%${escapeLike(q.q)}%`;
    const text = or(
      ilike(ideas.title, like),
      ilike(ideas.targetKeyword, like),
      ilike(ideas.angle, like),
    );
    if (text) conds.push(text);
  }
  const where = and(...conds);
  const [total] = await db.select({ n: count() }).from(ideas).where(where);
  const rows = await db
    .select()
    .from(ideas)
    .where(where)
    .orderBy(desc(ideas.score), desc(ideas.createdAt), ideas.id)
    .limit(PAGE_SIZE)
    .offset((q.page - 1) * PAGE_SIZE);
  const articleIds = await articleIdsFor(
    db,
    siteId,
    rows.filter((r) => r.status === "accepted").map((r) => r.id),
  );
  const names = await deciderNames(db, rows);
  const words = await defaultWordsFor(db, siteId, rows);
  return {
    ideas: rows.map((r) => ({
      ...ideaView(r, articleIds.get(r.id) ?? null, names.get(r.id) ?? null),
      default_words: words.get(r.id),
    })),
    total: total?.n ?? 0,
  };
}

export async function getIdeaView(db: Db, siteId: string, id: string): Promise<IdeaView | null> {
  const [row] = await db
    .select()
    .from(ideas)
    .where(and(eq(ideas.id, id), eq(ideas.siteId, siteId)))
    .limit(1);
  if (!row) return null;
  const articleIds = await articleIdsFor(db, siteId, row.status === "accepted" ? [row.id] : []);
  return viewOf(db, row, articleIds.get(row.id) ?? null);
}

export async function countIdeasByStatus(
  db: Db,
  siteId: string,
): Promise<Record<IdeaRow["status"], number>> {
  const rows = await db
    .select({ status: ideas.status, n: count() })
    .from(ideas)
    .where(eq(ideas.siteId, siteId))
    .groupBy(ideas.status);
  const out: Record<IdeaRow["status"], number> = { open: 0, accepted: 0, rejected: 0, archived: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export type GenerationStatus = {
  possible: boolean;
  reason: "no_signals" | "no_model" | null;
  duplicateCheck: "embeddings" | "text";
};

/** Whether `ideas.generate` can do anything now, and why not. Makes no provider call. */
export async function generationStatus(
  ctx: Pick<AppContext, "db" | "config" | "adapters" | "llm">,
  siteId: string,
): Promise<GenerationStatus> {
  const clusters = await getActiveClusters(ctx.db, siteId);
  const profile = await getSiteProfile(ctx.db, siteId);
  const duplicateCheck = (await embeddingsAvailable(ctx, siteId)) ? "embeddings" : "text";
  if (clusters.length === 0 && profile.seed_topics.length === 0) {
    return { possible: false, reason: "no_signals", duplicateCheck };
  }
  if (!(await roleUsable(ctx, siteId, "writing"))) {
    return { possible: false, reason: "no_model", duplicateCheck };
  }
  return { possible: true, reason: null, duplicateCheck };
}

/** One sentence naming the query, the position and the clicks that make a post overlap an idea. */
export function overlapSentence(o: RankingOverlap): string {
  return `The post "${o.post_title}" already ranks for "${o.query}" at average position ${o.position} (${o.clicks} clicks and ${o.impressions} impressions in the last 28 days), so it is proposed as an update.`;
}

export function overlapEvidence(o: RankingOverlap): NonNullable<IdeaEvidence["ranking_overlap"]> {
  return {
    query: o.query,
    position: o.position,
    clicks: o.clicks,
    impressions: o.impressions,
    post_title: o.post_title,
    post_url: o.post_url,
  };
}

/** Whether a post already has an open or accepted refresh idea. */
export async function hasActiveRefreshIdea(
  db: Db,
  siteId: string,
  wpPostId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: ideas.id })
    .from(ideas)
    .where(
      and(
        eq(ideas.siteId, siteId),
        eq(ideas.kind, "refresh"),
        eq(ideas.refreshPostId, wpPostId),
        inArray(ideas.status, ["open", "accepted"]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Stores an open refresh idea for a published post and records `idea.created`. */
export async function insertRefreshIdea(
  db: Db,
  siteId: string,
  input: {
    wpPostId: string;
    title: string;
    angle: string;
    targetKeyword: string;
    evidence: IdeaEvidence;
    score: number;
    source: string;
    actorUserId?: string;
    /** BCP 47 tag; null or left out means the site's language. */
    language?: string | null;
  },
): Promise<IdeaView> {
  const [row] = await db
    .insert(ideas)
    .values({
      siteId,
      title: input.title,
      angle: input.angle,
      targetKeyword: input.targetKeyword,
      language: input.language ?? null,
      kind: "refresh",
      refreshPostId: input.wpPostId,
      evidence: input.evidence,
      score: input.score,
      status: "open",
    })
    .returning();
  if (!row) throw new Error("idea insert returned no row");
  await recordEvent(db, {
    siteId,
    type: "idea.created",
    subjectType: "idea",
    subjectId: row.id,
    actorUserId: input.actorUserId ?? null,
    data: { source: input.source, kind: "refresh", title: row.title },
  });
  return ideaView(row, null);
}

type EditorInputs = NonNullable<IdeaEvidence["editor_inputs"]>;

/** The length and notes an editor gave, or undefined when neither is set. */
function editorInputsOf(b: {
  target_words?: number | null | undefined;
  writer_notes?: string | null | undefined;
}): EditorInputs | undefined {
  const target_words = b.target_words ?? null;
  const notes = b.writer_notes ?? null;
  const writer_notes = notes !== null && notes !== "" ? notes : null;
  return target_words === null && writer_notes === null
    ? undefined
    : { target_words, writer_notes };
}

export async function createManualIdea(
  db: Db,
  siteId: string,
  body: CreateIdeaBody,
  actorUserId?: string,
): Promise<IdeaView> {
  // A keyword an existing post already ranks for becomes an update of that post. Without
  // Search Console data the index is empty and nothing changes.
  const inputs = editorInputsOf(body);
  const overlap = body.target_keyword
    ? findRankingOverlap(await loadRankingIndex(db, siteId), body.target_keyword)
    : null;
  if (overlap) {
    const evidence: IdeaEvidence = {
      ...emptyEvidence(`Added by an editor as "${body.title}". ${overlapSentence(overlap)}`),
      ranking_overlap: overlapEvidence(overlap),
      ...(inputs ? { editor_inputs: inputs } : {}),
    };
    if (!(await hasActiveRefreshIdea(db, siteId, overlap.wp_post_id))) {
      return insertRefreshIdea(db, siteId, {
        wpPostId: overlap.wp_post_id,
        title: `Update: ${overlap.post_title}`,
        angle:
          body.angle ??
          `Improve the existing article instead of writing a new one. It already ranks for "${overlap.query}".`,
        targetKeyword: body.target_keyword ?? "",
        evidence,
        score: 0,
        source: "manual",
        language: body.language ?? null,
        ...(actorUserId ? { actorUserId } : {}),
      });
    }
    // An update of that post is already planned. The editor asked for this idea, so it is
    // stored as a new idea, with the overlap shown in its evidence.
    return insertManual(db, siteId, body, evidence, actorUserId);
  }
  return insertManual(
    db,
    siteId,
    body,
    { ...emptyEvidence("Added by an editor"), ...(inputs ? { editor_inputs: inputs } : {}) },
    actorUserId,
  );
}

async function insertManual(
  db: Db,
  siteId: string,
  body: CreateIdeaBody,
  evidence: IdeaEvidence,
  actorUserId?: string,
): Promise<IdeaView> {
  const [row] = await db
    .insert(ideas)
    .values({
      siteId,
      title: body.title,
      angle: body.angle ?? "",
      targetKeyword: body.target_keyword ?? "",
      secondaryKeywords: body.secondary_keywords ?? [],
      language: body.language ?? null,
      evidence,
    })
    .returning();
  if (!row) throw new Error("idea insert returned no row");
  await recordEvent(db, {
    siteId,
    type: "idea.created",
    subjectType: "idea",
    subjectId: row.id,
    actorUserId: actorUserId ?? null,
    data: { source: "manual", title: row.title },
  });
  return ideaView(row, null);
}

async function lockIdea(tx: Tx, siteId: string, id: string): Promise<IdeaRow> {
  const [row] = await tx
    .select()
    .from(ideas)
    .where(and(eq(ideas.id, id), eq(ideas.siteId, siteId)))
    .for("update")
    .limit(1);
  if (!row) throw new IdeaError("not_found", 404);
  return row;
}

type Editable = {
  title: string;
  angle: string;
  target_keyword: string;
  secondary_keywords: string[];
  target_words: number | null;
  writer_notes: string | null;
  language: string | null;
};

function editableOf(r: IdeaRow): Editable {
  const inputs = ideaEvidenceSchema.parse(r.evidence).editor_inputs;
  return {
    target_words: inputs?.target_words ?? null,
    writer_notes: inputs?.writer_notes ?? null,
    language: r.language ?? null,
    title: r.title,
    angle: r.angle,
    target_keyword: r.targetKeyword,
    secondary_keywords: r.secondaryKeywords,
  };
}

/** Changes an open idea. Records `idea.adjusted` with the before and after of the changed fields. */
export async function adjustIdea(
  db: Db,
  siteId: string,
  id: string,
  body: PatchIdeaBody,
  actorUserId?: string,
): Promise<IdeaView> {
  const { row, before, after } = await db.transaction(async (tx) => {
    const current = await lockIdea(tx, siteId, id);
    if (current.status !== "open") throw new IdeaError("not_open", 409);
    const was = editableOf(current);
    const next: Editable = { ...was };
    for (const k of Object.keys(was) as (keyof Editable)[]) {
      const v = body[k];
      if (v !== undefined) (next as Record<string, unknown>)[k] = v;
    }
    if (next.writer_notes === "") next.writer_notes = null;
    const changed = (Object.keys(next) as (keyof Editable)[]).filter(
      (k) => JSON.stringify(next[k]) !== JSON.stringify(was[k]),
    );
    if (changed.length === 0) return { row: current, before: null, after: null };
    const evidence = ideaEvidenceSchema.parse(current.evidence);
    const { editor_inputs: _old, ...rest } = evidence;
    const inputs = editorInputsOf(next);
    const [updated] = await tx
      .update(ideas)
      .set({
        title: next.title,
        angle: next.angle,
        targetKeyword: next.target_keyword,
        secondaryKeywords: next.secondary_keywords,
        language: next.language,
        evidence: inputs ? { ...rest, editor_inputs: inputs } : rest,
        updatedAt: new Date(),
      })
      .where(eq(ideas.id, id))
      .returning();
    if (!updated) throw new Error("idea update returned no row");
    const pick = (e: Editable) => Object.fromEntries(changed.map((k) => [k, e[k]]));
    return { row: updated, before: pick(was), after: pick(next) };
  });
  if (before && after) {
    await recordEvent(db, {
      siteId,
      type: "idea.adjusted",
      subjectType: "idea",
      subjectId: id,
      actorUserId: actorUserId ?? null,
      data: { before, after },
    });
  }
  return ideaView(row, null);
}

export async function rejectIdea(
  db: Db,
  siteId: string,
  id: string,
  input: { reason: RejectReason; note?: string },
  actorUserId?: string,
): Promise<IdeaView> {
  const note = input.note && input.note !== "" ? input.note : null;
  const row = await db.transaction(async (tx) => {
    const current = await lockIdea(tx, siteId, id);
    if (current.status !== "open") throw new IdeaError("not_open", 409);
    const [updated] = await tx
      .update(ideas)
      .set({
        status: "rejected",
        rejectReason: input.reason,
        rejectNote: note,
        decidedBy: actorUserId ?? null,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(ideas.id, id))
      .returning();
    if (!updated) throw new Error("idea update returned no row");
    return updated;
  });
  await recordEvent(db, {
    siteId,
    type: "idea.rejected",
    subjectType: "idea",
    subjectId: id,
    actorUserId: actorUserId ?? null,
    data: { reason: input.reason, note, title: row.title },
  });
  return viewOf(db, row);
}

/** Puts a rejected idea back in the backlog. Accepted ideas have an article and cannot be reopened. */
export async function reopenIdea(
  db: Db,
  siteId: string,
  id: string,
  actorUserId?: string,
): Promise<IdeaView> {
  const row = await db.transaction(async (tx) => {
    const current = await lockIdea(tx, siteId, id);
    if (current.status !== "rejected" && current.status !== "archived") {
      throw new IdeaError("not_rejected", 409);
    }
    const [updated] = await tx
      .update(ideas)
      .set({
        status: "open",
        rejectReason: null,
        rejectNote: null,
        decidedBy: null,
        decidedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(ideas.id, id))
      .returning();
    if (!updated) throw new Error("idea update returned no row");
    return updated;
  });
  await recordEvent(db, {
    siteId,
    type: "idea.reopened",
    subjectType: "idea",
    subjectId: id,
    actorUserId: actorUserId ?? null,
    data: { title: row.title },
  });
  return ideaView(row, null);
}

/** What an article takes over from its idea, in `articles.attributes`. */
export function ideaAttributes(idea: IdeaRow): Record<string, unknown> {
  const evidence = ideaEvidenceSchema.parse(idea.evidence);
  return {
    cluster_id: idea.clusterId,
    cluster_name: evidence.cluster?.name ?? null,
    secondary_keywords: idea.secondaryKeywords,
    intent: idea.intent,
    idea_estimated: evidence.estimated,
    ...(idea.language ? { language_override: idea.language } : {}),
    ...(evidence.editor_inputs?.writer_notes
      ? { writer_notes: evidence.editor_inputs.writer_notes }
      : {}),
  };
}

/**
 * Accepts an open idea: in one transaction the idea becomes accepted and a queued article is
 * inserted; then the `article.write` job is enqueued (deduplicated) and its id stored on the
 * article. Accepting again returns the same article and job.
 */
export async function acceptIdea(
  ctx: Pick<AppContext, "db" | "enqueue">,
  siteId: string,
  id: string,
  actorUserId?: string,
): Promise<{ articleId: string; jobId: string }> {
  const { db } = ctx;
  const profile = await getSiteProfile(db, siteId);
  const version = await getCurrentVersion(db, siteId);
  const done = await db.transaction(async (tx) => {
    const idea = await lockIdea(tx, siteId, id);
    if (idea.status === "accepted") {
      const [existing] = await tx
        .select({ id: articles.id, lastJobId: articles.lastJobId })
        .from(articles)
        .where(and(eq(articles.ideaId, id), eq(articles.siteId, siteId)))
        .orderBy(articles.createdAt)
        .limit(1);
      if (!existing) throw new IdeaError("article_missing", 409);
      return {
        articleId: existing.id,
        lastJobId: existing.lastJobId,
        created: false,
        title: idea.title,
      };
    }
    if (idea.status !== "open") throw new IdeaError("not_open", 409);
    const evidence = ideaEvidenceSchema.parse(idea.evidence);
    const words =
      evidence.editor_inputs?.target_words ??
      (await defaultWordsFor(tx as unknown as Db, siteId, [idea])).get(idea.id);
    const now = new Date();
    await tx
      .update(ideas)
      .set({ status: "accepted", decidedBy: actorUserId ?? null, decidedAt: now, updatedAt: now })
      .where(eq(ideas.id, id));
    const [article] = await tx
      .insert(articles)
      .values({
        siteId,
        ideaId: idea.id,
        kind: idea.kind,
        refreshPostId: idea.refreshPostId,
        title: idea.title,
        targetKeyword: idea.targetKeyword,
        // The idea's own language wins; null means the site's.
        language: idea.language ?? profile.language,
        status: "queued",
        playbookVersionId: version.id,
        attributes: { ...ideaAttributes(idea), target_word_count: words },
      })
      .returning({ id: articles.id });
    if (!article) throw new Error("article insert returned no row");
    return { articleId: article.id, lastJobId: null, created: true, title: idea.title };
  });

  if (done.created) {
    await recordEvent(db, {
      siteId,
      type: "idea.accepted",
      subjectType: "idea",
      subjectId: id,
      actorUserId: actorUserId ?? null,
      data: { article_id: done.articleId, title: done.title },
    });
  }
  if (done.lastJobId) return { articleId: done.articleId, jobId: done.lastJobId };

  const job = await ctx.enqueue({
    siteId,
    type: ARTICLE_WRITE_JOB,
    payload: { articleId: done.articleId },
    subjectType: "article",
    subjectId: done.articleId,
    dedupe: true,
    timeoutSeconds: WRITE_TIMEOUT_SECONDS,
    ...(actorUserId ? { createdBy: actorUserId } : {}),
  });
  await db
    .update(articles)
    .set({ lastJobId: job.id })
    .where(and(eq(articles.id, done.articleId), eq(articles.siteId, siteId)));
  return { articleId: done.articleId, jobId: job.id };
}

// ---- Learning signals ----

const REASON_GLOSS: Record<RejectReason, string> = {
  off_topic: "not relevant to this site",
  already_covered: "the site already covers it",
  wrong_audience: "not for this audience",
  too_thin: "not enough substance for an article",
  bad_timing: "wrong moment to publish it",
  other: "other reason",
};

function tidy(text: string, max: number): string {
  const t = text.replaceAll(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

type Adjustment = { field: "title" | "angle"; before: string; after: string };

function adjustmentsOf(data: Record<string, unknown>): Adjustment[] {
  const before = asRecord(data.before);
  const after = asRecord(data.after);
  const out: Adjustment[] = [];
  for (const field of ["title", "angle"] as const) {
    const b = before[field];
    const a = after[field];
    if (typeof b === "string" && typeof a === "string" && b !== a) {
      out.push({ field, before: b, after: a });
    }
  }
  return out;
}

/**
 * A compact text block for prompts, built from the last 60 decisions: rejections per reason,
 * recent rejection notes, rejected and accepted titles, and how editors adjusted ideas.
 * Editor-written text is wrapped as untrusted. Empty string when there is no history.
 */
export async function getDecisionFeedback(db: Db, siteId: string): Promise<string> {
  const decisions = await db
    .select({
      title: ideas.title,
      status: ideas.status,
      reason: ideas.rejectReason,
      note: ideas.rejectNote,
    })
    .from(ideas)
    .where(
      and(
        eq(ideas.siteId, siteId),
        inArray(ideas.status, ["accepted", "rejected"]),
        isNotNull(ideas.decidedAt),
      ),
    )
    .orderBy(desc(ideas.decidedAt))
    .limit(FEEDBACK_DECISIONS);
  const adjustmentEvents = await db
    .select({ data: events.data })
    .from(events)
    .where(
      and(
        eq(events.siteId, siteId),
        eq(events.type, "idea.adjusted"),
        // Every "Write this" can record a length or notes; only these two fields teach something.
        sql`${events.data}->'after' ?| array['title', 'angle']`,
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(FEEDBACK_ADJUSTMENTS * 3);
  const adjustments = adjustmentEvents
    .flatMap((e) => adjustmentsOf(e.data))
    .slice(0, FEEDBACK_ADJUSTMENTS);
  if (decisions.length === 0 && adjustments.length === 0) return "";

  const rejected = decisions.filter((d) => d.status === "rejected");
  const accepted = decisions.filter((d) => d.status === "accepted");
  const byReason = new Map<string, number>();
  for (const d of rejected)
    byReason.set(d.reason ?? "other", (byReason.get(d.reason ?? "other") ?? 0) + 1);

  const head: string[] = [
    `Learning from the editors' recent decisions (${decisions.length} decisions: ${accepted.length} accepted, ${rejected.length} rejected).`,
  ];
  if (byReason.size > 0) {
    const parts = [...byReason.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([reason, n]) => {
        const gloss = REASON_GLOSS[reason as RejectReason];
        return `${reason} ${n}${gloss ? ` (${gloss})` : ""}`;
      });
    head.push(`Rejections by reason: ${parts.join(", ")}.`);
  }
  head.push(
    "Do not propose ideas that repeat what was rejected for the same reason. Prefer the kind of ideas the editors accepted and follow the direction of their adjustments.",
  );

  const body: string[] = [];
  const notes = rejected.filter((d) => d.note).slice(0, FEEDBACK_NOTES);
  if (notes.length > 0) {
    body.push("Recent rejection notes:");
    for (const d of notes) body.push(`- [${d.reason ?? "other"}] ${tidy(d.note ?? "", 200)}`);
  }
  if (rejected.length > 0) {
    body.push("Rejected titles (most recent first):");
    for (const d of rejected.slice(0, FEEDBACK_TITLES)) {
      body.push(`- ${tidy(d.title, 160)} [${d.reason ?? "other"}]`);
    }
  }
  if (accepted.length > 0) {
    body.push("Accepted titles (most recent first):");
    for (const d of accepted.slice(0, FEEDBACK_TITLES)) body.push(`- ${tidy(d.title, 160)}`);
  }
  if (adjustments.length > 0) {
    body.push("How editors adjusted ideas (before -> after):");
    for (const a of adjustments) {
      body.push(`- ${a.field}: ${tidy(a.before, 200)} -> ${tidy(a.after, 200)}`);
    }
  }
  return `${head.join("\n")}\n${wrapUntrusted("editor-decisions", body.join("\n"))}`;
}
