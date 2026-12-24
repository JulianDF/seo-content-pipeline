import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { ideas, suggestions } from "../../db/schema.js";
import { type JobContext, PermanentJobError } from "../../jobs/runner.js";
import { recordEvent } from "../../lib/events.js";
import {
  imageSources,
  keepKnownImages,
  sanitizeArticleHtml,
  splitSections,
} from "../../lib/html.js";
import { getSetting } from "../../settings/store.js";
import { getActiveRules, renderRulesWithTier } from "../playbook/store.js";
import { getSiteProfile, textDirection } from "../site/profile.js";
import type { AppContext } from "../types.js";
import { getStyleGuideText, getVoiceRequirementsText } from "../voice/style-guide.js";
import { permanentIfFatal, withMoreRoom } from "./model-errors.js";
import {
  rewritePlanSystemPrompt,
  rewritePlanUserPrompt,
  rewriteSystemPrompt,
  rewriteUserPrompt,
} from "./prompts.js";
import { EDITABLE, getArticle, getVersion, REWRITE_JOB, wordCountOf } from "./service.js";
import { briefOf, cleanModelHtml, draftTokenCap, isFinalFailure } from "./writer.js";

export { REWRITE_JOB };

const PLAN_MAX_OUTPUT_TOKENS = 2000;

export const rewritePayloadSchema = z.object({
  articleId: z.uuid(),
  baseVersionId: z.uuid(),
  targets: z
    .array(
      z.object({
        sectionKey: z.string().min(1).max(120),
        quote: z.string().max(2000).optional(),
        instruction: z.string().min(1).max(4000),
        commentId: z.uuid().optional(),
      }),
    )
    .max(30),
  generalInstruction: z.string().max(4000).optional(),
});
export type RewritePayload = z.infer<typeof rewritePayloadSchema>;

const rewritePlanSchema = z.object({
  changes: z
    .array(z.object({ section_key: z.string().min(1).max(120), instruction: z.string().min(1) }))
    .max(30),
});

/** Parses the `<rewrite>` and `<summary>` reply. A missing closing tag means cut-off output. */
export function parseRewriteReply(text: string): { html: string; summary: string } | null {
  const body = /<rewrite>([\s\S]*?)<\/rewrite>/i.exec(text);
  if (!body?.[1]) return null;
  const summary = /<summary>([\s\S]*?)<\/summary>/i.exec(text);
  return {
    html: cleanModelHtml(body[1]),
    summary: (summary?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 500),
  };
}

function same(a: string, b: string): boolean {
  return a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
}

type Target = {
  sectionKey: string;
  asks: { instruction: string; quote: string | null }[];
  commentId: string | null;
};

