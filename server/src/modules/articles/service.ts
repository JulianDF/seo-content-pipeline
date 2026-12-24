import type { ArticleStatus, VersionSource } from "@scp/shared";
import {
  type AppliedEdit,
  BLOCKING_KINDS,
  type BlockingComment,
  EDITOR_VERDICTS,
  type EditorialReport,
  type EditorVerdict,
  type Exemplar,
  type FactCheckClaim,
  type FactCheckReport,
  type PersonNote,
  type RuleAssessment,
  SEO_ANSWERS,
  type SearchUsage,
  type SeoReport,
  type StoredPlan,
  storedPlanSchema,
  TARGET_WORDS_MAX,
  type WriterSource,
} from "@scp/shared/articles";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { articles, articleVersions, events, jobs, users } from "../../db/schema.js";
import { countWords, htmlToText } from "../../lib/html.js";
import { notify as raiseNotification } from "../notifications/service.js";
import { articleWordCount, sourcesHeadingOf } from "./sources-list.js";

/** Data helpers of the articles module. Exported functions are for other modules too. */

export type ArticleRow = typeof articles.$inferSelect;
export type VersionRow = typeof articleVersions.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Exec = Db | Tx;

export const WRITE_JOB = "article.write";
export const REWRITE_JOB = "article.rewrite";

/** Statuses in which the text of an article may change. */
export const EDITABLE: readonly ArticleStatus[] = ["review", "failed"];
/** Every place that enqueues `article.write` uses this timeout, not the queue default. */
export const WRITE_TIMEOUT_SECONDS = 1800;

export async function getArticle(db: Exec, siteId: string, id: string): Promise<ArticleRow | null> {
  const [row] = await db
    .select()
    .from(articles)
    .where(and(eq(articles.siteId, siteId), eq(articles.id, id)))
    .limit(1);
  return row ?? null;
}

