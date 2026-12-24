import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { documents, events, wpPosts } from "../../db/schema.js";
import { PermanentJobError } from "../../jobs/runner.js";
import { roleUsable } from "../../lib/roles.js";
import { UNTRUSTED_CONTENT_RULES, wrapUntrusted } from "../../lib/untrusted.js";
import type { LlmMessage } from "../../llm/types.js";
import { getSiteProfile } from "../site/profile.js";
import type { AppContext } from "../types.js";
import { voiceAttributesSchema } from "./attributes.js";
import { getBrandBrief, trimToWords } from "./guidance.js";

export const DISTILL_JOB = "voice.distill";
export const distillPayloadSchema = z.object({}).passthrough();

const MAX_POSTS = 12;
/** A post shorter than this teaches little about the voice, so it is not used. */
export const MIN_POST_WORDS = 300;
/**
 * The job never produces or overwrites a profile from fewer usable posts than this. It finishes
 * with a skipped reason, and the WordPress sync queues it again after a later sync.
 */
export const MIN_VOICE_POSTS = 3;
const POST_WORD_BUDGET = 1500;
const BRIEF_WORD_BUDGET = 3000;
/** An example sharing this many consecutive words with a post counts as copied. */
const COPY_RUN_WORDS = 8;

export const voiceProfileSchema = z.object({
  tone: z.string(),
  point_of_view: z.string(),
  reader_address: z.string(),
  sentence_habits: z.string(),
  paragraph_habits: z.string(),
  structure_habits: z.string(),
  vocabulary_prefer: z.array(z.string()),
  vocabulary_avoid: z.array(z.string()),
  examples: z.array(z.string()).length(3),
  notes: z.string(),
  /** The checkable attributes, stored apart from the text and stated to the writer directly. */
  attributes: voiceAttributesSchema,
});
export type VoiceProfile = z.infer<typeof voiceProfileSchema>;

function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

export function systemPrompt(language: string): string {
  return `You describe the writing voice of a website so that an AI writer can match it in new articles and an editor can check that it does. You receive some of the site's published articles and, if there is one, its brand brief.

Describe how the site actually writes, based on the articles. Use the brief for intent (audience, positioning, tone it wants), and say in "notes" where the articles and the brief disagree.

Fields:
- tone: the overall tone, in two or three sentences.
- point_of_view: first person singular or plural, third person, or a mix, and who "we" or "I" is.
- reader_address: how the reader is addressed (for example "you", formal or informal forms, no direct address).
- sentence_habits: typical sentence length and rhythm, use of questions, contractions, humour.
- paragraph_habits: typical paragraph length and how paragraphs open.
- structure_habits: how articles open and close, use of lists, subheadings, summaries, calls to action.
- vocabulary_prefer and vocabulary_avoid: short lists of words or expressions; leave a list empty if the articles show no clear pattern.
- examples: exactly three short example sentences in this voice, about a neutral topic. Write new sentences. Never copy or lightly edit a sentence from the articles.
- notes: uncertainty, disagreements with the brief, or anything else the writer should know. Say so when there were few articles to judge from.
- attributes: the checkable facts of the voice, judged from the articles (the brief only when the articles show no pattern):
  - grammatical_person: who the articles speak as. "first_plural" when the site says "we" and "our" (in its language) when advising or describing; "first_singular" for "I"; "second" when it addresses the reader as "you" and never speaks as "we" or "I"; "third" for impersonal text; "mixed" only when two of these are equally common.
  - unit_system: the units the articles use for measurements ("metric", "imperial" for imperial or US customary, "both", or "none" when they give no measurements).
  - unit_order: when both systems appear together, which comes first ("metric_first" or "imperial_first"); else "single_system".
  - formality: "formal", "neutral" or "informal".
  - paragraph_sentences: the typical number of sentences in a paragraph, as a whole number.
  - source_reference: how the articles refer to sources: "inline_link" (links on a few words, no attribution phrases), "named_attribution" (they name the organisation that says it) or "rarely" (few or no source mentions).

Write every field in ${languageName(language)} (${language}), the site's language. Describe patterns, not the articles' topics, and do not repeat names of people, products or customers from the articles.

${UNTRUSTED_CONTENT_RULES}`;
}

