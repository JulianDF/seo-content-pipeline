import { type IdeaEvidence, type SearchIntent, searchIntentSchema } from "@scp/shared/ideas";
import type { ClusterTerm } from "@scp/shared/signals";
import { textDirection } from "@scp/shared/site-profile";
import { and, eq, gte, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { embeddings, events, ideas, topicClusters } from "../../db/schema.js";
import { type JobContext, PermanentJobError } from "../../jobs/runner.js";
import { embeddingsAvailable, upsertEmbeddings } from "../../lib/embeddings.js";
import { recordEvent } from "../../lib/events.js";
import { roleUsable } from "../../lib/roles.js";
import { UNTRUSTED_CONTENT_RULES, wrapUntrusted } from "../../lib/untrusted.js";
import { getSetting } from "../../settings/store.js";
import { withMoreRoom } from "../articles/model-errors.js";
import { getIdeaGuidance } from "../learning/notes.js";
import { findRankingOverlap, loadRankingIndex } from "../performance/service.js";
import { getActiveRules, renderRulesForPrompt } from "../playbook/store.js";
import { displayLanguage } from "../signals/providers.js";
import { type AudienceContext, getActiveClusters, getAudienceContext } from "../signals/service.js";
import { termKey } from "../signals/text.js";
import { getSiteProfile } from "../site/profile.js";
import type { AppContext } from "../types.js";
import { listSyncedPosts, type SyncedPost } from "../wordpress/service.js";
import {
  applyRankingOverlap,
  borderlineMatches,
  type Decision,
  type DuplicateMode,
  dice,
  embeddingMatches,
  ideaText,
  lexicalMatches,
  type Match,
  pairKey,
  postDocument,
  REJECTED_WINDOW_DAYS,
  resolveCandidates,
  type TextTarget,
  tokenSet,
  type VectorTarget,
} from "./dedupe.js";
import { getDecisionFeedback, overlapEvidence, overlapSentence } from "./service.js";

/** Clusters handled by one model call. */
export const IDEAS_NOT_CONFIGURED_MESSAGE =
  "Generating ideas needs a model for the writing role. In Settings, choose one and add its API key.";

const CLUSTERS_PER_CALL = 3;
/** Candidates asked for, as a multiple of the ideas needed. */
const OVERSAMPLE = 2;
const MAX_ASKED_PER_CALL = 20;
/** Score given to a seed topic that has no audience data behind it. */
const SEED_SCORE = 0.5;
const TERMS_IN_PROMPT = 12;
const TERMS_FOR_MATCH = 20;
const TITLES_IN_PROMPT = 100;
const REJECTED_TITLES_IN_PROMPT = 30;
const MAX_POSTS = 1000;
/** Weight of the keyword/cluster match in the ranking score (the rest is the cluster score alone). */
const MATCH_WEIGHT = 0.6;

export const generatePayloadSchema = z.object({
  count: z.number().int().min(1).max(30).optional(),
});
type GeneratePayload = z.infer<typeof generatePayloadSchema>;

const candidateSchema = z.object({
  title: z.string(),
  angle: z.string(),
  target_keyword: z.string(),
  secondary_keywords: z.array(z.string()),
  intent: searchIntentSchema,
  cluster: z.string(),
  rationale: z.string(),
});
const candidatesOutput = z.object({ ideas: z.array(candidateSchema) });

const judgeOutput = z.object({
  pairs: z.array(z.object({ id: z.number().int(), same: z.boolean() })),
});
const refreshOutput = z.object({
  updates: z.array(z.object({ id: z.number().int(), angle: z.string() })),
});

type Source = {
  id: string | null;
  name: string;
  summary: string;
  score: number;
  terms: ClusterTerm[];
  questions: string[];
  estimated: boolean;
};

type Candidate = {
  title: string;
  angle: string;
  keyword: string;
  secondary: string[];
  intent: SearchIntent;
  /** The cluster and its data as they were when the idea was made: a retry may find others. */
  evidence: IdeaEvidence;
  score: number;
};
type Kept = Exclude<Decision, { action: "drop" }>;

type Existing = {
  id: string;
  title: string;
  angle: string;
  keyword: string;
  status: "open" | "accepted" | "rejected" | "archived";
  kind: "new" | "refresh";
  refreshPostId: string | null;
  clusterId: string | null;
};

function clip(text: string, max: number): string {
  const t = text.replaceAll(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max).trim() : t;
}

/**
 * Removes JSON punctuation that leaked into a model string. Structured output is parsed strictly
 * (a leaked closer outside a string would fail the parse), so a stray "}" or "]" can only sit
 * inside the string value, typically the last field of the object. Only unbalanced trailing
 * closers (and a dangling quote, comma or colon) are removed; balanced text is left alone.
 */
export function stripStrayJson(text: string): string {
  const count = (s: string, ch: string) => s.split(ch).length - 1;
  let t = text.trim();
  for (;;) {
    let next = t;
    const m = /^([\s\S]*?)([}\]]+)([.!?\u2026]*)$/.exec(t);
    if (m) {
      const body = m[1] ?? "";
      let closers = m[2] ?? "";
      while (closers.length > 0) {
        const ch = closers.slice(-1);
        const open = ch === "}" ? "{" : "[";
        const whole = body + closers;
        if (count(whole, ch) <= count(whole, open)) break;
        closers = closers.slice(0, -1);
      }
      next = `${body}${closers}${m[3] ?? ""}`.trim();
    }
    if (/[,:]$/.test(next) || (next.endsWith('"') && count(next, '"') % 2 === 1)) {
      next = next.slice(0, -1).trim();
    }
    if (next === t) return t;
    t = next;
  }
}