export async function getVersion(
  db: Exec,
  siteId: string,
  articleId: string,
  versionId: string,
): Promise<VersionRow | null> {
  const [row] = await db
    .select()
    .from(articleVersions)
    .where(
      and(
        eq(articleVersions.siteId, siteId),
        eq(articleVersions.articleId, articleId),
        eq(articleVersions.id, versionId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getVersionByNumber(
  db: Exec,
  siteId: string,
  articleId: string,
  number: number,
): Promise<VersionRow | null> {
  const [row] = await db
    .select()
    .from(articleVersions)
    .where(
      and(
        eq(articleVersions.siteId, siteId),
        eq(articleVersions.articleId, articleId),
        eq(articleVersions.number, number),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getCurrentVersionRow(
  db: Exec,
  article: Pick<ArticleRow, "siteId" | "id" | "currentVersionId">,
): Promise<VersionRow | null> {
  if (!article.currentVersionId) return null;
  return getVersion(db, article.siteId, article.id, article.currentVersionId);
}

export async function countVersions(db: Exec, siteId: string, articleId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(articleVersions)
    .where(and(eq(articleVersions.siteId, siteId), eq(articleVersions.articleId, articleId)));
  return row?.n ?? 0;
}

export type NewVersion = {
  siteId: string;
  articleId: string;
  /** Must already be sanitised with sanitizeArticleHtml. */
  html: string;
  source: VersionSource;
  note?: string;
  createdBy?: string | null;
  /** Make it the article's current version (default true). */
  makeCurrent?: boolean;
};

/**
 * Adds a version with the next number. The article row is locked, so concurrent saves get
 * distinct numbers. Pass a transaction to combine it with other writes.
 */
export async function addVersion(db: Exec, v: NewVersion): Promise<VersionRow> {
  const run = async (tx: Exec) => {
    await tx.execute(
      sql`select id from articles where id = ${v.articleId} and site_id = ${v.siteId} for update`,
    );
    const [max] = await tx
      .select({ n: sql<number>`coalesce(max(${articleVersions.number}), 0)::int` })
      .from(articleVersions)
      .where(eq(articleVersions.articleId, v.articleId));
    const [row] = await tx
      .insert(articleVersions)
      .values({
        siteId: v.siteId,
        articleId: v.articleId,
        number: (max?.n ?? 0) + 1,
        html: v.html,
        source: v.source,
        note: v.note ?? "",
        createdBy: v.createdBy ?? null,
      })
      .returning();
    if (!row) throw new Error("version insert returned no row");
    if (v.makeCurrent !== false) {
      await tx
        .update(articles)
        .set({
          currentVersionId: row.id,
          revision: sql`${articles.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(articles.id, v.articleId), eq(articles.siteId, v.siteId)));
    }
    return row;
  };
  // Inside a transaction this nests as a savepoint.
  return (db as Db).transaction(run);
}

export function wordCountOf(html: string, language: string): number {
  return countWords(htmlToText(html), language);
}

/** The article's length: its text without the sources list at the end. Use this, not `wordCountOf`, for any article length. */
export function articleWords(
  article: Pick<ArticleRow, "language" | "attributes">,
  html: string,
): number {
  return articleWordCount(html, article.language, sourcesHeadingOf(article));
}

export function readPlan(value: unknown): StoredPlan | null {
  const parsed = storedPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A report before the editor has read anything. */
export function emptyReport(): EditorialReport {
  return {
    verdict: "not_reviewed",
    summary: "",
    edits: [],
    blocking: [],
    notes_for_person: [],
    fact_check: null,
    seo: null,
    rule_assessment: [],
    score: null,
    writer_note: "",
    final_version_id: null,
    warnings: [],
    searches: emptySearchUsage(0),
    exemplars: [],
    writer_sources: [],
    broken_links: [],
    person_rules: [],
    link_checks: {},
    generated_at: new Date().toISOString(),
  };
}

export function emptySearchUsage(budget: number): SearchUsage {
  return {
    budget,
    cap: null,
    writer: 0,
    seo: 0,
    fact_check: 0,
    writer_search_available: false,
    fact_check_search_available: false,
    calls: [],
  };
}

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {};
const arr = (v: unknown): Loose[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

function claimOf(c: Loose): FactCheckClaim {
  return {
    id: str(c.id),
    claim: str(c.claim),
    kind: str(c.kind, "other") as FactCheckClaim["kind"],
    status: str(c.status, "not_found") as FactCheckClaim["status"],
    source_url: strOrNull(c.source_url),
    note: str(c.note),
    checked_against: (strOrNull(c.checked_against) as FactCheckClaim["checked_against"]) ?? null,
    section_key: strOrNull(c.section_key),
    ...(typeof c.in_final === "boolean" ? { in_final: c.in_final } : {}),
  };
}

/** The fact check as stored; reports from before the single check had a list of runs. */
function factCheckOf(v: unknown): FactCheckReport | null {
  if (!v || typeof v !== "object") return null;
  const f = obj(v);
  const claims = arr(f.claims).map(claimOf);
  if (Array.isArray(f.runs)) {
    const runs = arr(f.runs);
    const last = runs.at(-1) ?? {};
    return {
      version_id: str(last.version_id),
      at: str(last.at),
      claims,
      searches_used: runs.reduce((n, r) => n + num(r.searches_used), 0),
      error: strOrNull(last.error),
    };
  }
  return {
    version_id: str(f.version_id),
    at: str(f.at),
    claims,
    searches_used: num(f.searches_used),
    error: strOrNull(f.error),
  };
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

/** The SEO specialist's part, or null: reports from before that step have none. */
function seoOf(v: unknown): SeoReport | null {
  if (!v || typeof v !== "object") return null;
  const s = obj(v);
  return {
    assessment: str(s.assessment),
    requests: arr(s.requests).map((q) => ({
      where: str(q.where),
      problem: str(q.problem),
      change: str(q.change),
      // Reports from before a request could name several rules hold one `rule_key`.
      rule_keys: Array.isArray(q.rule_keys) ? strings(q.rule_keys) : strings([q.rule_key]),
      impact: q.impact === "high" ? "high" : "medium",
      answer: SEO_ANSWERS.find((a) => a === q.answer) ?? null,
      note: str(q.note),
      applied: num(q.applied),
      not_applied: strings(q.not_applied),
    })),
    for_person: strings(s.for_person),
    answered: s.answered === true,
  };
}

function blockingOf(c: Loose, status: BlockingComment["status"]): BlockingComment {
  const kind = str(c.kind);
  return {
    id: str(c.id),
    kind: (BLOCKING_KINDS as readonly string[]).includes(kind)
      ? (kind as BlockingComment["kind"])
      : "broken_promise",
    section_key: str(c.section_key, "intro"),
    quote: str(c.quote),
    problem: str(c.problem),
    suggestion: str(c.suggestion),
    rule_key: strOrNull(c.rule_key),
    claim_id: strOrNull(c.claim_id),
    status:
      c.status === "revised" || c.status === "open" || c.status === "handled" ? c.status : status,
  };
}

function personNoteOf(c: Loose): PersonNote {
  return {
    section_key: strOrNull(c.section_key),
    quote: str(c.quote),
    // Notes stored before this shape were editor comments with a `problem`.
    note: str(c.note) || str(c.problem),
    rule_key: strOrNull(c.rule_key),
  };
}

const OLD_VERDICTS: Record<string, EditorVerdict> = {
  approved: "approve",
  revise: "needs_person",
  not_reviewed: "not_reviewed",
};

/**
 * The editorial report stored on an article, or null when there is none. Read leniently, so
 * every older shape still loads: the ones from before the editor edited the text itself, and the
 * oldest with rounds, `final_verdict` and `unresolved_comments`.
 */
export function readReport(value: unknown): EditorialReport | null {
  if (!value || typeof value !== "object") return null;
  const r = obj(value);
  const old = Array.isArray(r.rounds);
  if (!old && typeof r.verdict !== "string") return null;
  const verdict = old
    ? (OLD_VERDICTS[str(r.final_verdict)] ?? "not_reviewed")
    : (EDITOR_VERDICTS.find((v) => v === r.verdict) ?? "not_reviewed");
  const s = obj(r.searches);
  const notes = obj(r.writer_notes);
  const writerNote = old
    ? [...(Array.isArray(notes.doubts) ? notes.doubts : [])]
        .filter((d) => typeof d === "string")
        .join("\n")
    : str(r.writer_note);
  return {
    verdict,
    summary: str(old ? arr(r.rounds).at(-1)?.summary : r.summary),
    edits: arr(r.edits) as AppliedEdit[],
    blocking: arr(old ? r.unresolved_comments : r.blocking).map((b) => blockingOf(b, "open")),
    notes_for_person: arr(r.notes_for_person).map(personNoteOf),
    fact_check: factCheckOf(r.fact_check),
    seo: seoOf(r.seo),
    rule_assessment: arr(r.rule_assessment).map((a) => ({
      rule_key: str(a.rule_key),
      tier: str(a.tier, "should") as RuleAssessment["tier"],
      result: str(a.result, "not_applicable") as RuleAssessment["result"],
      reason: str(a.reason),
    })),
    score: typeof r.score === "number" ? r.score : null,
    writer_note: writerNote,
    final_version_id: strOrNull(r.final_version_id),
    warnings: Array.isArray(r.warnings) ? r.warnings.filter((w) => typeof w === "string") : [],
    searches: {
      budget: num(s.budget),
      cap: typeof s.cap === "number" ? s.cap : null,
      writer: num(s.writer),
      seo: num(s.seo),
      fact_check: num(s.fact_check),
      writer_search_available: s.writer_search_available === true,
      fact_check_search_available: s.fact_check_search_available === true,
      calls: arr(s.calls).map((c) => ({
        step: str(c.step),
        granted: num(c.granted),
        used: num(c.used),
      })),
    },
    exemplars: (Array.isArray(r.exemplars) ? r.exemplars : []) as Exemplar[],
    writer_sources: (Array.isArray(r.writer_sources) ? r.writer_sources : []) as WriterSource[],
    broken_links: arr(r.broken_links).map((b) => ({
      url: str(b.url),
      reason: str(b.reason),
      removed: b.removed === true,
    })),
    person_rules: arr(r.person_rules).map((p) => ({
      key: str(p.key),
      title: str(p.title),
      body: str(p.body),
      reason: p.reason === "needs_input" ? "needs_input" : "publisher",
      suggestion: strOrNull(p.suggestion),
    })),
    link_checks: obj(r.link_checks) as EditorialReport["link_checks"],
    generated_at: str(r.generated_at),
    ...(typeof r.error === "string" ? { error: r.error } : {}),
  };
}

export type JobSummary = {
  id: string;
  type: string;
  status: string;
  current_step: string | null;
  steps: { name: string; status: string }[];
  error: string | null;
  created_at: string;
  started_at: string | null;
};

function jobSummary(j: typeof jobs.$inferSelect): JobSummary {
  const err = j.error as { message?: unknown } | null;
  return {
    id: j.id,
    type: j.type,
    status: j.status,
    current_step: j.currentStep,
    steps: j.steps.map((s) => ({ name: s.name, status: s.status })),
    error: err && typeof err.message === "string" ? err.message : null,
    created_at: j.createdAt.toISOString(),
    started_at: j.startedAt ? j.startedAt.toISOString() : null,
  };
}

/** The newest job per article (any type), keyed by article id. */
export async function latestJobs(
  db: Exec,
  siteId: string,
  articleIds: readonly string[],
  type?: string,
): Promise<Map<string, JobSummary>> {
  const out = new Map<string, JobSummary>();
  if (articleIds.length === 0) return out;
  const rows = await db
    .selectDistinctOn([jobs.subjectId])
    .from(jobs)
    .where(
      and(
        eq(jobs.siteId, siteId),
        eq(jobs.subjectType, "article"),
        inArray(jobs.subjectId, [...articleIds]),
        type ? eq(jobs.type, type) : undefined,
      ),
    )
    .orderBy(jobs.subjectId, desc(jobs.createdAt), desc(jobs.id));
  for (const r of rows) if (r.subjectId) out.set(r.subjectId, jobSummary(r));
  return out;
}

/**
 * Raises a notification about an article through the notifications module, so the in-app row
 * and the rows for configured external channels (email, webhook) are created at once.
 */
export async function notify(
  db: Exec,
  n: { siteId: string; kind: string; articleId: string; payload: Record<string, unknown> },
): Promise<void> {
  await raiseNotification(db as Db, {
    siteId: n.siteId,
    kind: n.kind,
    subjectType: "article",
    subjectId: n.articleId,
    payload: n.payload,
  });
}

/** `articles.attributes` key: the article's revision when the writer last stopped. */
const WRITER_REVISION = "writer_revision";

/** Sets some keys of `articles.attributes` in SQL, so keys others set meanwhile are kept. */
export function mergeAttributes(values: Record<string, unknown>) {
  return sql`${articles.attributes} || ${JSON.stringify(values)}::jsonb`;
}

/**
 * True when a person changed the text or the details since the writer last ran. While the writer
 * runs nobody else can, so any later revision is a person's. Articles without the stored
 * revision (they failed before it existed) are judged by the audit log.
 */
export async function hasPersonEdits(db: Exec, article: ArticleRow): Promise<boolean> {
  const seen = article.attributes?.[WRITER_REVISION];
  if (typeof seen === "number") return article.revision !== seen;
  const [last] = await db
    .select({ since: sql<string>`coalesce(${jobs.startedAt}, ${jobs.createdAt})::text` })
    .from(jobs)
    .where(
      and(
        eq(jobs.siteId, article.siteId),
        eq(jobs.type, WRITE_JOB),
        eq(jobs.subjectType, "article"),
        eq(jobs.subjectId, article.id),
      ),
    )
    .orderBy(desc(jobs.createdAt))
    .limit(1);
  const [edit] = await db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.siteId, article.siteId),
        eq(events.subjectType, "article"),
        eq(events.subjectId, article.id),
        isNotNull(events.actorUserId),
        inArray(events.type, [
          "article.edited",
          "article.details_changed",
          "version.restored",
          "suggestion.accepted",
        ]),
        // A merged save keeps the event of the first save and notes when the last one was.
        last
          ? sql`coalesce((${events.data}->>'last_edited_at')::timestamptz, ${events.createdAt}) > ${last.since}::timestamptz`
          : undefined,
      ),
    )
    .limit(1);
  return edit !== undefined;
}

/**
 * Marks an article failed with a reason the editor can read. Keeps everything already stored.
 * `ran` is false when the writer never started: then a person's earlier edits still count as made
 * since the writer last ran.
 */
export async function markArticleFailed(
  db: Exec,
  siteId: string,
  articleId: string,
  reason: string,
  ran = true,
): Promise<void> {
  const article = await getArticle(db, siteId, articleId);
  if (!article) return;
  const report: EditorialReport = {
    ...(readReport(article.editorialReport) ?? emptyReport()),
    error: reason,
  };
  await db
    .update(articles)
    .set({
      status: "failed",
      editorialReport: report,
      ...(ran
        ? {
            attributes: sql`${articles.attributes} || jsonb_build_object(${WRITER_REVISION}::text, ${articles.revision})`,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(articles.id, articleId), eq(articles.siteId, siteId)));
}

/** How long an article may wait for its write job to appear. */
const NO_JOB_GRACE_MS = 10 * 60 * 1000;

/**
 * An article left in "queued" or "working" is shown as failed, so that it can be tried again,
 * when its last write job ended without the handler recording it (a crashed worker swept by the
 * queue, a cancel before start) or when it has no write job at all.
 */
export async function reconcileStuck(
  db: Db,
  siteId: string,
  rows: ArticleRow[],
): Promise<ArticleRow[]> {
  const stuck = rows.filter((r) => r.status === "queued" || r.status === "working");
  if (stuck.length === 0) return rows;
  const writes = await latestJobs(
    db,
    siteId,
    stuck.map((r) => r.id),
    WRITE_JOB,
  );
  const fixed = new Map<string, ArticleRow>();
  for (const r of stuck) {
    const j = writes.get(r.id);
    // The article and its job are stored together, so a missing job means neither will come.
    if (!j && Date.now() - r.updatedAt.getTime() > NO_JOB_GRACE_MS) {
      await markArticleFailed(db, siteId, r.id, "Writing did not start. Try again.", false);
      const again = await getArticle(db, siteId, r.id);
      if (again) fixed.set(r.id, again);
    }
    if (!j || (j.status !== "failed" && j.status !== "cancelled")) continue;
    const reason =
      j.status === "cancelled"
        ? "Writing was cancelled."
        : `Writing failed: ${j.error ?? "the job stopped without a reason."}`;
    await markArticleFailed(db, siteId, r.id, reason, j.started_at !== null);
    const again = await getArticle(db, siteId, r.id);
    if (again) fixed.set(r.id, again);
  }
  return rows.map((r) => fixed.get(r.id) ?? r);
}

export type HistoryVersion = {
  id: string;
  number: number;
  source: VersionSource;
  note: string;
  created_by: string | null;
  created_at: string;
  word_count: number;
  html: string;
};

/**
 * The full edit history of an article, oldest first, for the learning loops: what the AI wrote
 * first, and what the human ended with. `firstAiVersionId` is the first AI draft;
 * `finalVersionId` is the current version (the text that was or will be pushed).
 */
export async function getArticleHistory(
  db: Db,
  siteId: string,
  articleId: string,
): Promise<{
  versions: HistoryVersion[];
  firstAiVersionId: string | null;
  finalVersionId: string | null;
}> {
  const article = await getArticle(db, siteId, articleId);
  if (!article) return { versions: [], firstAiVersionId: null, finalVersionId: null };
  const rows = await db
    .select()
    .from(articleVersions)
    .where(and(eq(articleVersions.siteId, siteId), eq(articleVersions.articleId, articleId)))
    .orderBy(asc(articleVersions.number));
  const versions = rows.map((r) => ({
    id: r.id,
    number: r.number,
    source: r.source,
    note: r.note,
    created_by: r.createdBy,
    created_at: r.createdAt.toISOString(),
    word_count: articleWords(article, r.html),
    html: r.html,
  }));
  const firstAi = rows.find((r) => r.source === "ai_draft") ?? null;
  return {
    versions,
    firstAiVersionId: firstAi?.id ?? null,
    finalVersionId: article.currentVersionId,
  };
}

/**
 * Username of whoever made each article's current version (a saved edit, a restore, an
 * accepted suggestion). Null when the current version came from the AI or has no author.
 */
export async function lastEditors(
  db: Exec,
  siteId: string,
  rows: readonly Pick<ArticleRow, "id" | "currentVersionId">[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const versionIds = rows.flatMap((r) => (r.currentVersionId ? [r.currentVersionId] : []));
  for (const r of rows) out.set(r.id, null);
  if (versionIds.length === 0) return out;
  const found = await db
    .select({ id: articleVersions.id, username: users.username })
    .from(articleVersions)
    .innerJoin(users, eq(users.id, articleVersions.createdBy))
    .where(and(eq(articleVersions.siteId, siteId), inArray(articleVersions.id, versionIds)));
  const byVersion = new Map(found.map((f) => [f.id, f.username]));
  for (const r of rows) {
    if (r.currentVersionId) out.set(r.id, byVersion.get(r.currentVersionId) ?? null);
  }
  return out;
}

/** Article fields the writer reads from `articles.attributes`. */
export function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "")
    : [];
}

export function secondaryKeywordsOf(article: ArticleRow, fallback: readonly string[] = []) {
  const attrs = article.attributes ?? {};
  return Array.isArray(attrs.secondary_keywords)
    ? stringList(attrs.secondary_keywords)
    : [...fallback];
}

/**
 * The target length a new article gets when nobody set one: the default, or for a refresh the
 * post's own length (to the nearest 50) when that is longer, so a long post is not cut.
 */
export function startingWords(defaultWords: number, postWords = 0): number {
  const kept = Math.min(TARGET_WORDS_MAX, Math.round(postWords / 50) * 50);
  return Math.max(defaultWords, kept);
}

/** The length the brief asked for (`attributes.target_word_count`), or null. */
export function requestedWordsOf(article: ArticleRow): number | null {
  const v = article.attributes?.target_word_count;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}
