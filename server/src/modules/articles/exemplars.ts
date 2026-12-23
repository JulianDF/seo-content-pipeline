import {
  type Exemplar,
  type ExemplarKind,
  MAX_PINNED_EXEMPLARS,
  type WriterSettings,
} from "@scp/shared/articles";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { articles, articleVersions, wpPosts } from "../../db/schema.js";
import { embeddingsAvailable, nearest } from "../../lib/embeddings.js";
import { htmlToText } from "../../lib/html.js";
import type { AppContext } from "../types.js";
import { MIN_POST_WORDS } from "../voice/distill.js";
import { trimToWords } from "../voice/guidance.js";
import { listReferenceRows, type ReferenceRow } from "../voice/references.js";
import { sourcesHeadingOf } from "./measure.js";
import type { ExemplarText } from "./prompts.js";
import type { ArticleRow } from "./service.js";
import { articleWordCount, withoutSourcesList } from "./sources-list.js";

/**
 * Voice examples for the writer: a few texts that show the site's voice. The choice is recorded
 * in the editorial report (`exemplars`) and read again for later calls of the same run.
 */

export const NO_EXEMPLARS_WARNING =
  "No voice examples were available, so the writer relied on the voice profile, the brand brief and the style guide. Pin a post or add a reference text in the style guide to give it some.";

/** Voice examples chosen automatically when that many are available. */
const AUTO_EXEMPLARS = 3;
/** Each example is cut to this many words: enough to show the voice. */
const EXEMPLAR_WORDS = 500;
/** Posts of at least `MIN_POST_WORDS` come first; shorter ones down to this fill the rest. */
const MIN_EXEMPLAR_WORDS = 80;

export type ExemplarEnv = {
  ctx: AppContext;
  siteId: string;
  settings: WriterSettings;
  job: { signal: AbortSignal };
};

type PostRow = typeof wpPosts.$inferSelect;
type Chosen = { exemplar: Exemplar; text: ExemplarText };

function clipWords(text: string, language: string): string {
  return trimToWords(text.trim(), EXEMPLAR_WORDS, language).text;
}

function fromPost(p: PostRow, pinned: boolean, language: string): Chosen {
  return {
    exemplar: { kind: "site_post", id: p.id, title: p.title, url: p.url, pinned, note: "" },
    text: {
      kind: "site_post",
      title: p.title,
      url: p.url,
      note: "",
      text: clipWords(p.contentText, language),
    },
  };
}

function fromReference(r: ReferenceRow, language: string): Chosen {
  return {
    exemplar: {
      kind: "reference_text",
      id: r.id,
      title: r.label,
      url: r.sourceUrl,
      pinned: true,
      note: r.note,
    },
    text: {
      kind: "reference_text",
      title: r.label,
      url: r.sourceUrl,
      note: r.note,
      text: clipWords(r.text, language),
    },
  };
}

type AppArticle = { row: ArticleRow; html: string };

function fromAppArticle(a: AppArticle, language: string): Chosen {
  const body = withoutSourcesList(a.html, sourcesHeadingOf(a.row));
  return {
    exemplar: {
      kind: "app_article",
      id: a.row.id,
      title: a.row.title,
      url: a.row.wpUrl,
      pinned: false,
      note: "",
    },
    text: {
      kind: "app_article",
      title: a.row.title,
      url: a.row.wpUrl,
      note: "",
      text: clipWords(htmlToText(body), language),
    },
  };
}