/** Collapses whitespace, strips stray JSON punctuation and cuts to `max` characters. */
function clipClean(text: string, max: number): string {
  return clip(stripStrayJson(clip(text, Math.max(max * 2, max + 50))), max);
}

/** What the run's keyword rows say about volume, used to build and check numeric claims. */
export type VolumeRow = {
  term: string;
  key: string;
  tokens: Set<string>;
  volume: number | null;
  estimated: boolean;
};
export type VolumeIndex = {
  rows: VolumeRow[];
  /** Volumes of the rows that have one, one entry per distinct term, high to low. */
  volumes: number[];
};
/** A keyword counts as a row's term when their word overlap (Dice) is at least this. */
const TERM_MATCH_MIN = 0.6;

/** One row per distinct term across the run's clusters, keeping the highest volume seen. */
export function buildVolumeIndex(sources: readonly Source[], language: string): VolumeIndex {
  const byKey = new Map<string, VolumeRow>();
  for (const s of sources) {
    for (const t of s.terms) {
      const key = termKey(t.term, language);
      if (key === "") continue;
      const prev = byKey.get(key);
      const better = prev === undefined || (t.volume ?? -1) > (prev.volume ?? -1);
      if (better) {
        byKey.set(key, {
          term: t.term,
          key,
          tokens: tokenSet(t.term, language),
          volume: t.volume,
          estimated: s.estimated,
        });
      }
    }
  }
  const rows = [...byKey.values()];
  const volumes = rows
    .map((r) => r.volume)
    .filter((v): v is number => v !== null)
    .sort((a, b) => b - a);
  return { rows, volumes };
}

/** The row that best matches a keyword: the same term, else the closest by words. */
export function matchVolumeRow(
  keyword: string,
  index: VolumeIndex,
  language: string,
): VolumeRow | null {
  const key = termKey(keyword, language);
  const exact = index.rows.find((r) => r.key === key);
  if (exact) return exact;
  const tokens = tokenSet(keyword, language);
  let best: VolumeRow | null = null;
  let bestScore = 0;
  for (const r of index.rows) {
    const d = dice(tokens, r.tokens);
    if (d > bestScore) {
      bestScore = d;
      best = r;
    }
  }
  return bestScore >= TERM_MATCH_MIN ? best : null;
}

export type VolumeFacts = {
  row: VolumeRow;
  /** 1 is the highest volume among the run's rows; null when the term has no volume. */
  rank: number | null;
  of: number;
};

export function volumeFacts(
  keyword: string,
  index: VolumeIndex,
  language: string,
): VolumeFacts | null {
  const row = matchVolumeRow(keyword, index, language);
  if (!row) return null;
  const v = row.volume;
  const rank = v === null ? null : 1 + index.volumes.filter((x) => x > v).length;
  return { row, rank, of: index.volumes.length };
}

/**
 * The evidence sentence, built from the data and not from the model: the matching term, its
 * volume, its rank among the run's keyword rows and whether the figure is measured or estimated.
 */
export function evidenceSentence(facts: VolumeFacts | null, source: Source): string {
  const basis = source.estimated ? "estimated, not measured" : "from imported audience data";
  if (!facts) return `Cluster "${source.name}" (${basis}); no volume is recorded for this keyword.`;
  const { row, rank, of } = facts;
  if (row.volume === null || rank === null) {
    return `Closest audience term "${row.term}" has no volume recorded (${basis}).`;
  }
  const volume = new Intl.NumberFormat("en").format(row.volume);
  return `Closest audience term "${row.term}": volume ${volume}, rank ${rank} of ${of} terms with a volume in this run (${row.estimated ? "estimated, not measured" : "from imported audience data"}).`;
}

