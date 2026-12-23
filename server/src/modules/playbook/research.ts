import {
  type ResearchPage,
  type ResearchRunReport,
  type ResearchState,
  type Rule,
  researchRunReportSchema,
  type WatchEntry,
} from "@scp/shared/playbook";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { jobs } from "../../db/schema.js";
import { PermanentJobError } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import { roleUsable } from "../../lib/roles.js";
import { wrapUntrusted } from "../../lib/untrusted.js";
import { InvalidOutputError, ModelRefusalError, TruncatedOutputError } from "../../llm/errors.js";
import { getSetting } from "../../settings/store.js";
import { notify } from "../notifications/service.js";
import type { AppContext } from "../types.js";
import { type FeedItem, loadFeed, loadPage, normalizeUrl, textHash } from "./pages.js";
import { countsTowardLimit, planChanges, type ReadSource, readSchema } from "./plan.js";
import {
  PICK_SYSTEM,
  PICKS_PER_FEED,
  pickSchema,
  READ_SYSTEM,
  readPrompt,
  sourceText,
} from "./prompts.js";
import {
  getActiveRules,
  handEditedKeys,
  listWatchedPages,
  recordResearchRun,
  researchChanges,
  type WatchedPageUpdate,
} from "./store.js";

/**
 * Playbook research: reads the sources of the watch list (setting `research_watch_list`) and
 * proposes playbook changes when what they say has changed. No web search: finding new sources
 * is a separate job (`sources.ts`).
 *
 * - A page is loaded and compared with the text of the last run in plain code. Unchanged means
 *   no model call. New text goes to one call, which checks the rules that cite the page and
 *   proposes changes, each with a quote. Code drops a proposal whose quote is not on the page.
 * - A feed is read for new items. One cheap call picks the few worth reading; each is then read
 *   like a new page.
 * - The result is one proposal. A person decides every change.
 */

export const RESEARCH_JOB = "playbook.research";
/** The first run reads every page, one after another. */
export const RESEARCH_TIMEOUT_SECONDS = 3600;
export const researchPayloadSchema = z.object({}).passthrough();

export const RESEARCH_LIMITS = {
  /** Feed items older than this are never looked at. */
  itemMaxAgeDays: 60,
  itemsFirstRun: 10,
  itemsPerRun: 25,
  /** Item ids remembered per feed. */
  seenItems: 500,
  maxOutputTokens: 12_000,
  pickMaxOutputTokens: 2_000,
  /** Failures in a row after which the summary names the source. */
  repeatedFailures: 3,
} as const;

/** The message of a model failure that need not stop the run, or null when it must. */
export function answerFailure(err: unknown): string | null {
  return err instanceof InvalidOutputError ||
    err instanceof TruncatedOutputError ||
    err instanceof ModelRefusalError
    ? `The model's answer could not be used: ${err.message}`
    : null;
}

/** New feed items to look at: unseen, recent, capped. */
export function newItems(
  items: readonly FeedItem[],
  seen: readonly string[],
  firstRun: boolean,
  now: Date,
): { items: FeedItem[]; left: number } {
  const since = now.getTime() - RESEARCH_LIMITS.itemMaxAgeDays * 86_400_000;
  const known = new Set(seen);
  const fresh = items.filter(
    (i) => !known.has(i.id) && (i.date === null || Date.parse(i.date) >= since),
  );
  const max = firstRun ? RESEARCH_LIMITS.itemsFirstRun : RESEARCH_LIMITS.itemsPerRun;
  return { items: fresh.slice(0, max), left: Math.max(0, fresh.length - max) };
}

/**
 * Why research cannot run now, or null. Used by the route (409) and the job (permanent failure),
 * because schedules enqueue without the route.
 */
export async function researchNotConfigured(
  ctx: Pick<AppContext, "db" | "config" | "adapters">,
  siteId: string,
): Promise<{ error: string; role: "research" | "fast"; message: string } | null> {
  for (const role of ["research", "fast"] as const) {
    if (await roleUsable(ctx, siteId, role)) continue;
    return {
      error: "research_not_configured",
      role,
      message: `Research needs a model for the ${role} role. In Settings, choose one and add its API key.`,
    };
  }
  return null;
}