/** Pushed articles written in this app, with their current text, edited by a person first. */
async function appArticles(
  env: Pick<ExemplarEnv, "ctx" | "siteId">,
  exceptId: string,
  ids?: readonly string[],
): Promise<AppArticle[]> {
  const { db } = env.ctx;
  const rows = await db
    .select()
    .from(articles)
    .where(
      and(
        eq(articles.siteId, env.siteId),
        ids ? inArray(articles.id, [...ids]) : eq(articles.status, "pushed"),
        sql`${articles.id} <> ${exceptId}`,
      ),
    )
    .orderBy(sql`${articles.pushedAt} desc nulls last`, desc(articles.updatedAt))
    .limit(ids ? ids.length : 20);
  const withVersion = rows.filter((r) => r.currentVersionId !== null);
  if (withVersion.length === 0) return [];
  const versions = await db
    .select({ id: articleVersions.id, html: articleVersions.html })
    .from(articleVersions)
    .where(
      inArray(
        articleVersions.id,
        withVersion.map((r) => r.currentVersionId as string),
      ),
    );
  const html = new Map(versions.map((v) => [v.id, v.html]));
  const edited = new Set(
    (
      await db
        .selectDistinct({ articleId: articleVersions.articleId })
        .from(articleVersions)
        .where(
          and(
            inArray(
              articleVersions.articleId,
              withVersion.map((r) => r.id),
            ),
            eq(articleVersions.source, "human_edit"),
          ),
        )
    ).map((x) => x.articleId),
  );
  const out = withVersion.flatMap((row) => {
    const h = html.get(row.currentVersionId as string);
    return h ? [{ row, html: h }] : [];
  });
  // A stable sort keeps the most recently pushed first within each group.
  return out.sort((a, b) => Number(edited.has(b.row.id)) - Number(edited.has(a.row.id)));
}

/** Published synced posts of a useful length, closest in meaning first when embeddings work. */
async function autoPosts(
  env: Pick<ExemplarEnv, "ctx" | "siteId" | "job">,
  article: Pick<ArticleRow, "title" | "targetKeyword" | "refreshPostId">,
  skipUrls: ReadonlySet<string>,
): Promise<PostRow[]> {
  const pool = await env.ctx.db
    .select()
    .from(wpPosts)
    .where(
      and(
        eq(wpPosts.siteId, env.siteId),
        eq(wpPosts.status, "publish"),
        gte(wpPosts.wordCount, MIN_EXEMPLAR_WORDS),
      ),
    )
    .orderBy(sql`${wpPosts.publishedAt} desc nulls last`, desc(wpPosts.createdAt))
    .limit(50);
  const open = pool.filter((p) => p.id !== article.refreshPostId && !skipUrls.has(p.url));
  const long = (p: PostRow) => p.wordCount >= MIN_POST_WORDS;
  const usable = [...open.filter(long), ...open.filter((p) => !long(p))];
  if (usable.length <= AUTO_EXEMPLARS || !(await embeddingsAvailable(env.ctx, env.siteId))) {
    return usable;
  }
  try {
    const near = await nearest(env.ctx, env.siteId, {
      subjectTypes: ["wp_post"],
      text: [article.title, article.targetKeyword].filter((x) => x !== "").join(" "),
      k: 10,
    });
    const byId = new Map(usable.map((p) => [p.id, p]));
    const picked = near.flatMap((n) => {
      const p = byId.get(n.subjectId);
      return p ? [p] : [];
    });
    const ranked = [...picked, ...usable.filter((p) => !picked.includes(p))];
    return [...ranked.filter(long), ...ranked.filter((p) => !long(p))];
  } catch (err) {
    if (env.job.signal.aborted) throw err;
    return usable;
  }
}

/**
 * Texts given to the writer as voice examples, in this order of preference:
 * 1. Pinned examples: posts pinned in the writer settings (`exemplar_post_ids`), then pinned
 *    reference texts, up to `MAX_PINNED_EXEMPLARS` in all. When any is pinned, only these are used.
 * 2. Articles written in this app and pushed to the site, those a person edited first.
 * 3. Synced posts chosen automatically (closest in meaning, else most recent).
 * 4. None: the report says so, and the writer relies on the voice profile and style guide.
 * The post being refreshed is never one.
 */