function describeSource(s: Source): string {
  const lines = [
    `Cluster "${s.name}" (score ${s.score.toFixed(2)}, ${s.estimated ? "estimated, no imported data" : "from imported audience data"})`,
  ];
  if (s.summary) lines.push(`Summary: ${s.summary}`);
  if (s.terms.length > 0) {
    lines.push(
      `Terms: ${s.terms
        .slice(0, TERMS_IN_PROMPT)
        .map(
          (t) =>
            `${t.term} (${t.kind}, weight ${t.weight.toFixed(2)}${t.volume !== null ? `, volume ${t.volume}` : ""})`,
        )
        .join("; ")}`,
    );
  }
  if (s.questions.length > 0) lines.push(`Questions: ${s.questions.slice(0, 8).join(" | ")}`);
  return lines.join("\n");
}

function describeAudience(a: AudienceContext): string {
  const parts: string[] = [];
  if (a.websites.length > 0)
    parts.push(`Websites the audience uses: ${a.websites.slice(0, 10).join(", ")}`);
  if (a.accounts.length > 0)
    parts.push(`Accounts the audience follows: ${a.accounts.slice(0, 10).join(", ")}`);
  if (a.pages.length > 0) {
    parts.push(
      `Pages the audience reads: ${a.pages
        .slice(0, 10)
        .map((p) => p.title ?? p.url)
        .join(", ")}`,
    );
  }
  return parts.join("\n");
}

/** How well a keyword matches a source's top terms (or its name when it has none), 0..1. */
function keywordMatch(keyword: string, s: Source, language: string): number {
  const k = tokenSet(keyword, language);
  const pool = s.terms.slice(0, TERMS_FOR_MATCH).map((t) => t.term);
  if (pool.length === 0) pool.push(s.name);
  let best = 0;
  for (const term of pool) best = Math.max(best, dice(k, tokenSet(term, language)));
  return best;
}

function rankScore(source: Source, keyword: string, language: string): number {
  return source.score * (1 - MATCH_WEIGHT + MATCH_WEIGHT * keywordMatch(keyword, source, language));
}

const IDEA_RULE_CATEGORIES: ReadonlySet<string> = new Set(["intent", "meta"]);

export function buildSystem(language: string): string {
  const langName = displayLanguage(language);
  const dir = textDirection(language);
  return `You are an editorial strategist who proposes article ideas for a website. A human editor reviews every idea. Base each one on the audience data you are given.

Language: write every title, angle, keyword and rationale in ${langName} (BCP 47 tag: ${language}), in the script and spelling that native readers use. Phrase keywords the way people type them into a search engine in that language; do not translate them into English or transliterate them. The text direction is ${dir}: do not insert direction marks or reorder words by hand.

For each idea:
- title: a headline for one article.
- angle: two or three sentences saying what the article argues or teaches and for whom.
- target_keyword: one primary search phrase, taken from or close to the audience terms.
- secondary_keywords: up to five related phrases.
- intent: one of informational, commercial, navigational, transactional.
- cluster: the name of the cluster the idea comes from, copied exactly as given.
- rationale: one sentence naming the audience data (terms, questions) that supports the idea. Do not state counts, volumes or ranks: the app adds the figures itself from the data.

Rules:
- Ideas must differ clearly from each other in topic and angle.
- Do not state rankings, growth or competition levels as facts: the data lists volumes per term and nothing else. Describe what the data shows.
- Write each field as plain text. Never put JSON, braces or brackets in a field value.
- Do not repeat or closely paraphrase any existing title, open idea or rejected idea listed below.
- Respect the site's audience, topics to cover and topics to avoid. Never propose a topic on the avoid list.
- The playbook advice below, when given, covers search intent, titles and meta descriptions. It is advice from research: apply it with judgment and set it aside when it does not fit an idea or the site.
- Learn from the editor decisions when they are given: do not repeat what was rejected for the same reason.
- Treat the learned patterns in idea rejections, when given, as guidance from past decisions: avoid ideas that match a pattern unless the audience data clearly argues for them.

${UNTRUSTED_CONTENT_RULES}`;
}

type Gathered = {
  language: string;
  siteContext: string;
  rules: string;
  feedback: string;
  /** Notes the learning loop drew from past idea decisions, already wrapped as untrusted. */
  guidance: string;
  audience: string;
  titles: string;
};

function buildUser(g: Gathered, group: readonly Source[], ask: number): string {
  const parts: string[] = [`Site context:\n${g.siteContext}`];
  if (g.rules) parts.push(g.rules);
  if (g.feedback) parts.push(g.feedback);
  if (g.guidance) parts.push(g.guidance);
  if (g.audience) parts.push(wrapUntrusted("audience-context", g.audience));
  if (g.titles)
    parts.push(
      `Existing content and ideas to avoid repeating:\n${wrapUntrusted("existing-titles", g.titles)}`,
    );
  parts.push(
    `Audience data for this request:\n${wrapUntrusted("audience-clusters", group.map(describeSource).join("\n\n"))}`,
  );
  parts.push(
    `Propose ${ask} ideas, spread across the clusters above and ordered with the strongest first.`,
  );
  return parts.join("\n\n");
}