export async function runRewrite(
  ctx: AppContext,
  job: JobContext<RewritePayload>,
): Promise<unknown> {
  const { siteId, payload } = job;
  const article = await getArticle(ctx.db, siteId, payload.articleId);
  if (!article) throw new PermanentJobError("The article no longer exists.", "article_not_found");
  // A retry can come long after the request, when the article was pushed or archived.
  if (!EDITABLE.includes(article.status)) {
    throw new PermanentJobError("The article can no longer be edited.", "not_editable");
  }
  const base = await getVersion(ctx.db, siteId, article.id, payload.baseVersionId);
  if (!base) throw new PermanentJobError("The version to rewrite is missing.", "version_missing");
  const sections = splitSections(base.html);
  const byKey = new Map(sections.map((s) => [s.key, s]));
  const llm = ctx.llm({ siteId, jobId: job.job.id });

  // Several requests for one section become one call, so they cannot conflict.
  const targets = new Map<string, Target>();
  const addTarget = (
    key: string,
    instruction: string,
    quote: string | null,
    cid: string | null,
  ) => {
    if (!byKey.has(key)) return;
    const t = targets.get(key) ?? { sectionKey: key, asks: [], commentId: null };
    t.asks.push({ instruction, quote });
    if (cid && !t.commentId) t.commentId = cid;
    targets.set(key, t);
  };
  for (const t of payload.targets) {
    addTarget(t.sectionKey, t.instruction, t.quote ?? null, t.commentId ?? null);
  }
  const general = payload.generalInstruction?.trim() || null;

  try {
    if (payload.targets.length === 0 && general) {
      const planned = await job.step("Plan rewrite", async () => {
        const res = await withMoreRoom(PLAN_MAX_OUTPUT_TOKENS, (maxOutputTokens) =>
          llm.generateObject({
            role: "review",
            system: rewritePlanSystemPrompt(),
            messages: [
              {
                role: "user",
                content: rewritePlanUserPrompt({
                  instruction: general,
                  sections: sections.map((s) => ({ key: s.key, html: s.html })),
                }),
              },
            ],
            schema: rewritePlanSchema,
            schemaName: "rewrite_plan",
            maxOutputTokens,
            signal: job.signal,
          }),
        );
        return res.object.changes.filter((c) => byKey.has(c.section_key));
      });
      for (const c of planned) addTarget(c.section_key, c.instruction, null, null);
    }
    if (targets.size === 0) return { suggestions: 0 };

    const profile = await getSiteProfile(ctx.db, siteId);
    const rules = await getActiveRules(ctx.db, siteId);
    const system = rewriteSystemPrompt(
      {
        siteName: profile.site_name,
        siteUrl: profile.site_url,
        audience: profile.audience,
        language: article.language,
        direction: textDirection(article.language),
        topicsToAvoid: profile.topics_to_avoid,
        cta: profile.cta,
      },
      {
        guidelines: (await getSetting(ctx.db, siteId, "editorial_guidelines")).text,
        styleGuide: await getStyleGuideText(ctx.db, siteId),
        voice: await getVoiceRequirementsText(ctx.db, siteId),
      },
      renderRulesWithTier(rules.filter((r) => (r.acted_by ?? "writer") === "writer")),
    );

    const [idea] = article.ideaId
      ? await ctx.db
          .select()
          .from(ideas)
          .where(and(eq(ideas.siteId, siteId), eq(ideas.id, article.ideaId)))
          .limit(1)
      : [];
    const brief = briefOf(article, idea ?? null);

    let created = 0;
    for (const t of targets.values()) {
      const section = byKey.get(t.sectionKey);
      if (!section) continue;
      const out = await job.step(`Rewrite ${t.sectionKey}`, async () => {
        const user = rewriteUserPrompt({
          articleHtml: base.html,
          sectionKey: t.sectionKey,
          sectionHtml: section.html,
          instructions: t.asks,
          generalInstruction: payload.targets.length > 0 ? general : null,
          language: article.language,
          article: brief,
        });
        const words = wordCountOf(section.html, article.language) + 200;
        let parsed: { html: string; summary: string } | null = null;
        for (const retry of [false, true]) {
          const res = await llm.generateText({
            role: "writing",
            system,
            cacheableSystem: true,
            messages: [{ role: "user", content: user }],
            maxOutputTokens: draftTokenCap(words, article.language, retry),
            signal: job.signal,
          });
          if (res.stopReason === "length") continue;
          if (res.stopReason === "refusal" || res.stopReason === "content_filter") {
            throw new PermanentJobError("The model declined this rewrite.", "refusal");
          }
          parsed = parseRewriteReply(res.text);
          if (!parsed) {
            throw new Error("The model's rewrite was not in the expected format. Try again.");
          }
          break;
        }
        if (!parsed) {
          throw new PermanentJobError(
            "The rewrite was cut off by the model's output limit. Choose a model with a larger output limit.",
            "rewrite_truncated",
          );
        }
        // Links stay as written; the measurements report any that are not verified.
        const html = keepKnownImages(sanitizeArticleHtml(parsed.html), imageSources(base.html));
        if (html.trim() === "" || same(html, section.html)) return { suggestion_id: null };
        const instruction = t.asks.map((a) => a.instruction).join(" / ");
        // Idempotent per (job, section): a repeated step after a crash adds nothing.
        const [inserted] = await ctx.db
          .insert(suggestions)
          .values({
            siteId,
            articleId: article.id,
            baseVersionId: base.id,
            commentId: t.commentId,
            sectionKey: t.sectionKey,
            originalHtml: section.html,
            proposedHtml: html,
            summary: parsed.summary || "Rewrote the section as requested.",
            jobId: job.job.id,
            instruction,
          })
          .onConflictDoNothing({ target: [suggestions.jobId, suggestions.sectionKey] })
          .returning({ id: suggestions.id });
        if (!inserted) {
          const [existing] = await ctx.db
            .select({ id: suggestions.id })
            .from(suggestions)
            .where(
              and(
                eq(suggestions.siteId, siteId),
                eq(suggestions.jobId, job.job.id),
                eq(suggestions.sectionKey, t.sectionKey),
              ),
            )
            .limit(1);
          if (!existing) throw new Error("suggestion insert returned no row");
          return { suggestion_id: existing.id };
        }
        const row = inserted;
        await recordEvent(ctx.db, {
          siteId,
          type: "suggestion.created",
          subjectType: "suggestion",
          subjectId: row.id,
          data: {
            article_id: article.id,
            section_key: t.sectionKey,
            instruction,
            comment_id: t.commentId,
            job_id: job.job.id,
          },
        });
        return { suggestion_id: row.id };
      });
      if (out.suggestion_id) created += 1;
    }
    return { suggestions: created };
  } catch (error) {
    const err = permanentIfFatal(error);
    if (isFinalFailure(job as JobContext<unknown>, err)) {
      await recordEvent(ctx.db, {
        siteId,
        type: "rewrite.failed",
        subjectType: "article",
        subjectId: article.id,
        data: { job_id: job.job.id },
      });
    }
    throw err;
  }
}

/** Pending suggestions of an article, for the routes. */
export async function pendingSuggestions(ctx: Pick<AppContext, "db">, siteId: string, id: string) {
  return ctx.db
    .select()
    .from(suggestions)
    .where(
      and(
        eq(suggestions.siteId, siteId),
        eq(suggestions.articleId, id),
        eq(suggestions.status, "pending"),
      ),
    )
    .orderBy(suggestions.createdAt);
}