export async function chooseExemplars(
  env: ExemplarEnv,
  article: Pick<ArticleRow, "id" | "title" | "targetKeyword" | "refreshPostId" | "language">,
): Promise<{ exemplars: Exemplar[]; texts: ExemplarText[]; warnings: string[] }> {
  const { db } = env.ctx;
  const language = article.language;
  const warnings: string[] = [];
  const pinned: Chosen[] = [];

  const pinnedIds = env.settings.exemplar_post_ids.filter((id) => id !== article.refreshPostId);
  if (pinnedIds.length > 0) {
    const rows = await db
      .select()
      .from(wpPosts)
      .where(and(eq(wpPosts.siteId, env.siteId), inArray(wpPosts.id, pinnedIds)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    let found = 0;
    for (const id of pinnedIds) {
      const row = byId.get(id);
      if (row && row.contentText.trim() !== "") {
        pinned.push(fromPost(row, true, language));
        found += 1;
      }
    }
    const missing = pinnedIds.length - found;
    if (missing > 0) {
      warnings.push(
        `${missing} of the pinned voice example posts ${missing === 1 ? "is" : "are"} no longer among the synced posts.`,
      );
    }
  }
  for (const r of await listReferenceRows(db, env.siteId, { pinnedOnly: true })) {
    pinned.push(fromReference(r, language));
  }
  if (pinned.length > MAX_PINNED_EXEMPLARS) {
    warnings.push(
      `${pinned.length} voice examples are pinned; the writer used the first ${MAX_PINNED_EXEMPLARS}.`,
    );
  }
  let chosen = pinned.slice(0, MAX_PINNED_EXEMPLARS);

  if (chosen.length === 0) {
    const own = (await appArticles(env, article.id))
      .filter(
        (a) => articleWordCount(a.html, language, sourcesHeadingOf(a.row)) >= MIN_EXEMPLAR_WORDS,
      )
      .slice(0, AUTO_EXEMPLARS)
      .map((a) => fromAppArticle(a, language));
    chosen = own;
    if (chosen.length < AUTO_EXEMPLARS) {
      const skip = new Set(own.flatMap((c) => (c.exemplar.url ? [c.exemplar.url] : [])));
      const posts = await autoPosts(env, article, skip);
      for (const p of posts.slice(0, AUTO_EXEMPLARS - chosen.length)) {
        chosen.push(fromPost(p, false, language));
      }
    }
  }
  if (chosen.length === 0) warnings.push(NO_EXEMPLARS_WARNING);
  return {
    exemplars: chosen.map((c) => c.exemplar),
    texts: chosen.map((c) => c.text),
    warnings,
  };
}

/** The voice examples recorded for this article's run, read again for later calls. */
export async function exemplarTextsOf(
  env: Pick<ExemplarEnv, "ctx" | "siteId">,
  exemplars: readonly Exemplar[],
  article: Pick<ArticleRow, "id" | "language">,
): Promise<ExemplarText[]> {
  if (exemplars.length === 0) return [];
  const { db } = env.ctx;
  const idsOf = (kind: ExemplarKind) => exemplars.filter((e) => e.kind === kind).map((e) => e.id);
  const postIds = idsOf("site_post");
  const refIds = idsOf("reference_text");
  const articleIds = idsOf("app_article");
  const posts =
    postIds.length === 0
      ? []
      : await db
          .select()
          .from(wpPosts)
          .where(and(eq(wpPosts.siteId, env.siteId), inArray(wpPosts.id, postIds)));
  const refs =
    refIds.length === 0
      ? []
      : (await listReferenceRows(db, env.siteId)).filter((r) => refIds.includes(r.id));
  const own = articleIds.length === 0 ? [] : await appArticles(env, article.id, articleIds);
  const byKey = new Map<string, ExemplarText>([
    ...posts.map((p): [string, ExemplarText] => [
      `site_post:${p.id}`,
      fromPost(p, false, article.language).text,
    ]),
    ...refs.map((r): [string, ExemplarText] => [
      `reference_text:${r.id}`,
      fromReference(r, article.language).text,
    ]),
    ...own.map((a): [string, ExemplarText] => [
      `app_article:${a.row.id}`,
      fromAppArticle(a, article.language).text,
    ]),
  ]);
  return exemplars.flatMap((e) => {
    const t = byKey.get(`${e.kind}:${e.id}`);
    return t ? [t] : [];
  });
}