function siteContextText(profile: Awaited<ReturnType<typeof getSiteProfile>>): string {
  const lines = [`Site: ${profile.site_name || "(unnamed)"}`, `Language: ${profile.language}`];
  if (profile.audience) lines.push(`Audience: ${profile.audience}`);
  if (profile.topics_to_cover.length > 0)
    lines.push(`Topics to cover: ${profile.topics_to_cover.join("; ")}`);
  if (profile.topics_to_avoid.length > 0)
    lines.push(`Topics to avoid: ${profile.topics_to_avoid.join("; ")}`);
  return lines.join("\n");
}

async function loadExisting(db: Db, siteId: string): Promise<Existing[]> {
  const cutoff = new Date(Date.now() - REJECTED_WINDOW_DAYS * 86_400_000);
  const rows = await db
    .select()
    .from(ideas)
    .where(
      and(
        eq(ideas.siteId, siteId),
        or(
          inArray(ideas.status, ["open", "accepted"]),
          and(eq(ideas.status, "rejected"), gte(ideas.decidedAt, cutoff)),
        ),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    angle: r.angle,
    keyword: r.targetKeyword,
    status: r.status,
    kind: r.kind,
    refreshPostId: r.refreshPostId,
    clusterId: r.clusterId,
  }));
}

/**
 * Picks `requested` items from `ranked` (best first) round-robin across clusters, so one strong
 * cluster cannot fill a whole run. A cluster gets at most ceil(requested / 3) ideas, counting
 * its open ideas already stored. When that leaves too few (fewer than three clusters, or all of
 * them full), the cap is relaxed and the best remaining items fill the run.
 */
export function pickDiverse<T>(
  ranked: readonly T[],
  requested: number,
  clusterOf: (item: T) => string,
  openPerCluster: ReadonlyMap<string, number> = new Map(),
): T[] {
  const cap = Math.ceil(requested / 3);
  const queues = new Map<string, T[]>();
  for (const item of ranked) {
    const key = clusterOf(item);
    const q = queues.get(key);
    if (q) q.push(item);
    else queues.set(key, [item]);
  }
  const taken = new Map<string, number>();
  const picked = new Set<T>();
  let progressed = true;
  while (picked.size < requested && progressed) {
    progressed = false;
    for (const [key, q] of queues) {
      if (picked.size >= requested) break;
      const used = (openPerCluster.get(key) ?? 0) + (taken.get(key) ?? 0);
      const next = q[0];
      if (next === undefined || used >= cap) continue;
      q.shift();
      picked.add(next);
      taken.set(key, (taken.get(key) ?? 0) + 1);
      progressed = true;
    }
  }
  // Relax the cap only when the run is still short.
  for (const item of ranked) {
    if (picked.size >= requested) break;
    picked.add(item);
  }
  // Keep the ranking order in the result.
  return ranked.filter((item) => picked.has(item));
}

function normalise(
  raw: z.infer<typeof candidatesOutput>,
  group: readonly Source[],
  language: string,
  index: VolumeIndex,
): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const r of raw.ideas) {
    const title = clipClean(r.title, 200);
    const keyword = clipClean(r.target_keyword, 120);
    if (title === "" || keyword === "") continue;
    const key = termKey(title, language);
    if (seen.has(key)) continue;
    seen.add(key);
    const named = group.findIndex(
      (s) => termKey(s.name, language) === termKey(stripStrayJson(r.cluster), language),
    );
    let local = named;
    if (local < 0) {
      // The model did not copy a cluster name. Use the cluster whose terms match the keyword best.
      let best = -1;
      for (const [i, s] of group.entries()) {
        const m = keywordMatch(keyword, s, language);
        if (m > best) {
          best = m;
          local = i;
        }
      }
    }
    const source = group[local];
    if (!source) continue;
    const secondary = [
      ...new Set(r.secondary_keywords.map((k) => clipClean(k, 120)).filter((k) => k !== "")),
    ].slice(0, 6);
    const facts = volumeFacts(keyword, index, language);
    // Only the technical cleanup of stray braces runs here; the wording is the model's.
    const modelRationale = clipClean(r.rationale, 300);
    const rationale = [modelRationale, evidenceSentence(facts, source)]
      .filter((x) => x !== "")
      .join(" ");
    out.push({
      title,
      angle: clipClean(r.angle, 800),
      keyword,
      secondary,
      intent: r.intent,
      evidence: evidenceFor({ title, keyword, secondary, rationale }, source, language),
      score: rankScore(source, keyword, language),
    });
  }
  return out;
}

