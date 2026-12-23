import {
  MAX_WATCHED_SOURCES,
  type ResearchState,
  type SourceAction,
  type SourceRunReport,
  type SourceSuggestion,
  type SourceSuggestionStatus,
  sourceRunReportSchema,
  type WatchEntry,
  watchEntrySchema,
} from "@scp/shared/playbook";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { jobs, sourceSuggestions } from "../../db/schema.js";
import { PermanentJobError } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import { roleCanSearch, roleUsable } from "../../lib/roles.js";
import { getSetting, setSetting } from "../../settings/store.js";
import { notify } from "../notifications/service.js";
import type { AppContext } from "../types.js";
import { loadFeed, loadPage, normalizeUrl } from "./pages.js";
import { SOURCES_PER_RUN, SOURCES_SYSTEM, sourcesPrompt, sourcesSchema } from "./prompts.js";
import { answerFailure } from "./research.js";
import { listWatchedPages, lockPlaybook, PlaybookError } from "./store.js";

/**
 * Keeps the watch list of playbook research current. One model call with web search suggests
 * sources to add and to remove, plain code checks each one, and a person accepts or rejects it.
 * Nothing here changes the list without that decision.
 */

export const SOURCES_JOB = "playbook.sources";
const MAX_SEARCHES = 8;
const MAX_OUTPUT_TOKENS = 8_000;
const MAX_REASON_CHARS = 600;
/** Rejected suggestions named in the prompt, newest first. The check in code knows all of them. */
const REJECTED_IN_PROMPT = 100;

export const NOT_LISTED_AS_OFFICIAL =
  "Added as outside data, because the list has no official page on this host. If it is the provider's own page, you can change the authority after you accept it.";

type NewSuggestion = WatchEntry & { action: SourceAction; reason: string };
type Dropped = SourceRunReport["dropped"][number];

/** Why the search for sources cannot run now, or null. Used by the route (409) and the job. */
export async function sourceSearchNotConfigured(
  ctx: Pick<AppContext, "db" | "config" | "adapters">,
  siteId: string,
): Promise<{ error: string; role: "research"; message: string } | null> {
  if (!(await roleUsable(ctx, siteId, "research"))) {
    return {
      error: "research_not_configured",
      role: "research",
      message:
        "Looking for sources needs a model for the research role. In Settings, choose one and add its API key.",
    };
  }
  if (await roleCanSearch(ctx, siteId, "research")) return null;
  return {
    error: "source_search_not_configured",
    role: "research",
    message:
      "Looking for sources needs web search, and the provider of the research role does not offer it. In Settings, choose another provider for this role. Playbook research itself works without web search.",
  };
}

const hostOf = (url: string) => new URL(url).hostname;

/**
 * The hosts whose pages may be suggested as official: exactly those of official pages on the
 * list. Feeds do not count, because a feed can sit on a host that serves anyone's feed. The check
 * matters because an official source can back a must rule.
 */
function officialHosts(list: readonly WatchEntry[]): Set<string> {
  return new Set(
    list.filter((e) => e.authority === "official" && e.type === "page").map((e) => hostOf(e.url)),
  );
}

/** Whether the source loads and has something to read. Returns where it answered from. */
async function openSource(
  entry: Pick<WatchEntry, "url" | "type">,
): Promise<{ finalUrl: string } | { error: string }> {
  const loaded = entry.type === "feed" ? await loadFeed(entry.url) : await loadPage(entry.url);
  if (!loaded.ok) return { error: loaded.error };
  if ("items" in loaded && loaded.items.length === 0) return { error: "The feed has no items." };
  return { finalUrl: loaded.finalUrl };
}