/** Renders a profile as the text stored in the documents table and given to writer prompts. */
export function renderVoiceProfile(p: VoiceProfile): string {
  const list = (items: string[]) =>
    items.length > 0 ? items.map((i) => `- ${i.trim()}`).join("\n") : "- (no clear pattern)";
  return [
    `Tone: ${p.tone.trim()}`,
    `Point of view: ${p.point_of_view.trim()}`,
    `Reader address: ${p.reader_address.trim()}`,
    `Sentences: ${p.sentence_habits.trim()}`,
    `Paragraphs: ${p.paragraph_habits.trim()}`,
    `Structure: ${p.structure_habits.trim()}`,
    `Words and expressions to prefer:\n${list(p.vocabulary_prefer)}`,
    `Words and expressions to avoid:\n${list(p.vocabulary_avoid)}`,
    `Example sentences in this voice:\n${list(p.examples)}`,
    p.notes.trim() !== "" ? `Notes: ${p.notes.trim()}` : "",
  ]
    .filter((l) => l !== "")
    .join("\n\n");
}

function words(text: string, language: string): string[] {
  const out: string[] = [];
  for (const part of new Intl.Segmenter(language, { granularity: "word" }).segment(text)) {
    if (part.isWordLike) out.push(part.segment.normalize("NFKC").toLocaleLowerCase());
  }
  return out;
}

/** Examples that share a run of words with a source post (or all of a short example). */
export function copiedExamples(
  examples: readonly string[],
  posts: readonly string[],
  language: string,
): string[] {
  const runs = new Set<string>();
  const joinedPosts = posts.map((p) => ` ${words(p, language).join(" ")} `);
  for (const p of posts) {
    const w = words(p, language);
    for (let i = 0; i + COPY_RUN_WORDS <= w.length; i++) {
      runs.add(w.slice(i, i + COPY_RUN_WORDS).join(" "));
    }
  }
  return examples.filter((e) => {
    const w = words(e, language);
    if (w.length < COPY_RUN_WORDS) {
      const whole = ` ${w.join(" ")} `;
      return w.length >= 4 && joinedPosts.some((p) => p.includes(whole));
    }
    for (let i = 0; i + COPY_RUN_WORDS <= w.length; i++) {
      if (runs.has(w.slice(i, i + COPY_RUN_WORDS).join(" "))) return true;
    }
    return false;
  });
}

/** Why distilling cannot run now, or null. Used by the route (409) and the job (permanent failure). */
export async function distillNotConfigured(
  ctx: Pick<AppContext, "db" | "config" | "adapters">,
  siteId: string,
): Promise<{ error: string; role: "writing"; message: string } | null> {
  if (await roleUsable(ctx, siteId, "writing")) return null;
  return {
    error: "writing_not_configured",
    role: "writing",
    message:
      "Distilling the voice profile needs a model for the writing role. In Settings, choose one and add its API key.",
  };
}