/** The report of the last run that finished, or null (also when it is stored in an older shape). */
export async function lastResearchRun(db: Db, siteId: string): Promise<ResearchState["last_run"]> {
  const [job] = await db
    .select({ result: jobs.result, finishedAt: jobs.finishedAt })
    .from(jobs)
    .where(and(eq(jobs.siteId, siteId), eq(jobs.type, RESEARCH_JOB), eq(jobs.status, "succeeded")))
    .orderBy(desc(jobs.finishedAt))
    .limit(1);
  const parsed = z.object({ report: researchRunReportSchema }).safeParse(job?.result);
  if (!job?.finishedAt || !parsed.success) return null;
  return { finished_at: job.finishedAt.toISOString(), report: parsed.data.report };
}

function summaryText(report: ResearchRunReport): string {
  const { pages, proposed } = report;
  const read = (s: ResearchPage["status"]) => pages.filter((p) => p.status === s).length;
  const count = (a: string) => proposed.filter((p) => p.action === a).length;
  const unsupported = report.checks.filter((c) => !c.supported).length;
  const stuck = pages.filter((p) => p.failed_runs >= RESEARCH_LIMITS.repeatedFailures);
  return [
    `Playbook research checked ${pages.length} sources: ${read("new")} read for the first time, ${read("changed")} changed, ${read("unchanged")} unchanged, ${read("failed")} failed.`,
    `Proposed: ${count("modify")} changed rules, ${count("add")} new, ${count("retire")} retired.`,
    unsupported > 0 ? `${unsupported} rule checks found no support on a cited page.` : "",
    stuck.length > 0 ? `Failing for several runs: ${stuck.map((p) => p.title).join(", ")}.` : "",
  ]
    .filter((line) => line !== "")
    .join(" ")
    .slice(0, 4000);
}

/** What one step did with one source. `read` is set when the model read new text of it. */
type SourceResult = {
  page: ResearchPage;
  finalUrl: string | null;
  read: Omit<ReadSource, "before"> | null;
};
type FeedResult = SourceResult & { items: FeedItem[]; seen: string[] };