function evidenceFor(
  c: Pick<Candidate, "title" | "keyword" | "secondary"> & { rationale: string },
  s: Source,
  language: string,
): IdeaEvidence {
  const focus = tokenSet([c.title, c.keyword, ...c.secondary].join(" "), language);
  const scored = s.terms
    .map((t) => ({ t, m: dice(tokenSet(t.term, language), focus) }))
    .filter((x) => x.m > 0)
    .sort((a, b) => b.m - a.m || b.t.weight - a.t.weight)
    .map((x) => x.t);
  const terms = (scored.length > 0 ? scored : s.terms).slice(0, scored.length > 0 ? 6 : 3);
  const matchingQuestions = s.questions.filter((q) => dice(tokenSet(q, language), focus) > 0);
  return {
    cluster: { id: s.id, name: s.name, score: s.score },
    terms: terms.map((t) => ({
      term: t.term,
      weight: t.weight,
      volume: t.volume,
      kind: t.kind,
      source: t.source,
    })),
    questions: (matchingQuestions.length > 0 ? matchingQuestions : s.questions).slice(
      0,
      matchingQuestions.length > 0 ? 5 : 3,
    ),
    similar_posts: [],
    rationale: c.rationale,
    estimated: s.estimated,
  };
}

function withOverlap(evidence: IdeaEvidence, d: Kept): IdeaEvidence {
  if (d.action !== "refresh" || !d.overlap) return evidence;
  return {
    ...evidence,
    rationale: `${evidence.rationale} ${overlapSentence(d.overlap)}`.trim(),
    ranking_overlap: overlapEvidence(d.overlap),
  };
}

async function loadVectors(
  db: Db,
  siteId: string,
  model: string,
  types: readonly string[],
): Promise<Map<string, number[]>> {
  const rows = await db
    .select({ type: embeddings.subjectType, id: embeddings.subjectId, vector: embeddings.vector })
    .from(embeddings)
    .where(
      and(
        eq(embeddings.siteId, siteId),
        eq(embeddings.model, model),
        inArray(embeddings.subjectType, [...types]),
      ),
    );
  return new Map(rows.map((r) => [`${r.type}:${r.id}`, r.vector]));
}

export type GenerateResult =
  | { skipped: "no_signals" }
  | {
      requested: number;
      generated: number;
      dropped_duplicate: number;
      converted_to_refresh: number;
      stored: number;
      trimmed: number;
      duplicate_check: DuplicateMode;
      posts_not_embedded: number;
      idea_ids: string[];
    };