/** The suggestions of an answer that may be stored, and what was dropped with the reason. */
export async function checkSuggestions(
  answer: z.infer<typeof sourcesSchema>,
  known: {
    list: readonly WatchEntry[];
    decided: readonly { action: SourceAction; urlKey: string; status: SourceSuggestionStatus }[];
  },
): Promise<{ suggestions: NewSuggestion[]; dropped: Dropped[] }> {
  const suggestions: NewSuggestion[] = [];
  const dropped: Dropped[] = [];
  const listed = new Map(known.list.map((e) => [normalizeUrl(e.url), e]));
  const official = officialHosts(known.list);
  const waiting = new Set(known.decided.filter((d) => d.status === "pending").map((d) => d.urlKey));
  const rejected = new Set(
    known.decided.filter((d) => d.status === "rejected").map((d) => `${d.action} ${d.urlKey}`),
  );

  /** The reason both kinds of suggestion can be refused for, or null. */
  const refusal = (action: SourceAction, key: string, position: number): string | null => {
    if (position >= SOURCES_PER_RUN) return `A run suggests at most ${SOURCES_PER_RUN}.`;
    if (waiting.has(key)) return "A suggestion for this address already waits for a decision.";
    if (rejected.has(`${action} ${key}`)) return "A person rejected this before.";
    return null;
  };

  for (const [i, { reason, ...source }] of answer.additions.entries()) {
    const drop = (why: string) =>
      dropped.push({ action: "add", url: source.url, title: source.title, reason: why });
    const parsed = watchEntrySchema.safeParse({
      ...source,
      url: source.url.trim(),
      categories: [...new Set(source.categories)],
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      drop(`Not a valid source (${issue?.path.join(".")}: ${issue?.message}).`);
      continue;
    }
    const entry = parsed.data;
    const key = normalizeUrl(entry.url);
    const refused = refusal("add", key, i);
    if (refused || listed.has(key)) {
      drop(refused ?? "Already on the list.");
      continue;
    }
    const opened = await openSource(entry);
    if ("error" in opened) {
      drop(`It could not be read: ${opened.error}`);
      continue;
    }
    const same = listed.get(normalizeUrl(opened.finalUrl));
    if (same) {
      drop(`It leads to a source on the list: ${same.title}.`);
      continue;
    }
    // Both the address and the page it leads to, so a redirect cannot borrow an official host.
    const isOfficial = [entry.url, opened.finalUrl].every((u) => official.has(hostOf(u)));
    const downgraded = entry.authority === "official" && !isOfficial;
    waiting.add(key);
    suggestions.push({
      ...entry,
      action: "add",
      authority: downgraded ? "geo" : entry.authority,
      reason: [reason.trim().slice(0, MAX_REASON_CHARS), downgraded ? NOT_LISTED_AS_OFFICIAL : ""]
        .filter((x) => x !== "")
        .join(" "),
    });
  }

  for (const [i, { url, reason }] of answer.removals.entries()) {
    const key = normalizeUrl(url.trim());
    const entry = listed.get(key);
    const refused = entry ? refusal("remove", key, i) : "Not on the list.";
    if (!entry || refused) {
      dropped.push({
        action: "remove",
        url,
        title: entry?.title ?? url,
        reason: refused ?? "Not on the list.",
      });
      continue;
    }
    waiting.add(key);
    suggestions.push({
      ...entry,
      action: "remove",
      reason: reason.trim().slice(0, MAX_REASON_CHARS),
    });
  }
  return { suggestions, dropped };
}

export async function runSourceSearch(
  ctx: AppContext,
  job: {
    siteId: string;
    jobId: string;
    signal: AbortSignal;
    step: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  },
): Promise<Record<string, unknown>> {
  const { siteId, jobId, step } = job;
  const { db } = ctx;
  const missing = await sourceSearchNotConfigured(ctx, siteId);
  if (missing) throw new PermanentJobError(missing.message, missing.error);

  const list = await watchListState(db, siteId);
  const decided = await db
    .select()
    .from(sourceSuggestions)
    .where(eq(sourceSuggestions.siteId, siteId))
    .orderBy(desc(sourceSuggestions.createdAt));
  const lines = (status: SourceSuggestionStatus) =>
    decided.filter((d) => d.status === status).map((d) => `${d.action} | ${d.url} | ${d.title}`);

  const found = await step("search", async () => {
    try {
      const res = await ctx.llm({ siteId, jobId }).generateObject({
        role: "research",
        system: SOURCES_SYSTEM,
        schema: sourcesSchema,
        schemaName: "playbook_sources",
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        webSearch: { maxSearches: MAX_SEARCHES },
        signal: job.signal,
        messages: [
          {
            role: "user",
            content: sourcesPrompt({
              today: new Date().toISOString().slice(0, 10),
              list,
              waiting: lines("pending"),
              rejected: lines("rejected").slice(0, REJECTED_IN_PROMPT),
            }),
          },
        ],
      });
      if (res.searchesUsed === 0) {
        // "Nothing to suggest" from memory would look like a finished search.
        throw new PermanentJobError(
          "The model answered without searching the web, so nothing was checked. Try again.",
          "source_search_unusable",
        );
      }
      return { answer: res.object, searches: res.searchesUsed };
    } catch (err) {
      // Another attempt would pay for the same searches again.
      const message = answerFailure(err);
      if (message === null) throw err;
      throw new PermanentJobError(message, "source_search_unusable");
    }
  });

  const checked = await step("check", () => checkSuggestions(found.answer, { list, decided }));

  return step("save", async () => {
    const { suggestions, dropped } = checked;
    const stored =
      suggestions.length === 0
        ? []
        : await db
            .insert(sourceSuggestions)
            .values(suggestions.map((s) => ({ ...s, siteId, urlKey: normalizeUrl(s.url) })))
            .onConflictDoNothing()
            .returning({ id: sourceSuggestions.id });
    if (stored.length > 0) {
      await notify(db, {
        siteId,
        kind: "source_suggestions_pending",
        subjectType: "job",
        subjectId: jobId,
        payload: { count: stored.length },
      });
    }
    const report: SourceRunReport = {
      searches: found.searches,
      suggested: stored.length,
      dropped,
    };
    return { report };
  });
}

/** The watch list with what the last research run saw of each source. */
export async function watchListState(db: Db, siteId: string): Promise<ResearchState["watch_list"]> {
  const list = await getSetting(db, siteId, "research_watch_list");
  const rows = new Map((await listWatchedPages(db, siteId)).map((r) => [r.url, r]));
  return list.map((e) => {
    const row = rows.get(e.url);
    return {
      ...e,
      last_checked_at: row?.lastCheckedAt?.toISOString() ?? null,
      last_changed_at: row?.lastChangedAt?.toISOString() ?? null,
      last_error: row?.lastError ?? null,
      failed_runs: row?.failedRuns ?? 0,
    };
  });
}

export async function pendingSources(db: Db, siteId: string): Promise<SourceSuggestion[]> {
  const rows = await db
    .select()
    .from(sourceSuggestions)
    .where(and(eq(sourceSuggestions.siteId, siteId), eq(sourceSuggestions.status, "pending")))
    .orderBy(asc(sourceSuggestions.createdAt), asc(sourceSuggestions.action));
  return rows.map(({ id, action, url, title, type, authority, categories, reason, createdAt }) => ({
    id,
    action,
    url,
    title,
    type,
    authority,
    categories,
    reason,
    created_at: createdAt.toISOString(),
  }));
}

/** The report of the last search for sources that finished, or null. */
export async function lastSourceRun(
  db: Db,
  siteId: string,
): Promise<ResearchState["last_source_run"]> {
  const [job] = await db
    .select({ result: jobs.result, finishedAt: jobs.finishedAt })
    .from(jobs)
    .where(and(eq(jobs.siteId, siteId), eq(jobs.type, SOURCES_JOB), eq(jobs.status, "succeeded")))
    .orderBy(desc(jobs.finishedAt))
    .limit(1);
  const parsed = z.object({ report: sourceRunReportSchema }).safeParse(job?.result);
  if (!job?.finishedAt || !parsed.success) return null;
  return { finished_at: job.finishedAt.toISOString(), report: parsed.data.report };
}

/**
 * Accepts or rejects one suggestion. Accepting changes the watch list; when the list already is
 * as suggested (a person edited it meanwhile) it stays as it is.
 */
export async function decideSource(
  db: Db,
  siteId: string,
  id: string,
  accept: boolean,
  actorUserId: string | null,
): Promise<SourceSuggestionStatus> {
  return db.transaction(async (tx) => {
    // One decision at a time, so two accepts cannot overwrite each other's list.
    await lockPlaybook(tx, siteId);
    const own = and(eq(sourceSuggestions.siteId, siteId), eq(sourceSuggestions.id, id));
    const [s] = await tx.select().from(sourceSuggestions).where(own);
    if (!s) throw new PlaybookError(404, "not_found", "There is no such suggestion.");
    if (s.status !== "pending") {
      throw new PlaybookError(409, "already_decided", "This suggestion has already been decided.");
    }
    if (accept) {
      const list = await getSetting(tx, siteId, "research_watch_list");
      const others = list.filter((e) => normalizeUrl(e.url) !== s.urlKey);
      const isListed = others.length < list.length;
      if (s.action === "add" && !isListed) {
        if (list.length >= MAX_WATCHED_SOURCES) {
          throw new PlaybookError(
            409,
            "watch_list_full",
            `The list is full (${MAX_WATCHED_SOURCES} sources). Remove one first, then accept this one.`,
          );
        }
        const { url, title, type, authority, categories } = s;
        const entry: WatchEntry = { url, title, type, authority, categories };
        await setSetting(tx, siteId, "research_watch_list", [...list, entry]);
      } else if (s.action === "remove" && isListed) {
        if (others.length === 0) {
          throw new PlaybookError(
            409,
            "watch_list_last",
            "This is the only source on the list. Add another one first.",
          );
        }
        await setSetting(tx, siteId, "research_watch_list", others);
      }
    }
    const status = accept ? "accepted" : "rejected";
    await tx
      .update(sourceSuggestions)
      .set({ status, decidedAt: new Date(), decidedBy: actorUserId })
      .where(own);
    await recordEvent(tx, {
      siteId,
      type: `playbook.source_suggestion_${status}`,
      subjectType: "source_suggestion",
      subjectId: s.id,
      actorUserId,
      data: { action: s.action, url: s.url },
    });
    return status;
  });
}