export async function runResearch(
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
  const missingRole = await researchNotConfigured(ctx, siteId);
  if (missingRole) throw new PermanentJobError(missingRole.message, missingRole.error);
  const llm = ctx.llm({ siteId, jobId });
  const today = new Date().toISOString().slice(0, 10);

  const watchList = await getSetting(db, siteId, "research_watch_list");
  const maxRules = await getSetting(db, siteId, "playbook_max_rules");
  const notEnforced = (await getSetting(db, siteId, "playbook_not_enforced")).map((n) => n.claim);
  const stored = new Map((await listWatchedPages(db, siteId)).map((r) => [r.url, r]));
  const rules = await getActiveRules(db, siteId);
  const handEdited = await handEditedKeys(db, siteId);
  const pending = await researchChanges(db, siteId, "pending");
  const rejected = await researchChanges(db, siteId, "declined");

  const results: SourceResult[] = [];
  const plan = (current: readonly Rule[]) =>
    planChanges({
      current,
      sources: results.flatMap(({ read }) =>
        read ? [{ ...read, before: stored.get(read.url)?.text ?? null }] : [],
      ),
      handEdited,
      rejected,
      pending,
      maxRules,
      jobId,
      today,
    });

  type Source = Pick<WatchEntry, "url" | "title" | "authority" | "categories">;
  const pageOf = (
    { url, title, authority }: Source,
    kind: ResearchPage["kind"],
    status: ResearchPage["status"],
    note = "",
  ): ResearchPage => ({ url, title, kind, authority, status, error: null, failed_runs: 0, note });
  const failedPage = (source: Source, kind: ResearchPage["kind"], error: string): ResearchPage => ({
    ...pageOf(source, kind, "failed"),
    error,
    failed_runs: (stored.get(source.url)?.failedRuns ?? 0) + 1,
  });

  /** Loads one page, compares it, and has the model read what is new. */
  const readPage = async (source: Source, kind: "page" | "item"): Promise<SourceResult> => {
    const failed = (error: string) => ({
      page: failedPage(source, kind, error),
      finalUrl: null,
      read: null,
    });
    const loaded = await loadPage(source.url);
    if (!loaded.ok) return failed(loaded.error);
    const { finalUrl, text } = loaded;
    const before = stored.get(source.url)?.text ?? null;
    const content = sourceText(before, text);
    if (content === null) return { page: pageOf(source, kind, "unchanged"), finalUrl, read: null };

    const { url, title, authority } = source;
    const head = { url, finalUrl, title, authority, text };
    try {
      const res = await llm.generateObject({
        role: "research",
        system: READ_SYSTEM,
        schema: readSchema,
        schemaName: "playbook_page",
        maxOutputTokens: RESEARCH_LIMITS.maxOutputTokens,
        cacheableSystem: true,
        signal: job.signal,
        messages: [
          {
            role: "user",
            content: readPrompt({ ...head, before }, content, source.categories, {
              rules,
              plan: plan(rules),
              pending,
              rejected,
              notEnforced,
              maxRules,
            }),
          },
        ],
      });
      const note = loaded.cut ? "Long page: only its first part was read." : "";
      return {
        page: pageOf(source, kind, before === null ? "new" : "changed", note),
        finalUrl,
        read: { ...head, answer: res.object },
      };
    } catch (err) {
      const message = answerFailure(err);
      if (message === null) throw err;
      return failed(message);
    }
  };

  // Pages one after another, so each call knows what the calls before it proposed.
  const pages = watchList.filter((e) => e.type === "page");
  for (const [i, entry] of pages.entries()) {
    results.push(await step(`page:${i + 1}`, () => readPage(entry, "page")));
  }

  // Feeds: which items are new.
  const feeds: { entry: WatchEntry; result: FeedResult }[] = [];
  for (const [i, entry] of watchList.filter((e) => e.type === "feed").entries()) {
    const result = await step(`feed:${i + 1}`, async (): Promise<FeedResult> => {
      const loaded = await loadFeed(entry.url);
      if (!loaded.ok) {
        const page = failedPage(entry, "feed", loaded.error);
        return { page, finalUrl: null, read: null, items: [], seen: [] };
      }
      const row = stored.get(entry.url);
      const before = row?.seenItems ?? [];
      const { items, left } = newItems(loaded.items, before, !row?.finalUrl, new Date());
      const note = items.length === 0 ? "" : `${items.length} new items.`;
      const more = left > 0 ? ` ${left} more were not looked at.` : "";
      return {
        page: pageOf(entry, "feed", items.length > 0 ? "changed" : "unchanged", note + more),
        finalUrl: loaded.finalUrl,
        read: null,
        items,
        seen: [...new Set([...loaded.items.map((x) => x.id), ...before])].slice(
          0,
          RESEARCH_LIMITS.seenItems,
        ),
      };
    });
    feeds.push({ entry, result });
  }

  // Which items are worth reading: one cheap call over all feeds.
  const listed = feeds.flatMap((feed) => feed.result.items.map((item) => ({ feed, item })));
  if (listed.length > 0) {
    const picked = await step("pick", async (): Promise<{ items: number[]; error?: string }> => {
      const blocks = feeds.flatMap((feed) => {
        const lines = listed.flatMap((x, i) =>
          x.feed === feed ? [`${i + 1}. ${x.item.title}\n   ${x.item.summary}`] : [],
        );
        if (lines.length === 0) return [];
        return [`Feed: ${feed.entry.title}\n${wrapUntrusted("feed items", lines.join("\n"))}`];
      });
      try {
        const res = await llm.generateObject({
          role: "fast",
          system: PICK_SYSTEM,
          schema: pickSchema,
          schemaName: "feed_picks",
          maxOutputTokens: RESEARCH_LIMITS.pickMaxOutputTokens,
          signal: job.signal,
          messages: [{ role: "user", content: blocks.join("\n\n") }],
        });
        return { items: res.object.picks.map((p) => p.item) };
      } catch (err) {
        const message = answerFailure(err);
        if (message === null) throw err;
        return { items: [], error: message };
      }
    });
    if (picked.error !== undefined) {
      // Nothing was chosen: the items stay unseen, so the next run looks at them again.
      for (const f of feeds.filter((x) => x.result.items.length > 0)) {
        f.result.page = failedPage(f.entry, "feed", picked.error);
        f.result.seen = [];
      }
    }
    const known = new Set(watchList.map((e) => normalizeUrl(e.url)));
    const perFeed = new Map<string, number>();
    const chosen = [...new Set(picked.items)].flatMap((n) => {
      const x = listed[n - 1];
      if (!x || known.has(normalizeUrl(x.item.url))) return [];
      const count = perFeed.get(x.feed.entry.url) ?? 0;
      if (count >= PICKS_PER_FEED) return [];
      perFeed.set(x.feed.entry.url, count + 1);
      known.add(normalizeUrl(x.item.url));
      return [x];
    });
    for (const [i, { feed, item }] of chosen.entries()) {
      const source = { ...feed.entry, url: item.url, title: item.title };
      const read = await step(`item:${i + 1}`, () => readPage(source, "item"));
      results.push(read);
      // An item that could not be read is looked at again in the next run.
      if (read.page.status === "failed") {
        feed.result.seen = feed.result.seen.filter((id) => id !== item.id);
      }
    }
  }

  const watched: (SourceResult & { seen?: string[] })[] = [
    ...results.filter((r) => r.page.kind === "page"),
    ...feeds.map((f) => f.result),
  ];
  const failures = watched.filter((r) => r.page.status === "failed");

  return step("save", async () => {
    const now = new Date();
    const pageUpdates = watched.map((r): WatchedPageUpdate => {
      const { url, status, error, failed_runs } = r.page;
      const base = { url, lastCheckedAt: now, lastError: error, failedRuns: failed_runs };
      if (status === "failed") return base;
      return {
        ...base,
        finalUrl: r.finalUrl,
        ...(r.read ? { text: r.read.text, textHash: textHash(r.read.text) } : {}),
        ...(r.seen ? { seenItems: r.seen } : {}),
        ...(status === "changed" ? { lastChangedAt: now } : {}),
      };
    });
    const current = await getActiveRules(db, siteId);
    const { changes, checks, report: found } = plan(current);
    const report: ResearchRunReport = {
      job_id: jobId,
      outcome: changes.length > 0 ? "proposed" : "no_changes",
      pages: [...results, ...feeds.map((f) => f.result)].map((r) => r.page),
      ...found,
      active_rules: current.filter(countsTowardLimit).length,
      max_rules: maxRules,
    };
    const summary = summaryText(report);
    const proposalId = await recordResearchRun(db, siteId, {
      summary,
      jobId,
      changes,
      checks,
      report,
      pages: pageUpdates,
    });
    if (failures.length === watched.length) {
      throw new PermanentJobError(
        `None of the ${watched.length} watched sources could be read, so the playbook was not checked. First error: ${failures[0]?.page.title}: ${failures[0]?.page.error}`,
        "research_no_sources",
      );
    }
    if (proposalId === null) {
      await recordEvent(db, {
        siteId,
        type: "playbook.research_no_changes",
        subjectType: "job",
        subjectId: jobId,
        data: { sources: watched.length, failed: failures.length },
      });
    } else {
      await notify(db, {
        siteId,
        kind: "playbook_proposal_pending",
        subjectType: "playbook_proposal",
        subjectId: proposalId,
        payload: { summary, source: "research", changes: changes.length },
      });
    }
    return { outcome: report.outcome, summary, proposal_id: proposalId, report };
  });
}