export async function runDistill(
  ctx: AppContext,
  job: { siteId: string; jobId: string; signal: AbortSignal },
): Promise<Record<string, unknown>> {
  const { db } = ctx;
  const { siteId, jobId, signal } = job;
  const missing = await distillNotConfigured(ctx, siteId);
  if (missing) throw new PermanentJobError(missing.message, missing.error);

  const existing = await db
    .select({ id: documents.id, source: documents.source })
    .from(documents)
    .where(and(eq(documents.siteId, siteId), eq(documents.kind, "voice_profile")));
  if (existing.some((d) => d.source !== "generated")) {
    return { skipped: "manual_profile_exists" };
  }

  const profile = await getSiteProfile(db, siteId);
  const language = profile.language;
  const posts = await db
    .select({ title: wpPosts.title, contentText: wpPosts.contentText })
    .from(wpPosts)
    .where(
      and(
        eq(wpPosts.siteId, siteId),
        eq(wpPosts.status, "publish"),
        gte(wpPosts.wordCount, MIN_POST_WORDS),
      ),
    )
    .orderBy(sql`${wpPosts.publishedAt} desc nulls last`, desc(wpPosts.createdAt))
    .limit(MAX_POSTS);
  if (posts.length < MIN_VOICE_POSTS) {
    // Never produce or overwrite a profile from too little material. Not a failure: the sync
    // queues the job again once more posts are synced.
    return {
      skipped: "not_enough_posts",
      usable_posts: posts.length,
      min_posts: MIN_VOICE_POSTS,
      min_words: MIN_POST_WORDS,
      message: `The voice profile was not made: ${posts.length} published post${posts.length === 1 ? " has" : "s have"} at least ${MIN_POST_WORDS} words, and ${MIN_VOICE_POSTS} are needed. It is tried again after a later WordPress sync.`,
    };
  }
  const brief = await getBrandBrief(db, siteId);

  const postTexts = posts.map(
    (p) => trimToWords(p.contentText.trim(), POST_WORD_BUDGET, language).text,
  );
  const material = [
    ...posts.map((p, i) =>
      wrapUntrusted(`published article ${i + 1}`, `Title: ${p.title}\n\n${postTexts[i] ?? ""}`),
    ),
    ...(brief
      ? [
          wrapUntrusted(
            "brand brief",
            trimToWords(brief.content.trim(), BRIEF_WORD_BUDGET, language).text,
          ),
        ]
      : []),
  ].join("\n\n");

  const llm = ctx.llm({ siteId, jobId });
  const messages: LlmMessage[] = [
    {
      role: "user",
      content: `${posts.length} published article${posts.length === 1 ? "" : "s"}${brief ? " and the brand brief" : ""}:\n\n${material}\n\nDescribe the site's voice as instructed.`,
    },
  ];
  const request = {
    role: "writing" as const,
    system: systemPrompt(language),
    schema: voiceProfileSchema,
    schemaName: "voice_profile",
    maxOutputTokens: 4000,
    signal,
  };
  let result = (await llm.generateObject({ ...request, messages })).object;
  let copied = copiedExamples(result.examples, postTexts, language);
  if (copied.length > 0) {
    // One repair round: the examples must be new sentences.
    result = (
      await llm.generateObject({
        ...request,
        messages: [
          ...messages,
          { role: "assistant", content: JSON.stringify(result) },
          {
            role: "user",
            content: `These example sentences copy wording from the articles: ${JSON.stringify(copied)}. Reply again with the same profile and three newly written example sentences.`,
          },
        ],
      })
    ).object;
    copied = copiedExamples(result.examples, postTexts, language);
    if (copied.length > 0) {
      throw new Error(
        "The model's example sentences copied wording from the site's articles twice, so the voice profile was not saved. Run the job again.",
      );
    }
  }

  const content = renderVoiceProfile(result);
  const title = `Voice profile (generated from ${posts.length} article${posts.length === 1 ? "" : "s"}${brief ? " and the brand brief" : ""})`;
  const id = await db.transaction(async (tx) => {
    // Re-check inside the transaction: a user may have written a profile meanwhile.
    const current = await tx
      .select({ id: documents.id, source: documents.source })
      .from(documents)
      .where(and(eq(documents.siteId, siteId), eq(documents.kind, "voice_profile")))
      .for("update");
    if (current.some((d) => d.source !== "generated")) return null;
    await tx
      .delete(documents)
      .where(
        and(
          eq(documents.siteId, siteId),
          eq(documents.kind, "voice_profile"),
          eq(documents.source, "generated"),
        ),
      );
    const [row] = await tx
      .insert(documents)
      .values({
        siteId,
        kind: "voice_profile",
        title,
        content,
        source: "generated",
        attributes: result.attributes,
      })
      .returning({ id: documents.id });
    if (!row) throw new Error("voice profile insert failed");
    await tx.insert(events).values({
      siteId,
      type: "voice.profile_generated",
      subjectType: "document",
      subjectId: row.id,
      data: { posts: posts.length, brief: brief !== null, replaced: current.length },
    });
    return row.id;
  });
  if (!id) return { skipped: "manual_profile_exists" };
  return { document_id: id, posts: posts.length, brief: brief !== null };
}