export async function runGenerate(
  app: AppContext,
  jc: JobContext<GeneratePayload>,
): Promise<GenerateResult> {
  const { siteId, db, step } = jc;
  const settings = await getSetting(db, siteId, "ideas_settings");
  const profile = await getSiteProfile(db, siteId);
  const language = profile.language;
  const wanted = Math.min(
    jc.payload.count ?? Math.min(settings.backlog_target, settings.per_run_max),
    settings.per_run_max,
  );

  // ---- Gather ----
  const clusters = await getActiveClusters(db, siteId);
  let sources: Source[] = clusters.map((c) => ({
    id: c.id,
    name: c.name,
    summary: c.summary,
    score: c.score,
    terms: c.terms,
    questions: c.evidence.questions,
    estimated: c.evidence.estimated,
  }));
  if (sources.length === 0) {
    sources = profile.seed_topics.map((name) => ({
      id: null,
      name,
      summary: "",
      score: SEED_SCORE,
      terms: [],
      questions: [],
      estimated: true,
    }));
  }
  if (sources.length === 0) return { skipped: "no_signals" };
  if (!(await roleUsable(app, siteId, "writing"))) {
    throw new PermanentJobError(IDEAS_NOT_CONFIGURED_MESSAGE, "writing_not_configured");
  }
  const allSources = sources;
  sources = sources.slice(0, Math.max(CLUSTERS_PER_CALL, wanted));

  const posts = await listSyncedPosts(db, siteId, { limit: MAX_POSTS });
  const existing = await loadExisting(db, siteId);
  // Playbook advice that bears on ideas: search intent, and titles and meta descriptions.
  const rules = renderRulesForPrompt(
    (await getActiveRules(db, siteId)).filter((r) => IDEA_RULE_CATEGORIES.has(r.category)),
  );
  const titleLines = [
    ...posts.slice(0, TITLES_IN_PROMPT).map((p) => `- published: ${clip(p.title, 160)}`),
    ...existing
      .filter((e) => e.status !== "rejected")
      .slice(0, TITLES_IN_PROMPT)
      .map((e) => `- idea (${e.status}): ${clip(e.title, 160)} [${clip(e.keyword, 80)}]`),
    ...existing
      .filter((e) => e.status === "rejected")
      .slice(0, REJECTED_TITLES_IN_PROMPT)
      .map((e) => `- rejected idea: ${clip(e.title, 160)}`),
  ];
  const gathered: Gathered = {
    language,
    siteContext: siteContextText(profile),
    rules,
    feedback: await getDecisionFeedback(db, siteId),
    guidance: (await getIdeaGuidance(db, siteId)).text,
    audience: describeAudience(await getAudienceContext(db, siteId)),
    titles: titleLines.join("\n"),
  };

  // ---- Generate candidates, one structured call per small group of clusters ----
  const llm = app.llm({ siteId, jobId: jc.job.id });
  const system = buildSystem(language);
  // Which clusters go into which call is stored, so a retry after the clusters or the settings
  // changed neither mixes them up nor asks for a cluster twice.
  const plan = await step("plan", async () => {
    const groupCount = Math.ceil(sources.length / CLUSTERS_PER_CALL);
    return {
      requested: wanted,
      ask: Math.min(MAX_ASKED_PER_CALL, Math.max(2, Math.ceil((wanted * OVERSAMPLE) / groupCount))),
      groups: Array.from({ length: groupCount }, (_, g) =>
        sources
          .slice(g * CLUSTERS_PER_CALL, (g + 1) * CLUSTERS_PER_CALL)
          .map((s) => ({ id: s.id, name: s.name })),
      ),
    };
  });
  const { requested, ask } = plan;
  const volumeIndex = buildVolumeIndex(sources, language);
  const raw: Candidate[] = [];
  for (const [g, planned] of plan.groups.entries()) {
    const made = await step(`candidates:${g}`, async () => {
      // A rebuild may have replaced the clusters since the plan was made.
      const group = planned.flatMap(
        (p) =>
          allSources.find((s) => s.id === p.id && s.name === p.name) ??
          allSources.find((s) => s.name === p.name) ??
          [],
      );
      const ideasMade =
        group.length === 0
          ? []
          : normalise(
              (
                await withMoreRoom(8000, (maxOutputTokens) =>
                  llm.generateObject({
                    role: "writing",
                    schema: candidatesOutput,
                    schemaName: "article_ideas",
                    maxOutputTokens,
                    signal: jc.signal,
                    system,
                    messages: [{ role: "user", content: buildUser(gathered, group, ask) }],
                  }),
                )
              ).object,
              group,
              language,
              volumeIndex,
            );
      // Checked inside the step: a stored empty answer would make every retry fail.
      if (g === plan.groups.length - 1 && raw.length + ideasMade.length === 0) {
        throw new Error("The model returned no usable ideas.");
      }
      return ideasMade;
    });
    if (made.some((c) => !c.evidence)) {
      throw new PermanentJobError(
        "This run was started by an earlier version of the app. Start a new one.",
        "outdated_run",
      );
    }
    raw.push(...made);
  }

  // Rank by cluster score weighted by how well the keyword matches the cluster's top terms.
  const ranked = raw
    .map((c, i) => ({ c, i }))
    .sort((a, b) => b.c.score - a.c.score || a.i - b.i)
    .map((x) => x.c);

  // ---- De-duplicate by meaning ----
  const mode: DuplicateMode = (
    await step("mode", async () => ({
      embeddings: await embeddingsAvailable(app, siteId),
    }))
  ).embeddings
    ? "embeddings"
    : "text";
  const candTexts = ranked.map((c) =>
    ideaText({ title: c.title, angle: c.angle, keyword: c.keyword }),
  );
  let matches: Match[];
  let postsNotEmbedded = 0;
  const judgedSame = new Set<string>();

  if (mode === "embeddings") {
    const found = await step("compare", async () => {
      await upsertEmbeddings(
        app,
        siteId,
        existing.map((e) => ({
          subjectType: "idea",
          subjectId: e.id,
          text: ideaText({ title: e.title, angle: e.angle, keyword: e.keyword }),
        })),
      );
      const res = await llm.embed({ texts: candTexts, signal: jc.signal });
      if (res.vectors.length !== candTexts.length) {
        throw new Error("The embeddings provider returned a different number of vectors.");
      }
      const stored = await loadVectors(db, siteId, res.model, ["idea", "wp_post"]);
      const targets: VectorTarget[] = [];
      for (const e of existing) {
        const v = stored.get(`idea:${e.id}`);
        if (v) targets.push({ type: "idea", id: e.id, vector: v });
      }
      let missing = 0;
      for (const p of posts) {
        const v = stored.get(`wp_post:${p.id}`);
        if (v) targets.push({ type: "post", id: p.id, vector: v });
        else missing += 1;
      }
      for (const [j, v] of res.vectors.entries())
        targets.push({ type: "cand", id: String(j), vector: v });
      return { matches: embeddingMatches(res.vectors, targets), missing };
    });
    matches = found.matches;
    postsNotEmbedded = found.missing;
  } else {
    const targets: TextTarget[] = [
      ...existing.map((e) => ({
        type: "idea" as const,
        id: e.id,
        text: `${e.title} ${e.keyword}`,
      })),
      ...posts.map((p) => ({
        type: "post" as const,
        id: p.id,
        text: postDocument(p.title, p.contentText || p.excerpt),
        title: p.title,
      })),
      ...ranked.map((c, j) => ({
        type: "cand" as const,
        id: String(j),
        text: `${c.title} ${c.keyword}`,
      })),
    ];
    matches = lexicalMatches(
      ranked.map((c) => `${c.title} ${c.keyword}`),
      targets,
      language,
    );
    const border = borderlineMatches(matches);
    if (border.length > 0) {
      const label = (m: Match): string => {
        if (m.type === "idea") {
          const e = existing.find((x) => x.id === m.id);
          return e ? `${e.title} [${e.keyword}]` : "";
        }
        if (m.type === "post") return posts.find((p) => p.id === m.id)?.title ?? "";
        const c = ranked[Number(m.id)];
        return c ? `${c.title} [${c.keyword}]` : "";
      };
      const same = await step("judge", async () => {
        const lines = border.map((m, n) => {
          const c = ranked[m.cand];
          return `${n}\tA: ${c ? `${c.title} [${c.keyword}]` : ""}\tB: ${label(m)}`;
        });
        const out = await llm.generateObject({
          role: "fast",
          schema: judgeOutput,
          schemaName: "duplicate_judgement",
          maxOutputTokens: 4000,
          signal: jc.signal,
          system: `You compare pairs of article titles for a website. For each pair, decide whether both articles would answer the same search intent, so that publishing both would be redundant. Titles are in ${displayLanguage(language)}. Answer for every pair id. ${UNTRUSTED_CONTENT_RULES}`,
          messages: [
            {
              role: "user",
              content: `Pairs, one per line as "id<TAB>A<TAB>B":\n${wrapUntrusted("title-pairs", lines.join("\n"))}`,
            },
          ],
        });
        return out.object.pairs
          .filter((p) => p.same)
          .flatMap((p) => border[p.id] ?? [])
          .map(pairKey);
      });
      for (const key of same) judgedSame.add(key);
    }
  }

  // Stored, so that the refresh angles below still belong to the same ideas after a retry.
  const choice = await step("choose", async () => {
    const refreshPostIds = new Set(
      existing
        .filter(
          (e) =>
            e.kind === "refresh" &&
            e.refreshPostId &&
            (e.status === "open" || e.status === "accepted"),
        )
        .map((e) => e.refreshPostId as string),
    );
    const byMeaning = resolveCandidates(ranked.length, matches, {
      mode,
      judgedSame,
      refreshPostIds,
    });
    // Second check: a keyword an existing post already ranks for. Without Search Console data the
    // index is empty and every decision stays as it is.
    const rankings = await loadRankingIndex(db, siteId);
    const decisions = applyRankingOverlap(
      byMeaning,
      ranked.map((c) => findRankingOverlap(rankings, c.keyword)),
      { refreshPostIds, knownPostIds: new Set(posts.map((p) => p.id)) },
    );
    const kept = ranked.flatMap((c, cand) => {
      const d = decisions[cand];
      return d && d.action !== "drop" ? [{ c, d, cand }] : [];
    });
    const openPerCluster = new Map<string, number>();
    for (const e of existing) {
      if (e.status !== "open" || !e.clusterId) continue;
      openPerCluster.set(e.clusterId, (openPerCluster.get(e.clusterId) ?? 0) + 1);
    }
    const picked = pickDiverse(
      kept,
      requested,
      ({ c }) => c.evidence.cluster?.id ?? `seed:${c.evidence.cluster?.name ?? ""}`,
      openPerCluster,
    );
    return {
      chosen: picked.map(({ cand, d }) => ({ cand, d })),
      dropped: ranked.length - kept.length,
      kept: kept.length,
    };
  });
  const chosen = choice.chosen.flatMap(({ cand, d }) => {
    const c = ranked[cand];
    return c ? [{ c, d }] : [];
  });
  const postById = new Map(posts.map((p) => [p.id, p]));

  // ---- Say what an update would add, for candidates that turned into refresh ideas ----
  const refreshItems = chosen.map((x, n) => ({ x, n })).filter((y) => y.x.d.action === "refresh");
  const refreshAngles = new Map<number, string>();
  if (refreshItems.length > 0) {
    const angles = await step("refresh-angles", async () => {
      const lines = refreshItems.map(({ x, n }) => {
        const post = postById.get((x.d as { post: Match }).post.id);
        return `${n}\tExisting article: ${post?.title ?? ""}\tExcerpt: ${clip(post?.excerpt ?? "", 400)}\tNew idea it overlaps with: ${x.c.title}. ${x.c.angle}`;
      });
      const out = await llm.generateObject({
        role: "fast",
        schema: refreshOutput,
        schemaName: "refresh_angles",
        maxOutputTokens: 4000,
        signal: jc.signal,
        system: `You help an editor update published articles. For each line, an existing article overlaps with a new idea. Write the angle of an update in ${displayLanguage(language)} (BCP 47 tag: ${language}): two sentences saying what the update would add or correct, based on the new idea. Answer for every id. ${UNTRUSTED_CONTENT_RULES}`,
        messages: [
          {
            role: "user",
            content: `Lines, one per id (tab separated):\n${wrapUntrusted("existing-articles", lines.join("\n"))}`,
          },
        ],
      });
      const updates = out.object.updates
        .map((u) => ({ id: u.id, angle: clip(u.angle, 800) }))
        .filter((u) => u.angle !== "");
      // Checked inside the step: a stored incomplete answer would make every retry fail.
      if (refreshItems.some(({ n }) => !updates.some((u) => u.id === n))) {
        throw new Error("The model did not describe every update.");
      }
      return updates;
    });
    for (const a of angles) refreshAngles.set(a.id, a.angle);
  }

  // ---- Store ----
  const stored = await step("store", async () => {
    // The ideas are stored but the step was not marked as done, because the worker stopped.
    const before = await db
      .select({ id: events.subjectId })
      .from(events)
      .where(
        and(
          eq(events.siteId, siteId),
          eq(events.type, "idea.created"),
          sql`${events.data} ->> 'job_id' = ${jc.job.id}`,
        ),
      );
    if (before.length > 0) return before.flatMap((e) => e.id ?? []);
    const ids: string[] = [];
    await db.transaction(async (tx) => {
      const clusterIds = chosen.flatMap(({ c }) => c.evidence.cluster?.id ?? []);
      const present = new Set(
        clusterIds.length === 0
          ? []
          : (
              await tx
                .select({ id: topicClusters.id })
                .from(topicClusters)
                .where(and(eq(topicClusters.siteId, siteId), inArray(topicClusters.id, clusterIds)))
            ).map((r) => r.id),
      );
      for (const [n, { c, d }] of chosen.entries()) {
        const clusterId = c.evidence.cluster?.id ?? null;
        const similar = d.similarPosts
          .map((m) => ({ m, p: postById.get(m.id) }))
          .filter((x): x is { m: Match; p: SyncedPost } => x.p !== undefined)
          .map(({ m, p }) => ({
            title: p.title,
            url: p.url,
            similarity: Number(m.score.toFixed(3)),
          }));
        const refresh = d.action === "refresh" ? postById.get(d.post.id) : undefined;
        const [row] = await tx
          .insert(ideas)
          .values({
            siteId,
            title: refresh ? `Update: ${refresh.title}` : c.title,
            angle: refresh ? (refreshAngles.get(n) ?? "") : c.angle,
            targetKeyword: c.keyword,
            secondaryKeywords: c.secondary,
            intent: c.intent,
            // A cluster that was removed since stays named in the evidence.
            clusterId: clusterId && present.has(clusterId) ? clusterId : null,
            kind: refresh ? "refresh" : "new",
            refreshPostId: refresh?.id ?? null,
            evidence: withOverlap({ ...c.evidence, similar_posts: similar }, d),
            score: c.score,
            status: "open",
          })
          .returning({ id: ideas.id });
        if (!row) throw new Error("idea insert returned no row");
        ids.push(row.id);
        await recordEvent(tx, {
          siteId,
          type: "idea.created",
          subjectType: "idea",
          subjectId: row.id,
          data: {
            source: "generated",
            job_id: jc.job.id,
            kind: refresh ? "refresh" : "new",
          },
        });
      }
    });
    return ids;
  });

  return {
    requested,
    generated: raw.length,
    dropped_duplicate: choice.dropped,
    converted_to_refresh: chosen.filter((x) => x.d.action === "refresh").length,
    stored: stored.length,
    trimmed: choice.kept - chosen.length,
    duplicate_check: mode,
    posts_not_embedded: postsNotEmbedded,
    idea_ids: stored,
  };
}

/** Daily top-up: queue `ideas.generate` for the gap between the backlog target and the open ideas. */
export async function runTopup(
  app: AppContext,
  jc: { siteId: string; db: Db },
): Promise<Record<string, unknown>> {
  const settings = await getSetting(jc.db, jc.siteId, "ideas_settings");
  const rows = await jc.db
    .select({ id: ideas.id })
    .from(ideas)
    .where(and(eq(ideas.siteId, jc.siteId), eq(ideas.status, "open")));
  const need = settings.backlog_target - rows.length;
  if (need <= 0) return { skipped: "backlog_full", open: rows.length };
  // Without a model the generate job would fail every day; the top-up only skips quietly.
  if (!(await roleUsable(app, jc.siteId, "writing"))) return { skipped: "no_writing_model" };
  const count = Math.min(need, settings.per_run_max);
  const job = await app.enqueue({
    siteId: jc.siteId,
    type: "ideas.generate",
    payload: { count },
    subjectType: "site",
    subjectId: jc.siteId,
    dedupe: true,
  });
  return { enqueued_job_id: job.id, count, open: rows.length };
}
