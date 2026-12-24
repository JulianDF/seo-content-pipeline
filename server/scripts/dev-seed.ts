/**
 * DEVELOPMENT FIXTURE DATA. Not for production.
 *
 * Fills a local development database with neutral, invented sample content about a hobby topic
 * (home coffee brewing), so that every state of the interface has something to show. Nothing
 * here is real: the site, its address (brewnotes.example), the users, the articles, the numbers
 * and the images are made up. No company names, no real people. No model is called.
 *
 * Run: DATABASE_URL=postgres://scp:scp@127.0.0.1:54330/scp_dev_4000 \
 *      MEDIA_DIR=/some/folder npx tsx server/scripts/dev-seed.ts [--rtl]
 *
 * - Refuses to run unless the database name starts with "scp_dev".
 * - Idempotent: a second run on a seeded database prints a note and changes nothing.
 * - --rtl sets the site language to Hebrew and adds Hebrew titles and one Hebrew article.
 * - Optional env: ADMIN_PASSWORD (creates or updates the admin user), SEED_EDITOR_PASSWORD
 *   (password of the seeded editor; a random one is printed when absent).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobStatus, ModelRole, Provider } from "@scp/shared";
import type { EditorialReport, PersonNote, RuleAssessment } from "@scp/shared/articles";
import type { Observation, ObservationEventData } from "@scp/shared/learning";
import type { ResearchRunReport } from "@scp/shared/playbook";
import type { SiteProfile } from "@scp/shared/site-profile";
import { and, count, eq } from "drizzle-orm";
import sharp from "sharp";
import { ensureAdminUser } from "../src/auth/bootstrap.js";
import { hashPassword } from "../src/auth/password.js";
import { getSiteId } from "../src/auth/site.js";
import { createDb } from "../src/db/client.js";
import { ensureDefaultSite } from "../src/db/ensure-site.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  articleComments,
  articleImages,
  articles,
  documents,
  events,
  experiments,
  ideas,
  images,
  jobs,
  llmCalls,
  notifications,
  playbookProposals,
  schedules as schedulesTable,
  searchMetrics,
  searchQueries,
  settings,
  signalRows,
  signalSources,
  sites,
  suggestions,
  topicClusters,
  users,
  watchedPages,
  wpPosts,
} from "../src/db/schema.js";
import { htmlToText, sanitizeArticleHtml, splitSections } from "../src/lib/html.js";
import { storeMedia } from "../src/lib/media.js";
import {
  addVersion,
  emptyReport,
  emptySearchUsage,
  wordCountOf,
} from "../src/modules/articles/service.js";
import {
  applyManualChange,
  createProposal,
  decideProposal,
  ensureStarterPlaybook,
  getCurrentVersion,
} from "../src/modules/playbook/store.js";
import { saveSiteProfile } from "../src/modules/site/profile.js";
import { renderVoiceProfile, type VoiceProfile } from "../src/modules/voice/distill.js";
import { SEED_RULES, SEED_WATCH_LIST } from "../src/seed/index.js";
import { setSetting } from "../src/settings/store.js";

// ---------------------------------------------------------------------------------------------
// Setup and guards
// ---------------------------------------------------------------------------------------------

const rtl = process.argv.includes("--rtl");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}
const dbName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
if (!dbName.startsWith("scp_dev")) {
  console.error(`Refusing to seed database "${dbName}": the name must start with "scp_dev".`);
  process.exit(1);
}
const mediaDir = process.env.MEDIA_DIR || join(tmpdir(), "scp-dev-media");

const { db, pool } = createDb(databaseUrl);

const SITE_URL = "https://brewnotes.example";
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number, hours = 0): Date => new Date(NOW - days * DAY - hours * 3_600_000);

/** Small deterministic random generator so that two fresh databases get the same data. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261220);
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");

function must<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`seed: missing ${what}`);
  return value;
}

await runMigrations(db);
await ensureDefaultSite(db);
const siteId = await getSiteId(db);

const readMarker = async () =>
  (
    await db
      .select()
      .from(settings)
      .where(and(eq(settings.siteId, siteId), eq(settings.key, "dev_seed")))
  )[0];
let marker = await readMarker();
if (marker && (marker.value as { state?: string } | null)?.state === "seeding") {
  // An earlier run stopped part-way. Everything it wrote is removed first, so the data is never
  // doubled. This database is a throwaway one (its name starts with scp_dev).
  console.log(`Database "${dbName}" holds a seed that did not finish. Cleaning it up first.`);
  const tables = await pool.query<{ tablename: string }>(
    `select tablename from pg_tables where schemaname = 'public' and tablename <> 'sites'`,
  );
  const list = tables.rows.map((r) => `"${r.tablename.replaceAll('"', '""')}"`).join(", ");
  await pool.query(`truncate table ${list} restart identity cascade`);
  marker = undefined;
}
if (marker) {
  // A re-run keeps the data. The editor's password follows the environment so that
  // scripts/dev-ui.sh can print a login that works on every start.
  if (process.env.SEED_EDITOR_PASSWORD) {
    await db
      .update(users)
      .set({
        passwordHash: await hashPassword(process.env.SEED_EDITOR_PASSWORD),
        updatedAt: new Date(),
      })
      .where(eq(users.username, "editor"));
  }
  console.log(
    `Database "${dbName}" is already seeded. Nothing changed. Use scripts/dev-ui.sh --fresh to start over.`,
  );
  await pool.end();
  process.exit(0);
}
// Written before any seed row, so a crash leaves a marker that says the seed is unfinished.
await db.insert(settings).values({
  siteId,
  key: "dev_seed",
  value: { state: "seeding", at: new Date().toISOString(), rtl },
});

// ---------------------------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------------------------

const adminPassword = process.env.ADMIN_PASSWORD;
if (adminPassword) {
  await ensureAdminUser(db, {
    adminUsername: process.env.ADMIN_USERNAME || "admin",
    adminPassword,
  });
}
const editorPassword = process.env.SEED_EDITOR_PASSWORD || randomBytes(9).toString("base64url");
const generatedEditorPassword = !process.env.SEED_EDITOR_PASSWORD;
const [editor] = await db
  .insert(users)
  .values({
    username: "editor",
    passwordHash: await hashPassword(editorPassword),
    role: "editor",
  })
  .onConflictDoNothing()
  .returning();
const [adminRow] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
const adminId = adminRow?.id ?? null;
const editorId =
  editor?.id ?? (await db.select().from(users).where(eq(users.username, "editor")))[0]?.id ?? null;
const actor = adminId ?? editorId;

// ---------------------------------------------------------------------------------------------
// Site profile, brief, voice profile
// ---------------------------------------------------------------------------------------------

const profileEn: SiteProfile = {
  site_name: "Home Brew Notes",
  site_url: SITE_URL,
  language: "en",
  audience:
    "Home coffee drinkers who brew with simple equipment and want clear, practical guidance without jargon.",
  voice_notes:
    "Plain, friendly and precise. Give amounts and times as numbers. Explain one idea per paragraph. Address the reader as you.",
  topics_to_cover: ["brewing methods", "grinders and grind size", "water and kettles", "storage"],
  topics_to_avoid: ["health claims", "coffee prices and investing"],
  seed_topics: ["pour-over coffee", "french press coffee", "cold brew coffee", "home espresso"],
  cta: { text: "Browse all brewing guides", url: `${SITE_URL}/guides` },
  image_style: "Bright, natural light, simple kitchen surfaces, no people, no logos.",
  seo_plugin: "none",
  label_generated_images: true,
  outline_review: true,
};
const profileHe: SiteProfile = {
  ...profileEn,
  site_name: "הערות על קפה ביתי",
  language: "he",
  audience: "אנשים שמכינים קפה בבית בציוד פשוט ורוצים הסברים ברורים ומעשיים.",
  voice_notes: "ברור, ידידותי ומדויק. כמויות וזמנים במספרים. רעיון אחד בכל פסקה.",
  topics_to_cover: ["שיטות הכנה", "מטחנות", "מים"],
  topics_to_avoid: ["טענות בריאותיות"],
  seed_topics: ["קפה פילטר", "קפה קר"],
  cta: { text: "לכל המדריכים", url: `${SITE_URL}/guides` },
};
await saveSiteProfile(db, siteId, rtl ? profileHe : profileEn);
await db
  .update(sites)
  .set({ name: (rtl ? profileHe : profileEn).site_name })
  .where(eq(sites.id, siteId));
const language = rtl ? "he" : "en";

await db.insert(documents).values({
  siteId,
  kind: "brand_brief",
  title: "Brand brief (sample)",
  source: "manual",
  content: [
    "# Home Brew Notes: brand brief (sample)",
    "",
    "Home Brew Notes is an invented publication used as development fixture data.",
    "",
    "## Audience",
    "People who make coffee at home with a kettle, a scale and a hand or small electric grinder. Most are beginners to intermediate. They want a repeatable cup, not a hobby that takes over the kitchen.",
    "",
    "## Positioning",
    "Practical and calm. We give numbers (grams, seconds, degrees) and say what to change when the cup tastes wrong. We do not sell equipment and we do not rank brands.",
    "",
    "## Voice",
    "Plain words, short paragraphs, one idea at a time. Address the reader as you. No hype, no health claims.",
    "",
    "## Content goals",
    "Cover each common brewing method once in depth, then answer the questions readers ask next: grinders, water, storage and troubleshooting.",
  ].join("\n"),
});
const voiceProfile: VoiceProfile = {
  tone: "Calm, practical and encouraging. Sounds like a patient friend who has made many cups and wants yours to taste good.",
  point_of_view: "Second person for instructions; first person plural for shared experience.",
  reader_address: "Direct address with you. Never formal.",
  sentence_habits:
    "Mostly short sentences of 10 to 18 words. Numbers are written as digits. Few questions, no exclamation marks.",
  paragraph_habits: "Two to four sentences. The first sentence states the point.",
  structure_habits:
    "Opens with the short answer, then explains. Uses h2 sections, numbered steps for procedures and a short list of common mistakes. Ends with a brief summary and one related link.",
  vocabulary_prefer: ["dose", "ratio", "extraction", "start with"],
  vocabulary_avoid: ["perfect", "ultimate", "game-changer", "barista-level"],
  examples: [
    "Weigh the coffee before you grind it, so the ratio stays the same from day to day.",
    "If the cup tastes sharp and thin, grind a little finer and brew it again.",
    "Write down the grind setting and the time; you will thank yourself next week.",
  ],
  notes: "Fixture data generated by the seed script, not by a model.",
  attributes: {
    grammatical_person: "second",
    unit_system: "metric",
    unit_order: "single_system",
    formality: "informal",
    paragraph_sentences: 3,
    source_reference: "inline_link",
  },
};
await db.insert(documents).values({
  siteId,
  kind: "voice_profile",
  title: "Voice profile (generated sample)",
  source: "generated",
  content: renderVoiceProfile(voiceProfile),
  attributes: voiceProfile.attributes,
});

// ---------------------------------------------------------------------------------------------
// Playbook: starter, one manual version, one applied editorial proposal, one pending research
// ---------------------------------------------------------------------------------------------

await ensureStarterPlaybook(db, siteId);
await applyManualChange(
  db,
  siteId,
  {
    action: "modify",
    key: "ttl-1",
    set: {
      body: "Write a title that says what the article is about in plain words, ideally under about 60 characters so it is not cut off in search results. Put the main topic first.",
      set_aside_when:
        "A longer title is clearer for a how-to with two parts, or a short one reads better for a recipe-style post.",
    },
    rationale: "Our titles are shorter than the generic advice.",
  },
  { actorUserId: actor, note: "Tighten the title rule" },
);
const editorial = await createProposal(
  db,
  siteId,
  {
    source: "editorial",
    summary: "Editors asked for a short summary section at the end of every guide.",
    changes: [
      {
        action: "add",
        rule: {
          key: "end-with-summary",
          title: "End with a short summary",
          body: "Close each guide with a section of two or three sentences that repeats the main settings and links to one related article.",
          why: "Readers who skim to the end get the settings in one place, and the closing link keeps them on the site.",
          applies_to: "Step-by-step guides longer than about 800 words.",
          set_aside_when:
            "The article is a short answer or a list where a summary would repeat itself.",
          category: "structure",
          evidence_level: "practitioner_consensus",
          sources: [],
          evidence: {},
        },
        rationale: "Raised in three editor comments on recent drafts.",
      },
    ],
  },
  { actorUserId: actor },
);
await decideProposal(
  db,
  siteId,
  editorial.id,
  editorial.changes.map((c) => ({ change_id: c.id, approve: true })),
  actor,
);
// A research run: the quotes are from the pages named, the rest is sample data.
const researchFindings = [
  {
    action: "modify",
    key: "lnk-2",
    title: "Link to related articles where they help the reader",
    fields: ["body"],
    set: {
      body: "Link to the site's related posts at the point where a reader would want them. Every article should also have a link from at least one older post.",
    },
    url: "https://developers.google.com/search/docs/crawling-indexing/links-crawlable",
    quote:
      "Every page you care about should have a link from at least one other page on your site.",
    reason: "The page asks for at least one link to every page, which the rule only suggests.",
  },
  {
    action: "modify",
    key: "meta-1",
    title: "Write a unique description that summarises the article",
    fields: ["body"],
    set: {
      body: "Say in the description what the reader gets, with a concrete detail or two. No keyword lists, and no text shared with other pages. Title, main heading and description should clearly be about the same article, and a year in one must match the others.",
    },
    url: "https://developers.google.com/search/docs/appearance/title-link",
    quote:
      "Google Search may detect this inconsistency and uses the right date from the visible title on the page in the title link",
    reason: "The page shows that a title and a heading with different years get rewritten.",
  },
  {
    action: "add",
    key: "review-old-articles",
    title: "Look at published articles again",
    fields: [],
    set: {},
    url: "https://developers.google.com/search/docs/fundamentals/seo-starter-guide",
    quote:
      "Check in on previously published content and update it as needed, or even delete it if it's not relevant anymore.",
    reason: "No rule says when to look at an article again after it is published.",
  },
  {
    action: "retire",
    key: "pas-1",
    title: "Make key sentences understandable on their own",
    fields: [],
    set: {},
    url: "https://developers.google.com/search/docs/appearance/ai-features",
    quote:
      "There's no requirement to break your content into tiny pieces for AI to better understand it.",
    reason: "The page says that articles need no special structure for AI answers.",
  },
] as const;
const research = await createProposal(db, siteId, {
  source: "research",
  summary: `Playbook research checked ${SEED_WATCH_LIST.length} sources: 0 read for the first time, 4 changed, ${SEED_WATCH_LIST.length - 5} unchanged, 1 failed. Proposed: 2 changed rules, 1 new, 1 retired.`,
  changes: researchFindings.map((f) => {
    const citation = {
      url: f.url,
      title: SEED_WATCH_LIST.find((e) => e.url === f.url)?.title ?? f.url,
      accessed: null,
    };
    const base = {
      rationale: f.reason,
      evidence: { kind: "research", quote: f.quote, citations: [citation] },
    };
    if (f.action === "modify") return { action: f.action, key: f.key, set: f.set, ...base };
    if (f.action === "retire") return { action: f.action, key: f.key, ...base };
    return {
      action: f.action,
      rule: {
        key: f.key,
        title: f.title,
        body: "Go through published articles about once a year. Correct what is outdated, and remove an article nobody needs any more.",
        why: "Google's starter guide advises checking published content and updating or deleting it.",
        applies_to: "Published articles.",
        category: "freshness",
        acted_by: "publisher",
        evidence_level: "documented",
        sources: [citation],
      },
      ...base,
    };
  }),
});
const failedSource = "https://www.seerinteractive.com/insights/rss.xml";
const researchReport: ResearchRunReport = {
  job_id: null,
  outcome: "proposed",
  pages: SEED_WATCH_LIST.map((e) => {
    const failed = e.url === failedSource;
    const changed = researchFindings.some((f) => f.url === e.url);
    return {
      url: e.url,
      title: e.title,
      kind: e.type,
      authority: e.authority,
      status: failed ? "failed" : changed ? "changed" : "unchanged",
      error: failed ? "The page answered with HTTP 503." : null,
      failed_runs: failed ? 3 : 0,
      note: "",
    };
  }),
  checks: [
    {
      key: "lnk-2",
      title: "Link to related articles where they help the reader",
      url: researchFindings[0].url,
      supported: true,
      quote: researchFindings[0].quote,
      reason: "",
    },
    {
      key: "src-1",
      title: "Name a source when it matters who said it",
      url: researchFindings[0].url,
      supported: false,
      quote: "",
      reason: "The page covers links that cite a source, not naming a source in the text.",
    },
  ],
  proposed: researchFindings.map(({ action, key, title, fields, reason, url }) => ({
    ...{ action, key, title, reason, url },
    fields: [...fields],
  })),
  suggestions: [],
  dropped: [
    {
      key: "title-length",
      reason: "The quote is not on the page.",
      url: researchFindings[1].url,
    },
  ],
  active_rules: SEED_RULES.length,
  max_rules: 30,
};
await db
  .update(playbookProposals)
  .set({ runReport: researchReport })
  .where(eq(playbookProposals.id, research.id));
await db.insert(watchedPages).values(
  researchReport.pages.map((p) => ({
    siteId,
    url: p.url,
    lastCheckedAt: ago(3),
    lastChangedAt: p.status === "changed" ? ago(3) : null,
    lastError: p.error,
    failedRuns: p.failed_runs,
  })),
);
const playbookVersion = await getCurrentVersion(db, siteId);

// ---------------------------------------------------------------------------------------------
// Content generator: invented brewing guides
// ---------------------------------------------------------------------------------------------

type Spec = {
  title: string;
  keyword: string;
  slug: string;
  ratio: string;
  grind: string;
  temp: string;
  time: string;
  gear: string[];
  steps: string[];
  mistakes: string[];
  related: { slug: string; anchor: string };
  source: { url: string; title: string };
};

const SPECS: Record<string, Spec> = {
  pourover: {
    title: "How to Brew Pour-Over Coffee at Home",
    keyword: "pour-over coffee",
    slug: "brew-pour-over-coffee",
    ratio: "1 part coffee to 16 parts water, for example 20 g of coffee and 320 g of water",
    grind: "medium-fine, a little coarser than table salt",
    temp: "92 to 96 °C (198 to 205 °F)",
    time: "2 minutes 30 seconds to 3 minutes 30 seconds",
    gear: [
      "a pour-over dripper and paper filters",
      "a gooseneck or small-spout kettle",
      "a kitchen scale with a timer",
      "a burr grinder",
      "a mug or glass server",
    ],
    steps: [
      "Rinse the paper filter with hot water, then discard the water.",
      "Add 20 g of ground coffee and level the bed with a gentle shake.",
      "Start the timer and pour 50 g of water to wet all of the grounds.",
      "Wait 40 seconds, then pour slowly in circles until the scale shows 320 g.",
      "Let the water drain through, ideally by 3 minutes.",
      "Swirl the server and taste the coffee while it is still hot.",
    ],
    mistakes: [
      "Pouring too fast, which pushes water through the coffee before it extracts.",
      "Skipping the pre-wet, which leaves dry pockets in the coffee bed.",
      "Using a grind that changes from day to day because the grinder setting was not noted.",
    ],
    related: { slug: "grind-size-guide", anchor: "our grind size guide" },
    source: {
      url: "https://en.wikipedia.org/wiki/Coffee_preparation",
      title: "Coffee preparation",
    },
  },
  frenchpress: {
    title: "French Press Coffee: A Clear Step-by-Step Method",
    keyword: "french press coffee",
    slug: "french-press-coffee-method",
    ratio: "1 part coffee to 15 parts water, for example 30 g of coffee and 450 g of water",
    grind: "coarse, similar to sea salt",
    temp: "93 to 96 °C (199 to 205 °F)",
    time: "4 minutes of steeping",
    gear: [
      "a french press",
      "a kettle",
      "a kitchen scale with a timer",
      "a burr grinder set coarse",
      "a spoon for stirring",
    ],
    steps: [
      "Warm the press with hot water and pour it out.",
      "Add 30 g of coarse coffee and start the timer as you pour in 450 g of water.",
      "Stir once gently to submerge the crust of grounds.",
      "Put the lid on with the plunger up and wait 4 minutes.",
      "Press the plunger down slowly, using steady pressure.",
      "Serve at once, because coffee left on the grounds keeps extracting.",
    ],
    mistakes: [
      "Using a fine grind, which clogs the mesh and makes the cup bitter and muddy.",
      "Leaving the coffee in the press after plunging, so it keeps extracting.",
      "Plunging with force, which stirs up the fine particles.",
    ],
    related: { slug: "water-for-coffee", anchor: "the guide to water" },
    source: { url: "https://en.wikipedia.org/wiki/French_press", title: "French press" },
  },
  aeropress: {
    title: "AeroPress Coffee: Recipe, Timing and Troubleshooting",
    keyword: "aeropress coffee",
    slug: "aeropress-coffee-recipe",
    ratio: "1 part coffee to 14 parts water, for example 15 g of coffee and 210 g of water",
    grind: "medium, like fine sand",
    temp: "85 to 94 °C (185 to 201 °F)",
    time: "about 2 minutes in total",
    gear: [
      "an AeroPress with paper filters",
      "a kettle",
      "a scale with a timer",
      "a burr grinder",
      "a sturdy mug",
    ],
    steps: [
      "Rinse the paper filter in the cap and attach the cap to the chamber.",
      "Place the chamber on a mug, add 15 g of coffee and start the timer.",
      "Pour 210 g of water and stir for 10 seconds.",
      "Insert the plunger a little way to stop dripping and wait until 1 minute 30 seconds.",
      "Press gently for about 30 seconds until you hear a hiss.",
      "Taste the cup, and add hot water if you want it milder.",
    ],
    mistakes: [
      "Pressing hard and fast, which can bring bitterness and make the press difficult.",
      "Using water that is too hot for a light roast, which can taste harsh.",
      "Changing three settings at once, so you cannot tell which one helped.",
    ],
    related: { slug: "french-press-coffee-method", anchor: "our french press method" },
    source: { url: "https://en.wikipedia.org/wiki/AeroPress", title: "AeroPress" },
  },
  moka: {
    title: "Moka Pot Coffee: How to Avoid a Bitter Cup",
    keyword: "moka pot coffee",
    slug: "moka-pot-coffee-guide",
    ratio: "1 part coffee to 10 parts water, for example 16 g of coffee and 160 g of water",
    grind: "fine, but coarser than espresso",
    temp: "90 to 95 °C (194 to 203 °F), straight from a kettle",
    time: "4 to 5 minutes on medium-low heat",
    gear: [
      "a moka pot",
      "a kettle",
      "a burr grinder",
      "a heat source with low settings",
      "a damp towel to cool the base",
    ],
    steps: [
      "Fill the base with hot water to just below the safety valve.",
      "Fill the basket with ground coffee, level it, and do not tamp.",
      "Screw the top on firmly, using a cloth on the hot base.",
      "Heat on medium-low with the lid open and watch the spout.",
      "When the coffee turns pale and begins to sputter, remove the pot from the heat.",
      "Cool the base under a cold tap or with a damp towel to stop the brew, then pour.",
    ],
    mistakes: [
      "Using high heat, which overheats the water and makes the coffee taste burnt.",
      "Tamping the grounds, which raises the pressure and can strain the pot.",
      "Leaving the pot on the stove until it sputters loudly.",
    ],
    related: { slug: "grind-size-guide", anchor: "the grind size guide" },
    source: { url: "https://en.wikipedia.org/wiki/Moka_pot", title: "Moka pot" },
  },
  coldbrew: {
    title: "Cold Brew Coffee at Home: Ratios, Time and Storage",
    keyword: "cold brew coffee",
    slug: "cold-brew-coffee-at-home",
    ratio:
      "1 part coffee to 8 parts water for a concentrate, for example 100 g of coffee and 800 g of water",
    grind: "coarse, similar to sea salt",
    temp: "fridge or room temperature, filtered if you can",
    time: "12 to 16 hours in the refrigerator",
    gear: [
      "a large jar with a lid",
      "a fine mesh strainer and a paper filter",
      "a kitchen scale",
      "a burr grinder set coarse",
      "a clean bottle for storage",
    ],
    steps: [
      "Weigh 100 g of coarse coffee into the jar.",
      "Add 800 g of cold filtered water and stir until all the grounds are wet.",
      "Cover the jar and refrigerate for 12 to 16 hours.",
      "Strain through the mesh strainer, then again through a paper filter.",
      "Dilute the concentrate with an equal amount of water or milk, and add ice.",
      "Store the rest in a sealed bottle in the refrigerator.",
    ],
    mistakes: [
      "Steeping for much longer than 16 hours, which can make the coffee woody.",
      "Skipping the second filtration, which leaves silt in the glass.",
      "Keeping the concentrate for weeks; use it within about a week.",
    ],
    related: { slug: "coffee-storage-basics", anchor: "our storage basics" },
    source: {
      url: "https://en.wikipedia.org/wiki/Coffee_preparation",
      title: "Coffee preparation",
    },
  },
  espresso: {
    title: "Home Espresso for Beginners: What You Really Need",
    keyword: "home espresso",
    slug: "home-espresso-beginners",
    ratio: "1 part coffee to 2 parts liquid espresso, for example 18 g in and 36 g out",
    grind: "fine, adjusted until the shot takes 25 to 30 seconds",
    temp: "92 to 95 °C (198 to 203 °F), set by the machine",
    time: "25 to 30 seconds of extraction",
    gear: [
      "an espresso machine with a pressure gauge or a stable pump",
      "a burr grinder with fine steps",
      "a scale that reads to 0.1 g",
      "a tamper that fits the basket",
      "a timer",
    ],
    steps: [
      "Weigh 18 g of coffee into the portafilter basket.",
      "Distribute the grounds evenly and tamp level with firm, even pressure.",
      "Lock in the portafilter and start the shot and the timer together.",
      "Stop when the cup holds 36 g, which should be about 25 to 30 seconds.",
      "Taste the shot and note the time, the weight and the flavour.",
      "Change only the grind setting for the next shot.",
    ],
    mistakes: [
      "Buying a machine first and a grinder second; the grinder matters more.",
      "Adjusting the dose, grind and ratio at the same time.",
      "Judging a shot by its colour alone instead of tasting it.",
    ],
    related: { slug: "grind-size-guide", anchor: "the grind size guide" },
    source: { url: "https://en.wikipedia.org/wiki/Espresso", title: "Espresso" },
  },
};

const FAQ = [
  {
    q: "How much coffee should I use?",
    a: (s: Spec) =>
      `Weigh it. For ${s.keyword}, start with ${s.ratio}. A scale makes the recipe repeatable, and you can then adjust the ratio in small steps to match your taste.`,
  },
  {
    q: "How fresh should the beans be?",
    a: () =>
      "Coffee tastes best from about one week to four weeks after the roast date. Store the beans in an airtight container away from heat and light, and grind just before brewing.",
  },
  {
    q: "Can I use pre-ground coffee?",
    a: () =>
      "Yes, but it goes stale faster and you cannot adjust the grind. If you use pre-ground coffee, buy small bags, and ask the roaster to grind for your method.",
  },
];

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

type BodyOptions = {
  image?: { file: string; alt: string };
  skipHeading?: boolean;
  noExternalLink?: boolean;
  /** Replaces the intro's first paragraph. */
  intro?: string;
};

/** A 700 to 1,200 word guide for a spec. Plain paragraphs under 100 words. */
function guideHtml(s: Spec, o: BodyOptions = {}): string {
  const k = s.keyword;
  const img = o.image
    ? `<p><img src="/media/${o.image.file}" alt="${o.image.alt}" width="800" height="450"></p>`
    : "";
  const parts = [
    `<p>${o.intro ?? `${cap(k)} gives a clear, repeatable cup when you control a few variables: the dose of coffee, the amount of water, the grind, the water temperature and the contact time. This guide explains each one for ${k} and shows what to change when the cup tastes off.`}</p>`,
    `<p>The short version: use ${s.ratio}. Grind ${s.grind}. Use water at ${s.temp}, and aim for ${s.time}. Everything below explains why these starting points work and how to change them one at a time.</p>`,
    img,
    `<h2>What you need for ${k}</h2>`,
    `<p>You do not need much equipment, but a few items make the result repeatable. A scale matters most, because it turns a vague recipe into numbers you can compare from one day to the next.</p>`,
    `<ul>${s.gear.map((g) => `<li>${cap(g)}</li>`).join("")}</ul>`,
    `<h2>Ratio and grind size for ${k}</h2>`,
    `<p>A brew ratio is the weight of coffee compared with the weight of water. For this method, a good starting point is ${s.ratio}. Weigh both the coffee and the water instead of using scoops, because beans differ in density and a scoop of a dark roast weighs less than a scoop of a light roast. Once the ratio is fixed, you can change the taste by changing the grind or the time without wondering which variable moved.</p>`,
    `<h3>Choosing the grind</h3>`,
    `<p>Grind size controls how quickly water pulls flavour out of the coffee. A finer grind exposes more surface and extracts faster, and a coarser grind extracts more slowly. For this method, grind ${s.grind}. If you only have a blade grinder, expect uneven particles, which makes the cup taste both sharp and bitter at once; a burr grinder gives a far more even result.</p>`,
    `<p>Change the grind in small steps. If the cup tastes sour or thin, grind a little finer. If it tastes bitter or dry, grind a little coarser. Change one setting at a time and write down what you did, so that you can return to a cup you liked.</p>`,
    `<h3>Water temperature and quality</h3>`,
    `<p>Water temperature changes how much is extracted as well. Use water at ${s.temp}. Darker roasts tend to taste better at the lower end of a range, and lighter roasts at the higher end. If you do not have a thermometer, let boiling water rest for about thirty to sixty seconds before you pour.</p>`,
    `<p>Water makes up almost all of the cup, so its quality matters. If your tap water tastes of chlorine or leaves heavy scale in the kettle, use filtered water. Avoid distilled water, because a little mineral content helps the water pull flavour from the coffee.</p>`,
    `<h2>Step by step</h2>`,
    `<ol>${s.steps.map((x) => `<li>${x}</li>`).join("")}</ol>`,
    `<p>Timing the brew with a phone or kitchen timer helps you repeat it. The target is ${s.time}. If you finish much faster, the grind was probably too coarse; if it takes much longer, it was probably too fine.</p>`,
    o.skipHeading ? `<h4>Fine-tuning with notes</h4>` : "",
    `<h2>Common mistakes with ${k}</h2>`,
    `<p>Most problems come from a small number of habits. Fixing them usually matters more than buying new equipment.</p>`,
    `<ul>${s.mistakes.map((x) => `<li>${x}</li>`).join("")}</ul>`,
    `<p>Keep notes for the first week. A line with the date, beans, dose, grind setting and one word for the taste is enough, and it turns guessing into a method.</p>`,
    `<h2>Frequently asked questions</h2>`,
    ...FAQ.flatMap((f) => [`<h3>${f.q}</h3>`, `<p>${f.a(s)}</p>`]),
    `<h2>Summary</h2>`,
    `<p>For ${k}, weigh your coffee and water, start from ${s.ratio}, and keep the grind and the time in the ranges above.${
      o.noExternalLink
        ? ""
        : ` The background on each method is summarised on <a href="${s.source.url}">${s.source.title}</a>.`
    } For the next step, read <a href="${SITE_URL}/${s.related.slug}/">${s.related.anchor}</a> and <a href="${SITE_URL}/guides/">the full list of guides</a>.</p>`,
  ];
  return sanitizeArticleHtml(parts.join("\n"));
}

const HE_BODY = sanitizeArticleHtml(`
<p>קפה פילטר הוא דרך פשוטה להכין כוס קפה נקייה בבית. במדריך הזה נסביר את היחס בין הקפה למים, את גודל הטחינה ואת הזמן, ונראה מה לשנות כשהטעם לא מוצלח.</p>
<h2>מה צריך כדי להכין קפה פילטר</h2>
<p>צריך משפך עם פילטרים, קומקום, משקל מטבח וטוחנת קפה. המשקל חשוב במיוחד, כי הוא הופך מתכון מעורפל למספרים שאפשר להשוות בין יום ליום.</p>
<ul><li>משפך ופילטרים מנייר</li><li>קומקום עם פיה צרה</li><li>משקל עם שעון עצר</li><li>טוחנת קפה</li></ul>
<h2>יחס קפה למים וגודל טחינה</h2>
<p>נקודת פתיחה טובה היא 20 גרם קפה ל־320 גרם מים. טחינה בינונית־דקה מתאימה לרוב המשפכים. אם הקפה חמוץ ודליל, טוחנים מעט יותר דק. אם הוא מר ויבש, טוחנים מעט יותר גס.</p>
<h3>טמפרטורת המים</h3>
<p>מים בטמפרטורה של 92 עד 96 מעלות צלזיוס מתאימים לרוב הקלייה. אם אין מד חום, מחכים בין שלושים לשישים שניות אחרי שהמים רותחים.</p>
<h2>שלב אחר שלב</h2>
<ol><li>שוטפים את הפילטר במים חמים.</li><li>מוסיפים 20 גרם קפה טחון.</li><li>יוצקים 50 גרם מים ומחכים ארבעים שניות.</li><li>יוצקים לאט במעגלים עד 320 גרם.</li><li>מחכים שהמים יזלפו, בערך שלוש דקות.</li></ol>
<h2>סיכום</h2>
<p>שוקלים, מתחילים מהיחס שלמעלה ומשנים הגדרה אחת בכל פעם. כך מגיעים לכוס שאוהבים וחוזרים עליה.</p>`);

// ---------------------------------------------------------------------------------------------
// Images (drawn illustrations)
// ---------------------------------------------------------------------------------------------

// Flat illustrations. Each scene is drawn with the table line at y = 0 and x = 0 in the middle,
// then scaled to fit the picture, so one drawing serves every size.
const C = {
  wall: "#efe3d3",
  glow: "#e8d6bf",
  wood: "#b98a63",
  edge: "#9d714e",
  dark: "#3e2c24",
  coffee: "#6a4130",
  crema: "#c08a52",
  cream: "#f8f2e8",
  shade: "#e2d5c3",
  clay: "#c4694a",
  sage: "#8a9a7b",
  sky: "#6f8391",
  gold: "#d9a44b",
  steel: "#c3c8cb",
  iron: "#8d959b",
  glass: "#fbf8f2",
  rim: "#a99a88",
};

const path = (d: string, fill: string, extra = "") => `<path d="${d}" fill="${fill}" ${extra}/>`;
const line = (d: string, color: string, width: number, extra = "") =>
  path(
    d,
    "none",
    `stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}`,
  );
const rect = (x: number, y: number, w: number, h: number, fill: string, rx = 0, extra = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" ${extra}/>`;
const oval = (cx: number, cy: number, rx: number, ry: number, fill: string, extra = "") =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" ${extra}/>`;
const shadow = (x: number, w: number, y = 2) => oval(x, y, w / 2, 9, C.dark, 'opacity="0.18"');
const steam = (x: number, y: number) =>
  [-16, 4, 24]
    .map((dx, i) =>
      line(`M${x + dx} ${y - i * 4}c-10-14 10-24 0-40s8-22 2-34`, "#fff", 6, 'opacity="0.75"'),
    )
    .join("");
const bean = (x: number, y: number, turn: number) =>
  `<g transform="translate(${x} ${y}) rotate(${turn})">${oval(0, 0, 11, 7.5, C.coffee)}${line("M-8 0q4-4 8 0t8 0", C.dark, 1.8)}</g>`;
/** A mug standing at (x, y), with the handle on one side. */
const mug = (x: number, w: number, h: number, color: string, side = 1, y = 0) =>
  shadow(x, w * 1.25, y + 2) +
  line(
    `M${x + (side * w) / 2 - side * 4} ${y - h * 0.76}c${side * w * 0.42} 0 ${side * w * 0.42} ${h * 0.52} 0 ${h * 0.52}`,
    color,
    w * 0.13,
  ) +
  path(`M${x - w / 2} ${y - h}h${w}v${h - 16}q0 16-16 16h${32 - w}q-16 0-16-16z`, color) +
  rect(x - w / 2 + 9, y - h + 14, 7, h - 34, "#fff", 4, 'opacity="0.28"') +
  oval(x, y - h, w / 2, 9, C.shade) +
  oval(x, y - h + 1, w / 2 - 6, 6, C.coffee);
/** A gooseneck kettle; the spout points to the left. */
const kettle = (x: number, color: string) =>
  shadow(x, 170) +
  line(`M${x + 46} -104c58-6 56 78 8 74`, C.dark, 13) +
  line(`M${x - 50} -34c-46-4-24-92-58-112q-8-5-18 2`, color, 11) +
  path(`M${x - 62} 0l10-96q4-30 52-30t52 30l10 96z`, color) +
  path(`M${x - 46} -10l8-82q3-16 20-20l-9 102z`, "#fff", 'opacity="0.22"') +
  rect(x - 62, -9, 124, 9, C.dark, 3) +
  oval(x, -124, 30, 7, C.dark) +
  oval(x, -133, 11, 7, C.dark);
const glass = (d: string) =>
  path(d, C.glass, `opacity="0.72" stroke="${C.rim}" stroke-width="4" stroke-linejoin="round"`);
const shine = (x: number, y: number, h: number) => rect(x, y, 9, h, "#fff", 4, 'opacity="0.55"');
/** A digit of a scale's readout, drawn with strokes. */
const digit = (x: number, d: string) => line(`M${x} -40${d}`, "#d7f0c8", 4);

type Scene =
  | "pourover"
  | "frenchpress"
  | "aeropress"
  | "moka"
  | "coldbrew"
  | "espresso"
  | "grinder"
  | "counter"
  | "kettle"
  | "scale"
  | "tasting"
  | "beans";

/** Width and height of the drawing, and its shapes. */
const SCENES: Record<Scene, () => [number, number, string]> = {
  pourover: () => [
    460,
    300,
    shadow(-80, 170) +
      glass("M-140-118h120l18 100q2 18-18 18h-120q-20 0-18-18z") +
      path("M-148-66h136l9 50q1 12-12 12h-130q-13 0-12-12z", C.coffee) +
      oval(-80, -66, 68, 6, C.crema) +
      shine(-138, -104, 76) +
      rect(-150, -134, 140, 16, C.clay, 8) +
      path("M-142-214h124l-28 80h-68z", C.clay) +
      path("M-128-206h18l12 66h-12z", "#fff", 'opacity="0.25"') +
      oval(-80, -214, 70, 10, C.shade) +
      oval(-80, -213, 60, 7, C.coffee) +
      steam(-84, -228) +
      kettle(128, C.sky),
  ],
  frenchpress: () => [
    500,
    320,
    rect(-240, -16, 480, 22, C.edge, 10) +
      rect(-240, -20, 480, 14, "#cf9f70", 7) +
      line("M-72-176c-52-4-52 126 0 122", C.dark, 17, 'transform="translate(-28 0)"') +
      glass("M-108-206h116v180q0 8-8 8h-100q-8 0-8-8z") +
      rect(-103, -140, 106, 116, C.coffee, 5) +
      oval(-50, -140, 53, 6, C.crema) +
      shine(-96, -196, 150) +
      rect(-116, -186, 132, 11, C.iron, 4) +
      rect(-116, -46, 132, 11, C.iron, 4) +
      rect(-112, -26, 124, 12, C.iron, 4) +
      rect(-114, -222, 128, 18, C.steel, 7) +
      rect(-54, -272, 8, 52, C.iron) +
      oval(-50, -276, 20, 13, C.dark) +
      mug(92, 72, 82, C.cream, 1, -20) +
      mug(186, 66, 72, C.clay, 1, -20) +
      steam(92, -116),
  ],
  aeropress: () => [
    320,
    330,
    mug(0, 128, 112, C.sage) +
      rect(-70, -128, 140, 16, C.dark, 6) +
      glass("M-50-230h100v102h-100z") +
      rect(-45, -190, 90, 62, C.coffee) +
      oval(0, -190, 45, 5, C.crema) +
      rect(-62, -236, 124, 12, C.dark, 5) +
      rect(-38, -284, 76, 90, C.iron, 6, 'opacity="0.92"') +
      rect(-42, -196, 84, 14, C.dark, 6) +
      rect(-52, -298, 104, 18, C.dark, 8) +
      shine(-44, -222, 82) +
      line("M34-164h9M34-148h9M28-180h15", C.rim, 3) +
      steam(96, -110),
  ],
  moka: () => [
    440,
    330,
    // Hob: a plate, a burner with its grate and small flames.
    rect(-205, -26, 410, 34, "#4a4340", 9) +
      rect(-205, -26, 410, 9, "#6b625e", 4) +
      [-150, -112, 112, 150]
        .map((x) => oval(x, -7, 9, 9, C.cream) + line(`M${x} -13v6`, C.dark, 3))
        .join("") +
      oval(0, -28, 92, 9, C.dark) +
      [-82, -58, -34, 26, 50, 74]
        .map(
          (x) =>
            path(`M${x} -30q-11-13 4-34q15 21 4 34z`, "#6f93c4") +
            path(`M${x + 1} -32q-4-8 3-18q7 10 3 18z`, "#f4b45a"),
        )
        .join("") +
      line("M-104-26l14-36h180l14 36", C.dark, 7) +
      // Base, waist, top and the open lid.
      path("M-66-62l16-72h100l16 72z", C.steel) +
      path("M-20-62l4-72h32l4 72z", "#e4e7e8") +
      path("M20-62l-4-72h34l16 72z", C.iron) +
      rect(-56, -148, 112, 16, C.iron, 4) +
      path("M-48-148l-22-86h140l-22 86z", C.steel) +
      path("M-18-148l-8-86h52l-8 86z", "#e4e7e8") +
      path("M18-148l8-86h44l-22 86z", C.iron) +
      path("M-66-232l-30-12 36 34z", C.steel) +
      line("M64-224q62-4 56 28t-60 46", C.dark, 17) +
      rect(-70, -240, 140, 10, C.iron, 3) +
      `<g transform="rotate(38 70 -240)">${path("M-66-240q8-28 66-28t66 28z", C.steel)}${rect(-9, -284, 18, 20, C.dark, 7)}</g>` +
      steam(-22, -250),
  ],
  coldbrew: () => [
    430,
    310,
    shadow(-50, 190) +
      glass("M-130-190q0-18 22-28h116q22 10 22 28v168q0 22-22 22h-116q-22 0-22-22z") +
      rect(-124, -168, 148, 162, C.coffee, 16) +
      [
        [-108, -152, 12],
        [-52, -160, -14],
        [-20, -118, 22],
        [-92, -96, -8],
      ]
        .map(([x = 0, y = 0, a = 0]) =>
          rect(
            x,
            y,
            36,
            34,
            "#dcebf0",
            8,
            `opacity="0.55" transform="rotate(${a} ${x + 18} ${y + 17})"`,
          ),
        )
        .join("") +
      shine(-116, -180, 150) +
      rect(-114, -246, 128, 30, C.gold, 8) +
      line("M-92-238v14M-64-238v14M-36-238v14M-8-238v14", "#b9863a", 4) +
      [
        [72, -38, -6],
        [118, -36, 10],
        [96, -72, 18],
        [164, -34, -14],
      ]
        .map(
          ([x = 0, y = 0, a = 0]) =>
            shadow(x + 18, 46) +
            rect(
              x,
              y,
              38,
              36,
              "#d8ecf2",
              9,
              `stroke="#8fb4c2" stroke-width="3" transform="rotate(${a} ${x + 19} ${y + 18})"`,
            ) +
            line(`M${x + 9} ${y + 10}h12`, "#fff", 5),
        )
        .join(""),
  ],
  espresso: () => [
    320,
    220,
    shadow(0, 280) +
      oval(0, -12, 138, 18, C.shade) +
      oval(0, -17, 134, 16, C.cream) +
      oval(0, -18, 74, 8, C.shade) +
      line("M56-86c48-8 46 50-6 46", C.cream, 15) +
      path("M-68-104h136q-4 62-30 82q-10 8-38 8t-38-8q-26-20-30-82z", C.cream) +
      path("M-56-92q4 46 24 66l-12-2q-18-22-20-62z", C.shade) +
      oval(0, -104, 68, 14, C.shade) +
      oval(0, -103, 60, 10, C.crema) +
      oval(-10, -103, 28, 4, "#d9a86a") +
      steam(-2, -124) +
      bean(-118, -36, -20) +
      bean(112, -40, 30),
  ],
  grinder: () => [
    400,
    330,
    shadow(-20, 180) +
      rect(-84, -200, 128, 200, C.steel, 16) +
      rect(-84, -200, 34, 200, "#e4e7e8", 16) +
      rect(12, -200, 32, 200, C.iron, 14) +
      rect(-90, -86, 140, 42, C.dark, 8) +
      [-72, -52, -32, -12, 8, 28].map((x) => line(`M${x} -76v10`, C.cream, 3)).join("") +
      path("M-28-50l8-12h-16z", C.gold) +
      rect(-70, -218, 100, 22, C.dark, 7) +
      rect(-30, -254, 20, 40, C.iron) +
      line("M-20-252h112v-26", C.iron, 13) +
      oval(92, -292, 20, 24, C.clay) +
      oval(-20, -254, 13, 9, C.dark) +
      [
        [88, -10, 15],
        [116, -8, -30],
        [138, -14, 60],
        [106, -26, 80],
        [-132, -9, -10],
        [-156, -8, 45],
      ]
        .map(([x = 0, y = 0, a = 0]) => bean(x, y, a))
        .join(""),
  ],
  counter: () => [
    420,
    240,
    mug(-70, 112, 118, C.clay, -1) +
      steam(-70, -134) +
      shadow(96, 150) +
      oval(96, -26, 70, 16, C.shade) +
      path("M26-26q6 26 70 26t70-26z", C.cream) +
      [
        [62, -30, 20],
        [92, -38, -25],
        [122, -30, 55],
        [80, -24, -60],
        [110, -23, 5],
        [140, -26, -15],
      ]
        .map(([x = 0, y = 0, a = 0]) => bean(x, y, a))
        .join("") +
      line("M-4-6h56", C.iron, 7) +
      oval(60, -7, 16, 7, C.steel) +
      bean(182, -8, 30),
  ],
  kettle: () => [
    380,
    290,
    kettle(10, C.clay) +
      `<g transform="rotate(8 84 -110)">${rect(80, -176, 7, 118, C.iron, 3)}${oval(84, -196, 30, 30, C.cream, `stroke="${C.iron}" stroke-width="7"`)}${line("M84-196l13-13", C.clay, 5)}${oval(84, -196, 4, 4, C.dark)}${line("M66-196h5M84-214v5M97-196h5", C.dark, 3)}</g>` +
      rect(66, -92, 24, 12, C.dark, 4) +
      steam(-118, -166),
  ],
  scale: () => [
    380,
    290,
    shadow(0, 310) +
      rect(-150, -62, 300, 62, C.dark, 16) +
      rect(-140, -72, 280, 14, C.steel, 7) +
      rect(-46, -50, 92, 38, "#26342a", 7) +
      digit(-30, "h16v12h-16v12h16") +
      digit(0, "h16v24h-16z") +
      line("M37-31h-10v9h10m0-9v16h-10", "#d7f0c8", 3) +
      mug(0, 118, 118, C.cream, 1, -72) +
      path("M-50-190q20-28 44-22q18-14 34 4q16 2 22 18q-50 14-100 0z", C.coffee) +
      [
        [-24, -198],
        [-2, -206],
        [18, -196],
        [32, -192],
        [-38, -192],
      ]
        .map(([x = 0, y = 0]) => oval(x, y, 4, 3, "#8c5a40"))
        .join(""),
  ],
  tasting: () => [
    520,
    230,
    rect(-245, -28, 490, 30, C.edge, 13) +
      rect(-245, -34, 490, 18, "#d3a677", 9) +
      [
        [-150, C.cream],
        [0, C.sage],
        [150, C.clay],
      ]
        .map(
          ([x, color]) =>
            mug(x as number, 88, 80, color as string, 1, -32) + steam(x as number, -128),
        )
        .join(""),
  ],
  beans: () => [
    400,
    340,
    rect(-190, -4, 380, 20, C.edge, 5) +
      shadow(-10, 230) +
      path("M-100 0l8-238h164l18 238q-95 10-190 0z", C.sage) +
      path("M46-238h26l18 238-30 3z", C.dark, 'opacity="0.16"') +
      path("M-94-238l6-52h152l8 52z", "#9dac8d") +
      rect(-96, -250, 170, 16, C.dark, 5, 'opacity="0.28"') +
      rect(-60, -172, 100, 100, C.cream, 50) +
      bean(-22, -122, -60) +
      bean(4, -116, -40) +
      [
        [108, -10, 15],
        [134, -9, -30],
        [122, -25, 70],
        [158, -10, 40],
        [-132, -10, -15],
        [-156, -9, 50],
      ]
        .map(([x = 0, y = 0, a = 0]) => bean(x, y, a))
        .join(""),
  ],
};

function sceneSvg(scene: Scene, w: number, h: number): string {
  const [sw, sh, shapes] = SCENES[scene]();
  const s = Math.min((w * 0.86) / sw, (h * 0.74) / sh);
  // The table line sits low in a wide picture and nearer the middle in a tall one.
  const floor = Math.round(Math.min(h * 0.84, h / 2 + (sh * s) / 2));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${rect(0, 0, w, h, C.wall)}${oval(w / 2, floor - (sh * s) / 2, sw * s * 0.54, sh * s * 0.62, C.glow)}${rect(0, floor, w, h - floor, C.wood)}${rect(0, floor, w, 3 * s, C.edge)}<g transform="translate(${w / 2} ${floor + 4 * s}) scale(${s})">${shapes}</g></svg>`;
}

type ImageSpec = {
  w: number;
  h: number;
  fmt: "png" | "jpeg" | "webp";
  scene: Scene;
  description: string;
  alt: string;
  tags: string[];
  origin: "upload" | "wordpress" | "generated";
  needsDescription?: boolean;
};

const IMAGE_SPECS: ImageSpec[] = [
  {
    w: 1600,
    h: 900,
    fmt: "jpeg",
    scene: "pourover",
    description: "A pour-over dripper on a glass server with a gooseneck kettle beside it.",
    alt: "Pour-over dripper on a glass server",
    tags: ["pour-over", "kettle"],
    origin: "upload",
  },
  {
    w: 1200,
    h: 800,
    fmt: "png",
    scene: "frenchpress",
    description: "A french press with the plunger raised, next to two mugs on a wooden board.",
    alt: "French press and two mugs on a wooden board",
    tags: ["french-press"],
    origin: "upload",
  },
  {
    w: 800,
    h: 800,
    fmt: "webp",
    scene: "aeropress",
    description: "An AeroPress standing on a mug during the press step.",
    alt: "AeroPress on a mug",
    tags: ["aeropress"],
    origin: "wordpress",
  },
  {
    w: 1600,
    h: 900,
    fmt: "jpeg",
    scene: "moka",
    description: "A moka pot on a gas hob with the lid open.",
    alt: "Moka pot on a hob",
    tags: ["moka-pot", "stovetop"],
    origin: "upload",
  },
  {
    w: 1920,
    h: 1080,
    fmt: "png",
    scene: "coldbrew",
    description: "A glass jar of cold brew coffee concentrate with ice cubes beside it.",
    alt: "Jar of cold brew concentrate with ice",
    tags: ["cold-brew"],
    origin: "upload",
  },
  {
    w: 640,
    h: 480,
    fmt: "jpeg",
    scene: "espresso",
    description: "A double espresso in a small white cup with a thin layer of crema.",
    alt: "Espresso in a white cup",
    tags: ["espresso"],
    origin: "wordpress",
  },
  {
    w: 1200,
    h: 630,
    fmt: "webp",
    scene: "grinder",
    description: "A hand burr grinder with a dial for adjusting the grind size.",
    alt: "Hand burr grinder with grind dial",
    tags: ["grinder", "grind-size"],
    origin: "upload",
  },
  {
    w: 900,
    h: 600,
    fmt: "jpeg",
    scene: "counter",
    description: "",
    alt: "",
    tags: ["needs-description"],
    origin: "upload",
    needsDescription: true,
  },
  {
    w: 1400,
    h: 700,
    fmt: "png",
    scene: "kettle",
    description: "A kettle with a thermometer clipped to the side, steam rising.",
    alt: "Kettle with a thermometer",
    tags: ["kettle", "temperature"],
    origin: "upload",
  },
  {
    w: 1000,
    h: 1000,
    fmt: "jpeg",
    scene: "scale",
    description: "A kitchen scale with a mug on it showing 20 grams of ground coffee.",
    alt: "Kitchen scale weighing ground coffee",
    tags: ["scale", "dose"],
    origin: "upload",
  },
  {
    w: 1600,
    h: 1067,
    fmt: "webp",
    scene: "tasting",
    description: "Three small cups on a tray, set up for a tasting of different brews.",
    alt: "Three cups set up for a tasting",
    tags: ["tasting"],
    origin: "wordpress",
  },
  {
    w: 800,
    h: 1200,
    fmt: "png",
    scene: "beans",
    description: "A bag of whole coffee beans with the top folded over, on a shelf.",
    alt: "Bag of whole coffee beans",
    tags: ["beans", "storage"],
    origin: "generated",
  },
];

async function makeImage(spec: ImageSpec): Promise<Buffer> {
  const base = sharp(Buffer.from(sceneSvg(spec.scene, spec.w, spec.h)));
  if (spec.fmt === "png") return base.png().toBuffer();
  if (spec.fmt === "webp") return base.webp({ quality: 80 }).toBuffer();
  return base.jpeg({ quality: 85 }).toBuffer();
}

const imageRows: (typeof images.$inferSelect)[] = [];
for (const [i, spec] of IMAGE_SPECS.entries()) {
  const bytes = await makeImage(spec);
  const stored = await storeMedia(mediaDir, bytes);
  const isProposal = i === IMAGE_SPECS.length - 1;
  const [row] = await db
    .insert(images)
    .values({
      siteId,
      storagePath: stored.fileName,
      mediaType: stored.media.mime,
      width: spec.w,
      height: spec.h,
      bytes: stored.bytes,
      sha256: stored.sha256,
      origin: spec.origin,
      status: isProposal ? "proposal" : "ready",
      description: spec.description,
      altText: spec.alt,
      tags: spec.tags,
      editedFields: i === 0 ? ["alt_text"] : [],
      prompt: isProposal
        ? "A bag of whole coffee beans with the top folded over, on a wooden shelf, soft daylight, no text, no logos."
        : null,
      model: isProposal ? "fixture" : null,
      wpMediaId: spec.origin === "wordpress" ? 5000 + i : null,
      sourceUrl:
        spec.origin === "wordpress"
          ? `${SITE_URL}/wp-content/uploads/2026/0${(i % 9) + 1}/image-${i}.jpg`
          : null,
      createdAt: ago(40 - i * 3),
    })
    .returning();
  imageRows.push(must(row, "image row"));
}
const img = (i: number) => must(imageRows[i], `image ${i}`);

// ---------------------------------------------------------------------------------------------
// Signals: two sources, ~300 rows, 8 clusters
// ---------------------------------------------------------------------------------------------

type Theme = { name: string; summary: string; subjects: string[] };
const THEMES: Theme[] = [
  {
    name: "Pour-over technique",
    summary: "Manual drip brewing: pouring, bloom, drippers and filters.",
    subjects: ["pour-over coffee", "v60 brewing", "coffee bloom", "paper filters"],
  },
  {
    name: "Immersion brewing",
    summary: "French press and AeroPress methods.",
    subjects: ["french press coffee", "aeropress coffee", "immersion brewing"],
  },
  {
    name: "Stovetop and moka pot",
    summary: "Moka pots and stovetop coffee makers.",
    subjects: ["moka pot coffee", "stovetop espresso maker", "moka pot heat"],
  },
  {
    name: "Cold brew",
    summary: "Cold brew concentrate, steeping time and storage.",
    subjects: ["cold brew coffee", "cold brew concentrate", "iced coffee"],
  },
  {
    name: "Home espresso",
    summary: "Entry-level espresso machines, dosing and shots.",
    subjects: ["home espresso", "espresso machine", "espresso grind"],
  },
  {
    name: "Grinders and grind size",
    summary: "Burr and blade grinders, settings and consistency.",
    subjects: ["burr grinder", "coffee grind size", "hand grinder"],
  },
  {
    name: "Water and kettles",
    summary: "Water quality, temperature and kettles.",
    subjects: ["water for coffee", "gooseneck kettle", "water temperature coffee"],
  },
  {
    name: "Beans, roasts and storage",
    summary: "Roast levels, freshness and keeping beans.",
    subjects: ["coffee beans", "light roast coffee", "storing coffee beans"],
  },
];
const KW_MODS = [
  "for beginners",
  "tips",
  "mistakes",
  "guide",
  "explained",
  "basics",
  "at home",
  "problems",
  "advice",
  "checklist",
  "examples",
  "facts",
  "common questions",
  "made simple",
  "comparison",
];
const Q_TEMPLATES = [
  "what is {s}",
  "how to get started with {s}",
  "is {s} worth it",
  "how to choose {s}",
  "what to know about {s}",
];

const [src1] = await db
  .insert(signalSources)
  .values({
    siteId,
    name: "Audience report (SparkToro-style export, sample)",
    format: "csv",
    mapping: {
      term: "Item",
      kind: {
        column: "Type",
        value_map: {
          Topic: "topic",
          Question: "question",
          Website: "website",
          Account: "account",
          Page: "page",
        },
      },
      weight: { column: "Affinity", scale: "auto" },
    },
    weight: 1,
    filename: "audience-report-sample.csv",
    status: "ready",
    createdAt: ago(21),
  })
  .returning();
const [src2] = await db
  .insert(signalSources)
  .values({
    siteId,
    name: "Keyword list with volumes (sample)",
    format: "csv",
    mapping: { term: "Keyword", kind: { fixed: "keyword" }, volume: "Monthly searches" },
    weight: 0.8,
    filename: "keywords-sample.csv",
    status: "ready",
    createdAt: ago(20),
  })
  .returning();
const source1 = must(src1, "source 1");
const source2 = must(src2, "source 2");

type RowIn = typeof signalRows.$inferInsert;
const rows1: RowIn[] = [];
const rows2: RowIn[] = [];
const clusterTerms: Record<
  string,
  {
    term: string;
    weight: number;
    volume: number | null;
    kind: "keyword" | "question" | "topic";
    source: string;
  }[]
> = {};
const seen = new Set<string>();
for (const theme of THEMES) {
  clusterTerms[theme.name] = [];
  for (const s of theme.subjects) {
    // topic row for source 1
    const topicTerm = s;
    if (!seen.has(`1:${topicTerm}`)) {
      seen.add(`1:${topicTerm}`);
      const w = Math.round((0.55 + rand() * 0.4) * 100) / 100;
      rows1.push({
        siteId,
        sourceId: source1.id,
        term: topicTerm,
        kind: "topic",
        weight: w,
        volume: null,
        extra: {},
      });
      clusterTerms[theme.name]?.push({
        term: topicTerm,
        weight: w,
        volume: null,
        kind: "topic",
        source: source1.name,
      });
    }
    for (const qt of Q_TEMPLATES.slice(0, 2 + Math.floor(rand() * 3))) {
      const term = qt.replace("{s}", s);
      if (seen.has(`1:${term}`)) continue;
      seen.add(`1:${term}`);
      const w = Math.round((0.3 + rand() * 0.5) * 100) / 100;
      rows1.push({
        siteId,
        sourceId: source1.id,
        term,
        kind: "question",
        weight: w,
        volume: null,
        extra: {},
      });
      clusterTerms[theme.name]?.push({
        term,
        weight: w,
        volume: null,
        kind: "question",
        source: source1.name,
      });
    }
    for (const mod of KW_MODS.filter(() => rand() < 0.42)) {
      const term = `${s} ${mod}`;
      if (seen.has(`2:${term}`)) continue;
      seen.add(`2:${term}`);
      const volume = Math.round(40 + rand() * rand() * 9000);
      const w = Math.min(1, Math.round((volume / 6000 + 0.1) * 100) / 100);
      rows2.push({
        siteId,
        sourceId: source2.id,
        term,
        kind: "keyword",
        weight: w,
        volume,
        extra: {},
      });
      clusterTerms[theme.name]?.push({
        term,
        weight: w,
        volume,
        kind: "keyword",
        source: source2.name,
      });
    }
  }
}
const audienceExtras: [string, "website" | "account" | "page"][] = [
  ["coffeegeek-forum.example", "website"],
  ["homebarista-talk.example", "website"],
  ["grind-and-brew.example", "website"],
  ["kitchen-gear-reviews.example", "website"],
  ["morning-rituals.example", "website"],
  ["tea-and-coffee-swap.example", "website"],
  ["@brew_ratio_daily", "account"],
  ["@kettle_notes", "account"],
  ["@grindsetting", "account"],
  ["@slowmorning_cup", "account"],
  ["@the_scale_nerd", "account"],
  ["Beginner's guide to brew ratios", "page"],
  ["Water chemistry for coffee, explained", "page"],
  ["How we compare grinders", "page"],
  ["Troubleshooting sour coffee", "page"],
  ["Small-kitchen coffee setup", "page"],
];
for (const [term, kind] of audienceExtras) {
  rows1.push({
    siteId,
    sourceId: source1.id,
    term,
    kind,
    weight: Math.round((0.35 + rand() * 0.5) * 100) / 100,
    volume: null,
    url:
      kind === "page"
        ? `https://${slugify(term)}.example/`
        : kind === "website"
          ? `https://${term}/`
          : null,
    extra: {},
  });
}
// top up to about 300 rows with extra long-tail keywords
for (const theme of THEMES) {
  for (const s of theme.subjects) {
    for (const mod of KW_MODS) {
      if (rows1.length + rows2.length >= 300) break;
      const term = `${s} ${mod}`;
      if (seen.has(`2:${term}`)) continue;
      seen.add(`2:${term}`);
      const volume = Math.round(20 + rand() * rand() * 3000);
      rows2.push({
        siteId,
        sourceId: source2.id,
        term,
        kind: "keyword",
        weight: Math.min(1, Math.round((volume / 6000 + 0.05) * 100) / 100),
        volume,
        extra: {},
      });
    }
  }
}
await db.insert(signalRows).values(rows1);
await db.insert(signalRows).values(rows2);
await db
  .update(signalSources)
  .set({ rowCount: rows1.length })
  .where(eq(signalSources.id, source1.id));
await db
  .update(signalSources)
  .set({ rowCount: rows2.length })
  .where(eq(signalSources.id, source2.id));

const runId = randomUUID();
const clusterRows: (typeof topicClusters.$inferSelect)[] = [];
for (const [i, theme] of THEMES.entries()) {
  const terms = [...(clusterTerms[theme.name] ?? [])]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 12);
  const totalVolume = terms.reduce((n, t) => n + (t.volume ?? 0), 0);
  const [row] = await db
    .insert(topicClusters)
    .values({
      siteId,
      name: theme.name,
      summary: theme.summary,
      score: Math.round((0.92 - i * 0.08) * 100) / 100,
      terms,
      evidence: {
        sources: [
          { name: source1.name, rows: terms.filter((t) => t.source === source1.name).length },
          { name: source2.name, rows: terms.filter((t) => t.source === source2.name).length },
        ],
        total_volume: totalVolume > 0 ? totalVolume : null,
        questions: terms
          .filter((t) => t.kind === "question")
          .map((t) => t.term)
          .slice(0, 4),
        estimated: false,
        relevance: Math.round((0.95 - i * 0.05) * 100) / 100,
      },
      status: "active",
      runId,
      generatedAt: ago(2),
    })
    .returning();
  clusterRows.push(must(row, "cluster"));
}
const cluster = (i: number) => must(clusterRows[i], `cluster ${i}`);

// ---------------------------------------------------------------------------------------------
// Synced WordPress posts (40)
// ---------------------------------------------------------------------------------------------

const POST_TITLES = [
  "Brew Ratios Explained With a Kitchen Scale",
  "A Beginner's Guide to Coffee Grind Size",
  "Why Your Coffee Tastes Sour and How to Fix It",
  "Why Your Coffee Tastes Bitter and How to Fix It",
  "Choosing a Kettle for Pour-Over",
  "Water for Coffee: What Actually Matters",
  "How to Store Coffee Beans",
  "Light, Medium and Dark Roast: What Changes in the Cup",
  "How to Clean a Coffee Grinder",
  "Descaling a Kettle in Five Minutes",
  "The Bloom: What It Is and Why It Matters",
  "Paper Filters or Metal Filters?",
  "How to Make Iced Coffee Without Watering It Down",
  "Single Origin and Blends: A Plain Explanation",
  "Setting Up a Small Coffee Corner",
  "What Is Coffee Extraction?",
  "Dialing In a New Bag of Beans",
  "How Much Coffee for One Cup?",
  "How to Taste Coffee: A Simple Method",
  "Hand Grinders Compared by Use, Not Brand",
  "A Morning Routine With a Single Cup",
  "Brewing for Two: Scaling a Recipe",
  "How to Make Coffee on a Camping Trip",
  "Reading a Roast Date",
  "Why Fresh Beans Foam More",
  "What a Coffee Scale Should Do",
  "The Temperature Myth: 100 Degrees Is Not Always Best",
  "Cleaning Your French Press Properly",
  "How to Descale an Espresso Machine",
  "The Case for Weighing Water",
  "Keeping a Brew Log That You Will Use",
  "Milk Basics for Home Coffee",
  "Decaf Coffee: How It Is Made and How to Brew It",
  "Why Two Grinders Give Different Results",
  "Blind Tasting at Home",
  "How Long Does Brewed Coffee Last?",
  "Pour-Over Pouring Patterns Compared",
  "Grind Settings for Five Common Methods",
  "Cold Brew Mistakes to Avoid",
  "Reducing Waste in a Coffee Routine",
];
const SHORT_PARAS = [
  (k: string) =>
    `Getting ${k} right is mostly about changing one thing at a time. Start with a recipe you can repeat, write down what you did, and adjust a single variable on the next attempt.`,
  () =>
    "A scale that reads to 0.1 g and has a built-in timer is enough for almost every home method. Weighing both coffee and water removes the largest source of day-to-day variation.",
  () =>
    "If the cup tastes sour or thin, the coffee is probably under-extracted: grind a little finer or brew a little longer. If it tastes bitter or dry, it is probably over-extracted: grind a little coarser or shorten the time.",
  () =>
    "Fresh beans, clean equipment and good water matter more than expensive gadgets. Rinse the brewer after each use, and clean the grinder every few weeks to remove old oils.",
  (k: string) =>
    `For ${k}, keep a short log with the date, beans, dose, grind setting and one word for the taste. After a week the log shows which change helped and which did not.`,
  () =>
    "Small changes are easier to taste than large ones. Move the grinder by one step, or the water by one gram per ten, and compare two cups side by side.",
];
function shortHtml(title: string, kw: string, n: number): string {
  const body = [0, 1, 2, 3].map(
    (i) => `<p>${(SHORT_PARAS[(n + i) % SHORT_PARAS.length] as (k: string) => string)(kw)}</p>`,
  );
  return sanitizeArticleHtml(
    `<p>${cap(kw)} is a common question for people who brew at home. This note gives the short answer first and then the reasons.</p>\n<h2>${title.replace(/[?:].*$/, "")} in practice</h2>\n${body[0]}${body[1]}\n<h2>Common questions</h2>\n${body[2]}${body[3]}`,
  );
}
const postRows: (typeof wpPosts.$inferSelect)[] = [];
const postValues: (typeof wpPosts.$inferInsert)[] = POST_TITLES.map((title, i) => {
  const kw = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9 ]/g, "")
    .split(" ")
    .slice(0, 4)
    .join(" ");
  const html = shortHtml(title, kw, i);
  const text = htmlToText(html);
  const published = ago(400 - i * 9);
  const slug = slugify(title).split("-").slice(0, 5).join("-");
  return {
    siteId,
    wpId: 100 + i,
    url: `${SITE_URL}/${slug}/`,
    slug,
    title,
    excerpt: `${text.slice(0, 140).trim()}...`,
    contentText: text,
    contentHtml: html,
    wordCount: wordCountOf(html, "en"),
    status: "publish",
    publishedAt: published,
    modifiedAt: new Date(published.getTime() + 20 * DAY),
    categories: [["Brewing", "Gear", "Beans", "Troubleshooting"][i % 4]],
    tags: [slug.split("-")[0]],
    syncedAt: ago(1),
  };
});
for (const v of postValues) {
  const [row] = await db.insert(wpPosts).values(v).returning();
  postRows.push(must(row, "post"));
}
const post = (i: number) => must(postRows[i], `post ${i}`);

// ---------------------------------------------------------------------------------------------
// Ideas (14, plus Hebrew ones with --rtl)
// ---------------------------------------------------------------------------------------------

function evidenceFor(ci: number, rationale: string, estimated = false) {
  const c = cluster(ci);
  const terms = (
    c.terms as {
      term: string;
      weight: number;
      volume: number | null;
      kind: "keyword" | "question" | "topic";
      source: string;
    }[]
  ).slice(0, 4);
  return {
    cluster: { id: c.id, name: c.name, score: c.score },
    terms,
    questions: terms.filter((t) => t.kind === "question").map((t) => t.term),
    similar_posts: [{ title: post(ci).title, url: post(ci).url, similarity: 0.62 }],
    rationale,
    estimated,
  };
}
type IdeaSeed = {
  title: string;
  kw: string;
  angle: string;
  secondary: string[];
  intent: string;
  ci: number;
  status: "open" | "accepted" | "rejected";
  kind?: "new" | "refresh";
  refresh?: number;
  why: string;
  estimated?: boolean;
  manual?: boolean;
  reject?: [string, string | null];
  score: number;
  days: number;
};
const IDEA_SEEDS: IdeaSeed[] = [
  {
    title: "Pour-Over Coffee: How to Fix a Slow Drawdown",
    kw: "pour-over slow drawdown",
    angle: "Why the water takes too long and the three changes that fix it.",
    secondary: ["pour-over clogged", "slow v60"],
    intent: "informational",
    ci: 0,
    status: "open",
    why: "Readers search for slow drawdown fixes and the site has no page on it.",
    score: 0.82,
    days: 3,
  },
  {
    title: "Cold Brew Coffee Ratios for a Strong or a Mild Cup",
    kw: "cold brew ratio",
    angle: "A table of ratios from concentrate to ready-to-drink.",
    secondary: ["cold brew concentrate ratio"],
    intent: "informational",
    ci: 3,
    status: "open",
    why: "High volume terms with no ratio table on the site.",
    score: 0.78,
    days: 3,
  },
  {
    title: "Choosing a Grinder: Burr or Blade for a Home Kitchen",
    kw: "burr vs blade grinder",
    angle: "Plain differences, with what each does to the cup.",
    secondary: ["best grinder for beginners"],
    intent: "commercial",
    ci: 5,
    status: "open",
    why: "Strong interest in grinders; audience report lists grinder websites.",
    score: 0.74,
    days: 4,
  },
  {
    title: "Water Hardness and Coffee: A Simple Test at Home",
    kw: "water hardness coffee",
    angle: "Test strips, what the numbers mean and when to filter.",
    secondary: ["hard water coffee"],
    intent: "informational",
    ci: 6,
    status: "open",
    why: "Water questions cluster together; two related posts are thin.",
    score: 0.7,
    days: 5,
    estimated: true,
  },
  {
    title: "Moka Pot Sizes and Dose: A Quick Reference",
    kw: "moka pot size chart",
    angle: "Cup sizes, grams of coffee and water levels for each size.",
    secondary: ["moka pot 3 cup dose"],
    intent: "informational",
    ci: 2,
    status: "open",
    why: "Readers ask what to put in each size.",
    score: 0.66,
    days: 6,
  },
  {
    title: "How to Dial In Home Espresso in Five Shots",
    kw: "dial in espresso",
    angle: "A short protocol that changes one variable per shot.",
    secondary: ["espresso too fast"],
    intent: "informational",
    ci: 4,
    status: "open",
    why: "Follows the beginners guide.",
    score: 0.63,
    days: 6,
  },
  {
    title: "Update: Brew Ratios Explained With a Kitchen Scale",
    kw: "coffee brew ratio",
    angle: "Refresh with a ratio table for six methods and a short FAQ.",
    secondary: ["coffee to water ratio"],
    intent: "informational",
    ci: 0,
    status: "open",
    kind: "refresh",
    refresh: 0,
    why: "The post lost clicks over the last 90 days while the topic grew.",
    score: 0.69,
    days: 7,
  },
  {
    title: "Update: A Beginner's Guide to Coffee Grind Size",
    kw: "coffee grind size",
    angle: "Refresh with photos and a chart that maps grind to method.",
    secondary: ["grind size chart"],
    intent: "informational",
    ci: 5,
    status: "open",
    kind: "refresh",
    refresh: 1,
    why: "Top pages for the query are longer and have a chart.",
    score: 0.61,
    days: 8,
  },
  {
    title: "A Short Guide to Tasting Notes on a Coffee Bag",
    kw: "coffee tasting notes",
    angle: "What 'notes of' means and how to taste them.",
    secondary: [],
    intent: "informational",
    ci: 7,
    status: "open",
    manual: true,
    why: "Added by an editor",
    score: 0,
    days: 9,
  },
  {
    title: "Do You Need a Coffee Subscription?",
    kw: "coffee subscription",
    angle: "Pros and cons of subscriptions.",
    secondary: [],
    intent: "commercial",
    ci: 7,
    status: "rejected",
    why: "Subscription terms appear in the keyword list.",
    score: 0.4,
    days: 12,
    reject: ["off_topic", "We do not review services."],
  },
  {
    title: "Brewing Ratios Again: A Second Look",
    kw: "coffee ratio",
    angle: "Revisits ratios.",
    secondary: [],
    intent: "informational",
    ci: 0,
    status: "rejected",
    why: "Overlaps an existing guide.",
    score: 0.45,
    days: 14,
    reject: ["already_covered", "Covered by the brew ratios post; refresh that one instead."],
  },
  {
    title: "Ten Coffee Quotes for Your Mug",
    kw: "coffee quotes",
    angle: "A list of quotes.",
    secondary: [],
    intent: "informational",
    ci: 7,
    status: "rejected",
    why: "Appears in the audience report.",
    score: 0.3,
    days: 15,
    reject: ["too_thin", null],
  },
  {
    title: "Coffee Storage Basics: Jars, Bags and the Freezer",
    kw: "coffee storage",
    angle: "What to use and what to avoid.",
    secondary: ["store coffee beans"],
    intent: "informational",
    ci: 7,
    status: "accepted",
    why: "Storage terms rank high in the report.",
    score: 0.72,
    days: 10,
  },
  {
    title: "Cold Brew vs Iced Coffee: What Is the Difference?",
    kw: "cold brew vs iced coffee",
    angle: "A short comparison with the brew method for each.",
    secondary: ["iced coffee vs cold brew"],
    intent: "informational",
    ci: 3,
    status: "accepted",
    why: "Frequently searched comparison.",
    score: 0.76,
    days: 11,
  },
];
const ideaRows: (typeof ideas.$inferSelect)[] = [];
for (const s of IDEA_SEEDS) {
  const decided = s.status !== "open";
  const [row] = await db
    .insert(ideas)
    .values({
      siteId,
      title: s.title,
      angle: s.angle,
      targetKeyword: s.kw,
      secondaryKeywords: s.secondary,
      intent: s.intent,
      clusterId: s.manual ? null : cluster(s.ci).id,
      kind: s.kind ?? "new",
      refreshPostId: s.refresh !== undefined ? post(s.refresh).id : null,
      evidence: s.manual
        ? {
            cluster: null,
            terms: [],
            questions: [],
            similar_posts: [],
            rationale: "Added by an editor",
            estimated: false,
          }
        : evidenceFor(s.ci, s.why, s.estimated ?? false),
      score: s.score,
      status: s.status,
      rejectReason: s.reject?.[0] ?? null,
      rejectNote: s.reject?.[1] ?? null,
      decidedBy: decided ? editorId : null,
      decidedAt: decided ? ago(s.days - 1) : null,
      createdAt: ago(s.days),
      updatedAt: ago(decided ? s.days - 1 : s.days),
    })
    .returning();
  ideaRows.push(must(row, "idea"));
}
const hebrewIdeas: (typeof ideas.$inferSelect)[] = [];
if (rtl) {
  const HE: [string, string, string][] = [
    ["איך מכינים קפה פילטר שלב אחר שלב", "קפה פילטר", "מדריך קצר למתחילים עם מספרים."],
    ["מה ההבדל בין קפה קר לקפה קפוא", "קפה קר", "הסבר פשוט על שתי השיטות."],
    ["איך לבחור טוחנת קפה לבית", "טוחנת קפה", "מה חשוב ומה אפשר לוותר עליו."],
  ];
  for (const [i, [title, kw, angle]] of HE.entries()) {
    const [row] = await db
      .insert(ideas)
      .values({
        siteId,
        title,
        angle,
        targetKeyword: kw,
        secondaryKeywords: [],
        intent: "informational",
        evidence: {
          cluster: null,
          terms: [],
          questions: [],
          similar_posts: [],
          rationale: "הערכה לפי נושאי הבסיס של האתר",
          estimated: true,
        },
        score: 0.5 - i * 0.05,
        status: "open",
        createdAt: ago(2),
      })
      .returning();
    hebrewIdeas.push(must(row, "he idea"));
  }
}
const idea = (i: number) => must(ideaRows[i], `idea ${i}`);

// ---------------------------------------------------------------------------------------------
// Articles
// ---------------------------------------------------------------------------------------------

type EventIn = typeof events.$inferInsert;
type ArticleSeed = {
  spec?: Spec;
  title: string;
  keyword: string;
  status: "queued" | "working" | "outline_review" | "review" | "failed" | "pushed" | "archived";
  ideaId?: string;
  language?: string;
  days: number;
};

function makePlan(spec: Spec, html: string, edited = false) {
  const outline = [...html.matchAll(/<h([23])>(.*?)<\/h\1>/g)].map((m) => ({
    heading: (m[2] ?? "").replaceAll(/<[^>]+>/g, ""),
    level: (m[1] === "3" ? 3 : 2) as 2 | 3,
    points: [
      "State the point in one sentence.",
      "Give the numbers.",
      "Say what to change if the cup tastes off.",
    ],
    target_words: 120,
  }));
  return {
    angle: `A practical, numbers-first guide to ${spec.keyword} for home brewers.`,
    reader_takeaway: `The reader can brew ${spec.keyword} with a repeatable recipe and knows what to change when it tastes off.`,
    target_word_count: 950,
    length_note: null,
    outline,
    sources: [
      { url: spec.source.url, title: spec.source.title, use_for: "Background on the method." },
    ],
    internal_links: [
      {
        url: `${SITE_URL}/${spec.related.slug}/`,
        anchor_hint: spec.related.anchor,
        section_heading: "Summary",
      },
      {
        url: `${SITE_URL}/guides/`,
        anchor_hint: "the full list of guides",
        section_heading: "Summary",
      },
    ],
    image_briefs: [
      {
        slot: "featured" as const,
        section_heading: null,
        description: `A bright photo of the equipment for ${spec.keyword}.`,
      },
    ],
    refresh: null,
    selected_rules: [
      { key: "str-2", reason: "A how-to guide: the reader wants the answer first." },
      { key: "str-4", reason: "The guide has a list of steps and a list of common mistakes." },
      { key: "src-1", reason: "The guide states amounts and times that a reference backs." },
      { key: "lnk-2", reason: "Related guides exist on the site." },
    ],
    verified_sources: [
      {
        url: spec.source.url,
        title: spec.source.title,
        excerpt: `${spec.source.title}: an overview of the method and its history, used as background reading for this guide.`,
      },
    ],
    link_candidates: postRows.slice(0, 6).map((p) => ({ url: p.url, title: p.title })),
    warnings: [],
    created_at: ago(1).toISOString(),
    edited_by_editor: edited,
  };
}

type ReportKind = "approved" | "edited" | "needs_person" | "not_reviewed";

const MISSED_REASONS: Record<string, string> = {
  "str-1": "The heading over the steps does not say what they produce.",
  "str-4": "Ratio, grind and time are explained in prose, where a short table would compare them.",
  "src-1": "The temperature and time figures have no short list of the pages they draw on.",
};

/** One remark for the person, per guide. Each quote is taken from that guide's own text. */
const PERSON_NOTES: Record<string, [quote: string, note: string]> = {
  "brew-pour-over-coffee": [
    "Pouring too fast, which pushes water through the coffee before it extracts.",
    "The reader is not told how long a slow pour takes. Consider giving a time for each pour.",
  ],
  "french-press-coffee-method": [
    "Leaving the coffee in the press after plunging",
    "The mistake is named but the reader is not told how long is too long. Consider giving the time in minutes.",
  ],
  "aeropress-coffee-recipe": [
    "Using water that is too hot for a light roast",
    "The reader is not told what is too hot. Consider giving a temperature for light roasts.",
  ],
  "moka-pot-coffee-guide": [
    "Leaving the pot on the stove until it sputters loudly.",
    "Say what to listen for, so the reader knows when to take the pot off the heat.",
  ],
  "cold-brew-coffee-at-home": [
    "Keeping the concentrate for weeks",
    "Consider saying how a reader can tell that the concentrate has gone stale.",
  ],
  "home-espresso-beginners": [
    "Judging a shot by its colour alone instead of tasting it.",
    "A short line on what to taste for would help a beginner.",
  ],
};

/** The rule assessment seeded on every reviewed article: a few writer rules with their tiers. */
function assessment(missed: readonly string[]): RuleAssessment[] {
  const rows: [string, RuleAssessment["tier"]][] = [
    ["int-1", "must"],
    ["ttl-1", "must"],
    ["str-1", "should"],
    ["str-2", "should"],
    ["str-4", "should"],
    ["src-1", "should"],
  ];
  return rows.map(([rule_key, tier]) => ({
    rule_key,
    tier,
    result: missed.includes(rule_key) ? "missed" : "met",
    reason: missed.includes(rule_key) ? (MISSED_REASONS[rule_key] ?? "") : "",
  }));
}

/**
 * Builds an editorial report for a seeded article:
 * - approved: the editor read the draft and changed nothing.
 * - edited: the SEO specialist asked for changes and the editor changed two passages.
 * - needs_person: the article does not deliver its title, which edits cannot repair.
 * - not_reviewed: no editor read it.
 */
function report(kind: ReportKind, versionId: string, spec?: Spec): EditorialReport {
  const base: EditorialReport = {
    ...emptyReport(),
    final_version_id: versionId,
    searches: emptySearchUsage(3),
    generated_at: ago(0, 3).toISOString(),
  };
  if (kind === "not_reviewed") return base;
  const own = spec && PERSON_NOTES[spec.slug];
  const notes: PersonNote[] = own
    ? [{ section_key: "common-mistakes", quote: own[0], note: own[1], rule_key: null }]
    : [];
  if (kind === "approved") {
    return {
      ...base,
      verdict: "approve",
      summary:
        "The draft opens with the answer, gives amounts for every step and explains what to change when the cup tastes off.",
      notes_for_person: notes,
      rule_assessment: assessment(["str-4"]),
    };
  }
  if (kind === "edited") {
    return {
      ...base,
      verdict: "revised",
      summary:
        "The article delivers its title. The opening now answers the question, and one wrong claim is gone.",
      edits: [
        {
          section_key: "intro",
          field: null,
          before: "This guide covers everything about brewing coffee at home.",
          after: "Use 60 grams of coffee per litre and steep it for four minutes.",
          reason_kind: "promise",
          rule_key: null,
          reason: "The first sentence described the guide instead of giving the answer.",
        },
        {
          section_key: "step-by-step",
          field: null,
          before: "Water just off the boil scorches the grounds.",
          after: "Use water just off the boil.",
          reason_kind: "claim",
          rule_key: null,
          reason: "Water just off the boil is the usual recommendation; the claim contradicted it.",
        },
      ],
      notes_for_person: notes,
      fact_check: {
        version_id: versionId,
        at: ago(0, 3).toISOString(),
        claims: [
          {
            id: "f1",
            claim: "Water just off the boil scorches the grounds.",
            kind: "other",
            status: "contradicted",
            source_url: null,
            note: "The usual advice is water just off the boil.",
            checked_against: "none",
            section_key: "step-by-step",
            in_final: false,
          },
          {
            id: "f2",
            claim: "Most home brewers grind too fine for this method.",
            kind: "figure",
            status: "not_found",
            source_url: null,
            note: "No source found for this share.",
            checked_against: "search",
            section_key: "common-mistakes",
          },
        ],
        searches_used: 1,
        error: null,
      },
      searches: {
        ...emptySearchUsage(3),
        cap: 10,
        writer: 2,
        seo: 2,
        fact_check: 1,
        writer_search_available: true,
        fact_check_search_available: true,
        calls: [
          { step: "Write", granted: 3, used: 2 },
          { step: "SEO", granted: 2, used: 2 },
          { step: "Edit", granted: 3, used: 1 },
        ],
      },
      seo: {
        assessment:
          "A searcher gets the steps here, but has to look for the ratio. The timing advice is clearer than on the pages that rank now.",
        requests: [
          {
            where: "intro",
            problem: "People who search for this want the amounts, and the draft gives them late.",
            change: "Give the ratio and the time in the opening. The remark about habits can go.",
            rule_keys: ["str-2", "src-1"],
            impact: "high",
            answer: "done",
            note: "Moved the amounts up and dropped the remark.",
            applied: 1,
            not_applied: [],
          },
          {
            where: "brewing-step-by-step",
            problem: "The heading does not say what the section answers.",
            change: "Let the heading say that these are the brewing steps.",
            rule_keys: ["str-1"],
            impact: "medium",
            answer: "adapted",
            note: "Kept it short, since the title already names the method.",
            applied: 1,
            not_applied: [],
          },
          {
            where: "common-mistakes-with-french-press-coffee",
            problem: "The mistakes and their fixes would be quicker to compare side by side.",
            change: "Show each mistake next to its fix.",
            rule_keys: ["str-4"],
            impact: "medium",
            answer: "declined",
            note: "Each fix needs a sentence of explanation, which a table would cut.",
            applied: 0,
            not_applied: [],
          },
          {
            where: "meta_description",
            problem: "It does not say that the page gives exact amounts.",
            change: "Say what the reader gets.",
            rule_keys: [],
            impact: "medium",
            answer: "done",
            note: "",
            applied: 0,
            not_applied: ["description: Exact amounts, grind and time for a clean cup."],
          },
        ],
        for_person: ["A photo of the grind size you use, next to a coin for scale."],
        answered: true,
      },
      rule_assessment: assessment(["str-4"]),
      writer_note:
        "The brewing steps depend on each other, so they stay in short paragraphs instead of a table.",
    };
  }
  return {
    ...base,
    verdict: "needs_person",
    summary:
      "The steps are sound, but the article never says how to tell a bitter cup from a burnt one.",
    blocking: [
      {
        id: "b1",
        kind: "broken_promise",
        section_key: "",
        quote: "",
        problem:
          "The title promises to avoid a bitter cup, but the article does not say how to tell bitter from burnt.",
        suggestion: "",
        rule_key: null,
        claim_id: null,
        status: "open",
      },
    ],
    notes_for_person: notes,
    rule_assessment: assessment(["str-1", "src-1"]),
    writer_note: "The stop point depends on the stove. I gave a range.",
  };
}

type Made = typeof articles.$inferSelect;
async function createArticle(
  s: ArticleSeed,
  extra: Partial<typeof articles.$inferInsert> = {},
): Promise<Made> {
  const slug = s.spec?.slug ?? slugify(s.title).split("-").slice(0, 5).join("-");
  const [row] = await db
    .insert(articles)
    .values({
      siteId,
      ideaId: s.ideaId ?? null,
      title: s.title,
      slug,
      status: s.status,
      targetKeyword: s.keyword,
      language: s.language ?? "en",
      excerpt: "",
      createdAt: ago(s.days),
      updatedAt: ago(s.days),
      ...extra,
    })
    .returning();
  return must(row, "article");
}

const META = (spec: Spec) => ({
  metaTitle: `${cap(spec.keyword)}: Ratio, Grind and Time`,
  metaDescription: `Learn how to make ${spec.keyword} with exact amounts, grind size, water temperature and timing, plus fixes for the most common problems.`,
});

/** Creates a review or pushed article with a current version, an editorial report, plan and image slots. */
async function bodyArticle(
  spec: Spec,
  status: "review" | "pushed" | "archived",
  days: number,
  opts: {
    body?: BodyOptions;
    reportKind?: ReportKind;
    imageIndex: number;
    inlineImage?: number;
    extra?: Partial<typeof articles.$inferInsert>;
    metaDescription?: string;
    title?: string;
  },
): Promise<{ article: Made; versionId: string; html: string }> {
  const image = img(opts.imageIndex);
  const html = guideHtml(spec, {
    image: { file: image.storagePath, alt: image.altText },
    ...opts.body,
  });
  const meta = META(spec);
  const base = await createArticle(
    { spec, title: opts.title ?? spec.title, keyword: spec.keyword, status, days },
    {
      plan: makePlan(spec, html),
      excerpt: `A practical guide to ${spec.keyword} with exact amounts, timing and fixes.`,
      metaTitle: meta.metaTitle,
      metaDescription: opts.metaDescription ?? meta.metaDescription,
      playbookVersionId: playbookVersion.id,
      attributes: {
        length_band: "900-1100",
        word_count: wordCountOf(html, "en"),
        sources_verified: 1,
        revised: opts.reportKind === "edited",
        editor_verdict:
          opts.reportKind === "needs_person"
            ? "needs_person"
            : opts.reportKind === "edited"
              ? "revised"
              : "approve",
        playbook_version: playbookVersion.number,
      },
      ...opts.extra,
    },
  );
  const v = await addVersion(db, {
    siteId,
    articleId: base.id,
    html,
    source: "ai_draft",
    note: "First draft",
    createdBy: null,
  });
  const rep = report(opts.reportKind ?? "approved", v.id, spec);
  await db.update(articles).set({ editorialReport: rep }).where(eq(articles.id, base.id));
  await db.insert(articleImages).values([
    { siteId, articleId: base.id, imageId: image.id, slot: "featured", position: 0 },
    ...(opts.inlineImage !== undefined
      ? [
          {
            siteId,
            articleId: base.id,
            imageId: img(opts.inlineImage).id,
            slot: "inline" as const,
            sectionKey: "step-by-step",
            position: 1,
          },
        ]
      : []),
  ]);
  const [fresh] = await db.select().from(articles).where(eq(articles.id, base.id));
  return { article: must(fresh, "article"), versionId: v.id, html };
}

// 1 queued (from accepted idea)
const aQueued = await createArticle({
  title: idea(12).title,
  keyword: idea(12).targetKeyword,
  status: "queued",
  ideaId: idea(12).id,
  days: 1,
});
// 2 working (from accepted idea)
const aWorking = await createArticle({
  title: idea(13).title,
  keyword: idea(13).targetKeyword,
  status: "working",
  ideaId: idea(13).id,
  days: 1,
});
// 3 queued article that already has a stored plan
const outlineSpec = SPECS.coldbrew as Spec;
const aOutline = await createArticle(
  {
    title: "Single Origin or Blend: How to Choose for Home Brewing",
    keyword: "single origin vs blend",
    status: "queued",
    days: 1,
  },
  {
    plan: {
      ...makePlan(
        { ...outlineSpec, keyword: "single origin vs blend", title: "Single Origin or Blend" },
        guideHtml({ ...outlineSpec, keyword: "single origin vs blend" }),
        false,
      ),
      angle: "What the labels mean and how each behaves in the cup, without brand talk.",
      target_word_count: 900,
    },
  },
);
// review articles
const failing = await bodyArticle(SPECS.moka as Spec, "review", 2, {
  imageIndex: 3,
  body: { skipHeading: true, noExternalLink: true },
  metaDescription: "How to use a moka pot.",
  reportKind: "needs_person",
});
const clean = await bodyArticle(SPECS.pourover as Spec, "review", 3, {
  imageIndex: 0,
  inlineImage: 9,
});
const edited = await bodyArticle(SPECS.frenchpress as Spec, "review", 4, {
  imageIndex: 1,
  inlineImage: 9,
  reportKind: "edited",
});

// history for the edited article: 6 versions
{
  const h1 = sanitizeArticleHtml(
    edited.html.replace("<h2>Step by step</h2>", "<h2>Brewing step by step</h2>"),
  );
  await addVersion(db, {
    siteId,
    articleId: edited.article.id,
    html: h1,
    source: "ai_seo",
    note: "SEO changes: 2",
    makeCurrent: false,
  });
  const h2 = sanitizeArticleHtml(h1.replace("The short version:", "In short:"));
  const h3 = sanitizeArticleHtml(
    h2.replace(
      "Most problems come from a small number of habits.",
      "Most problems come from three habits.",
    ),
  );
  const h4 = sanitizeArticleHtml(
    h3.replace("Keep notes for the first week.", "Keep a brew log for the first week."),
  );
  const v2 = await addVersion(db, {
    siteId,
    articleId: edited.article.id,
    html: h2,
    source: "human_edit",
    note: "Shorter opening",
    createdBy: editorId,
    makeCurrent: false,
  });
  const v3 = await addVersion(db, {
    siteId,
    articleId: edited.article.id,
    html: h3,
    source: "ai_rewrite",
    note: "Rewrite of the mistakes section on request",
    createdBy: null,
    makeCurrent: false,
  });
  await addVersion(db, {
    siteId,
    articleId: edited.article.id,
    html: h4,
    source: "human_edit",
    note: "Reworded the notes tip",
    createdBy: editorId,
    makeCurrent: false,
  });
  const v5 = await addVersion(db, {
    siteId,
    articleId: edited.article.id,
    html: h2,
    source: "restore",
    note: "Restored version 3",
    createdBy: editorId,
  });
  void v2;
  void v3;
  const rep = report("edited", v5.id, SPECS.frenchpress);
  await db
    .update(articles)
    .set({
      editorialReport: rep,
      attributes: {
        ...(edited.article.attributes as Record<string, unknown>),
        word_count: wordCountOf(h2, "en"),
      },
    })
    .where(eq(articles.id, edited.article.id));
  const secs = splitSections(h2);
  const mistakes = must(
    secs.find((s) => s.key.startsWith("common-mistakes")),
    "mistakes section",
  );
  const faq = must(
    secs.find((s) => s.key.startsWith("frequently-asked")),
    "faq section",
  );
  const comments = await db
    .insert(articleComments)
    .values([
      {
        siteId,
        articleId: edited.article.id,
        versionId: v5.id,
        anchor: {
          section_key: mistakes.key,
          quote: "Leaving the coffee in the press after plunging",
        },
        body: "Say how long it is safe to leave it, in minutes.",
        status: "open",
        createdBy: editorId,
        createdAt: ago(0, 6),
      },
      {
        siteId,
        articleId: edited.article.id,
        versionId: v5.id,
        anchor: { section_key: faq.key },
        body: "Add a question about cleaning the press.",
        status: "open",
        createdBy: adminId ?? editorId,
        createdAt: ago(0, 5),
      },
      {
        siteId,
        articleId: edited.article.id,
        versionId: v5.id,
        anchor: { section_key: "intro" },
        body: "The opening reads well now.",
        status: "applied",
        createdBy: editorId,
        createdAt: ago(1),
      },
    ])
    .returning();
  const c0 = must(comments[0], "comment");
  await db.insert(suggestions).values([
    {
      siteId,
      articleId: edited.article.id,
      baseVersionId: v5.id,
      commentId: c0.id,
      sectionKey: mistakes.key,
      originalHtml: mistakes.html,
      proposedHtml: sanitizeArticleHtml(
        mistakes.html.replace(
          "Leaving the coffee in the press after plunging, so it keeps extracting.",
          "Leaving the coffee in the press for more than a minute or two after plunging, so it keeps extracting.",
        ),
      ),
      summary: "Adds a time limit to the second mistake.",
      instruction: "Say how long it is safe to leave it, in minutes.",
      status: "pending",
      jobId: randomUUID(),
      createdAt: ago(0, 4),
    },
    {
      siteId,
      articleId: edited.article.id,
      baseVersionId: v5.id,
      commentId: null,
      sectionKey: faq.key,
      originalHtml: faq.html,
      proposedHtml: sanitizeArticleHtml(
        `${faq.html}<h3>How do I clean a french press?</h3><p>Rinse out the grounds, wash the parts with warm water and a drop of soap, and let them dry before reassembling.</p>`,
      ),
      summary: "Adds a cleaning question to the FAQ.",
      instruction: "Add a question about cleaning the press.",
      status: "pending",
      jobId: randomUUID(),
      createdAt: ago(0, 4),
    },
  ]);
}

// failed article
const aFailed = await createArticle(
  {
    title: "Water for Coffee: What to Know Before You Buy a Filter",
    keyword: "water for coffee",
    status: "failed",
    days: 5,
  },
  {
    editorialReport: {
      ...report("not_reviewed", ""),
      final_version_id: null,
      error:
        "Writing failed: the model provider rejected the request (rate limit). Try again in a few minutes.",
      generated_at: ago(5).toISOString(),
    },
  },
);
// pushed
const pushedA = await bodyArticle(SPECS.aeropress as Spec, "pushed", 12, {
  imageIndex: 2,
  extra: {
    wpPostId: 4101,
    wpUrl: `${SITE_URL}/aeropress-coffee-recipe/`,
    wpEditUrl: `${SITE_URL}/wp-admin/post.php?post=4101&action=edit`,
    pushedAt: ago(10),
  },
});
const pushedB = await bodyArticle(SPECS.coldbrew as Spec, "pushed", 20, {
  imageIndex: 4,
  extra: {
    wpPostId: 4102,
    wpUrl: `${SITE_URL}/cold-brew-coffee-at-home/`,
    wpEditUrl: `${SITE_URL}/wp-admin/post.php?post=4102&action=edit`,
    pushedAt: ago(18),
  },
});
for (const p of [pushedA, pushedB]) {
  await db
    .update(articles)
    .set({
      pushState: {
        token: randomUUID(),
        phase: "finalized",
        mode: "create",
        version_id: p.versionId,
        started_at: ago(10).toISOString(),
        wp_post_id: p.article.wpPostId,
        seo: { written: false, reason: "No SEO plugin configured." },
        warnings: [],
      },
    })
    .where(eq(articles.id, p.article.id));
}
// Pushed but not yet published in WordPress: no wp_posts row, so it is listed on Published.
await bodyArticle(SPECS.moka as Spec, "pushed", 6, {
  title: "Moka Pot Coffee Without the Bitter Edge",
  imageIndex: 3,
  extra: {
    slug: "moka-pot-without-bitterness",
    wpPostId: 4103,
    wpUrl: `${SITE_URL}/?p=4103`,
    wpEditUrl: `${SITE_URL}/wp-admin/post.php?post=4103&action=edit`,
    pushedAt: ago(1),
  },
});
// wp_posts rows for the two published ones, so that search metrics and outcomes can join them
const pushedPosts = new Map<number, typeof wpPosts.$inferSelect>();
for (const p of [pushedA, pushedB]) {
  const a = p.article;
  const html = p.html;
  const text = htmlToText(html);
  const [row] = await db
    .insert(wpPosts)
    .values({
      siteId,
      wpId: a.wpPostId ?? 0,
      url: a.wpUrl ?? "",
      slug: a.slug,
      title: a.title,
      excerpt: a.excerpt,
      contentText: text,
      contentHtml: html,
      wordCount: wordCountOf(html, "en"),
      status: "publish",
      publishedAt: a.pushedAt,
      modifiedAt: a.pushedAt,
      categories: ["Brewing"],
      tags: [a.slug.split("-")[0]],
      syncedAt: ago(1),
    })
    .returning();
  pushedPosts.set(a.wpPostId ?? 0, must(row, "pushed wp post"));
}

// Experiments (see "Outcome articles" below for the articles they compare)
const [expLength] = await db
  .insert(experiments)
  .values({
    siteId,
    name: "Short or long guides",
    dimension: "length_band",
    notes:
      "Do guides of 1,400 to 1,600 words earn more clicks in the first 28 days than guides of 600 to 800 words?",
    createdAt: ago(60),
    updatedAt: ago(60),
  })
  .returning();
const [expHeadline] = await db
  .insert(experiments)
  .values({
    siteId,
    name: "Question or statement headlines",
    dimension: "custom",
    notes:
      "Tag articles with a headline style when they are written. Only five have been tagged so far.",
    createdAt: ago(30),
    updatedAt: ago(30),
  })
  .returning();
const expLengthId = must(expLength, "experiment").id;
const expHeadlineId = must(expHeadline, "experiment").id;

// Outcome articles: 16 more pushed guides (8 short, 8 long) that were published 74 to 89 days
// ago, each with a synced post and daily search metrics (see the search performance section).
const OUTCOME_TOPICS: [string, string][] = [
  ["Coffee Grind Size for a V60", "v60 grind size"],
  ["How Hot Should Brewing Water Be?", "brewing water temperature"],
  ["A Simple Cupping Routine for Home", "home coffee cupping"],
  ["Choosing a Dripper for Small Kitchens", "small kitchen coffee dripper"],
  ["How to Rinse Paper Filters", "rinse paper filters coffee"],
  ["Why Your Espresso Pulls Too Fast", "espresso pulls too fast"],
  ["Storing Opened Coffee Bags", "store opened coffee bag"],
  ["Brewing Coffee With Hard Water", "coffee hard water"],
  ["Burr Grinders Explained for Beginners", "burr grinder beginners"],
  ["The Best Coffee to Water Ratio for Cold Brew", "cold brew ratio"],
  ["How Fine Is Espresso Grind?", "espresso grind size"],
  ["Using a Coffee Timer Without Overthinking It", "coffee brew timer"],
  ["Washing a Moka Pot Without Ruining It", "clean moka pot"],
  ["How Many Scoops of Coffee per Cup?", "scoops of coffee per cup"],
  ["Altitude and Coffee: What Changes in the Cup", "coffee altitude flavor"],
  ["Switching From Pods to Fresh Beans", "switch pods to beans"],
];
const outcomeArticles: {
  article: Made;
  post: typeof wpPosts.$inferSelect;
  long: boolean;
  startDaysAgo: number;
  versionId: string;
}[] = [];
for (const [i, [title, kw]] of OUTCOME_TOPICS.entries()) {
  const long = i % 2 === 0;
  const startDaysAgo = 89 - i;
  const pushedAt = ago(startDaysAgo);
  const wpId = 6000 + i;
  const slug = slugify(title).split("-").slice(0, 5).join("-");
  const url = `${SITE_URL}/${slug}/`;
  const html = shortHtml(title, kw, i);
  const tag = i < 5 ? { [expHeadlineId]: i < 3 ? "question" : "statement" } : {};
  const article = await createArticle(
    { title, keyword: kw, status: "pushed", days: startDaysAgo + 4 },
    {
      slug,
      excerpt: `A short guide to ${kw}.`,
      metaTitle: `${title}`.slice(0, 60),
      metaDescription: `What to know about ${kw}, with amounts, timing and the most common fixes, in plain steps.`,
      playbookVersionId: playbookVersion.id,
      attributes: {
        length_band: long ? "1400-1600" : "600-800",
        word_count: long ? 1500 : 700,
        intent: i % 3 === 0 ? "commercial" : "informational",
        sources_verified: 1,
        revised: i % 4 === 0,
        editor_verdict: i % 4 === 0 ? "revised" : "approve",
        playbook_version: playbookVersion.number,
        experiment: tag,
      },
      wpPostId: wpId,
      wpUrl: url,
      wpEditUrl: `${SITE_URL}/wp-admin/post.php?post=${wpId}&action=edit`,
      pushedAt,
    },
  );
  const v = await addVersion(db, {
    siteId,
    articleId: article.id,
    html,
    source: "ai_draft",
    note: "First draft",
    createdBy: null,
  });
  await db
    .update(articles)
    .set({
      editorialReport: report("approved", v.id),
      pushState: {
        token: randomUUID(),
        phase: "finalized",
        mode: "create",
        version_id: v.id,
        started_at: pushedAt.toISOString(),
        wp_post_id: wpId,
        seo: { written: false, reason: "No SEO plugin configured." },
        warnings: [],
      },
    })
    .where(eq(articles.id, article.id));
  const [postRow] = await db
    .insert(wpPosts)
    .values({
      siteId,
      wpId,
      url,
      slug,
      title,
      excerpt: `${htmlToText(html).slice(0, 140).trim()}...`,
      contentText: htmlToText(html),
      contentHtml: html,
      // Experiments group by the published length; the sample text itself is short.
      wordCount: long ? 1500 : 700,
      status: "publish",
      publishedAt: pushedAt,
      modifiedAt: pushedAt,
      categories: [["Brewing", "Gear", "Beans", "Troubleshooting"][i % 4]],
      tags: [slug.split("-")[0]],
      syncedAt: ago(1),
    })
    .returning();
  outcomeArticles.push({
    article,
    post: must(postRow, "outcome wp post"),
    long,
    startDaysAgo,
    versionId: v.id,
  });
}
await db.insert(events).values(
  outcomeArticles.map(
    (o): EventIn => ({
      siteId,
      type: "article.pushed",
      subjectType: "article",
      subjectId: o.article.id,
      actorUserId: adminId,
      data: { wp_post_id: o.article.wpPostId },
      createdAt: ago(o.startDaysAgo),
    }),
  ),
);

// archived
const archived = await bodyArticle(SPECS.espresso as Spec, "archived", 30, { imageIndex: 5 });
// Hebrew article
let hebrewArticle: Made | null = null;
if (rtl) {
  hebrewArticle = await createArticle(
    {
      title: "איך מכינים קפה פילטר בבית",
      keyword: "קפה פילטר",
      status: "review",
      language: "he",
      days: 1,
    },
    {
      slug: "filter-coffee-he",
      excerpt: "מדריך קצר להכנת קפה פילטר עם כמויות, זמנים ופתרונות לבעיות נפוצות.",
      metaTitle: "איך מכינים קפה פילטר בבית",
      metaDescription:
        "מדריך להכנת קפה פילטר בבית עם כמויות מדויקות, גודל טחינה, טמפרטורה וזמן, ופתרונות לבעיות נפוצות.",
      playbookVersionId: playbookVersion.id,
    },
  );
  const v = await addVersion(db, {
    siteId,
    articleId: hebrewArticle.id,
    html: HE_BODY,
    source: "ai_draft",
    note: "First draft",
    createdBy: null,
  });
  await db
    .update(articles)
    .set({
      editorialReport: report("not_reviewed", v.id),
    })
    .where(eq(articles.id, hebrewArticle.id));
}
// outline-stage proposal image link
await db
  .update(images)
  .set({ proposalArticleId: aOutline.id, proposalSectionKey: null })
  .where(eq(images.id, img(11).id));

// ---------------------------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------------------------

const FAR = new Date(NOW + 30 * DAY);
const planStep = () => ({
  name: "Plan",
  status: "succeeded",
  started_at: ago(0, 2).toISOString(),
  finished_at: ago(0, 1).toISOString(),
  detail: { outline_sections: 7 },
});
const jobIds: Record<string, string> = {};
async function addJob(
  key: string,
  v: Partial<typeof jobs.$inferInsert> & { type: string; status: JobStatus },
) {
  const [row] = await db
    .insert(jobs)
    .values({ siteId, payload: {}, ...v })
    .returning({ id: jobs.id });
  jobIds[key] = must(row, "job").id;
}
await addJob("queued", {
  type: "article.write",
  status: "queued",
  subjectType: "article",
  subjectId: aQueued.id,
  payload: { articleId: aQueued.id },
  runAfter: FAR,
  createdBy: editorId,
  createdAt: ago(0, 1),
});
await addJob("running", {
  type: "article.write",
  status: "running",
  subjectType: "article",
  subjectId: aWorking.id,
  payload: { articleId: aWorking.id },
  createdBy: editorId,
  attempts: 1,
  lockedBy: "dev-seed-fixture",
  lockedAt: ago(0, 1),
  heartbeatAt: FAR,
  startedAt: ago(0, 1),
  currentStep: "Write",
  createdAt: ago(0, 1),
  steps: [
    planStep(),
    { name: "Write", status: "running", started_at: ago(0, 1).toISOString(), finished_at: null },
  ],
});
await addJob("failed", {
  type: "article.write",
  status: "failed",
  subjectType: "article",
  subjectId: aFailed.id,
  payload: { articleId: aFailed.id },
  attempts: 3,
  maxAttempts: 3,
  createdBy: editorId,
  error: {
    message: "The model provider is rate limiting requests. Try again in a few minutes.",
    code: "provider_rate_limited",
    step: "Write",
    retryable: true,
  },
  steps: [
    planStep(),
    {
      name: "Write",
      status: "failed",
      started_at: ago(5).toISOString(),
      finished_at: ago(5).toISOString(),
    },
  ],
  startedAt: ago(5),
  finishedAt: ago(5),
  createdAt: ago(5),
});
await addJob("succeeded-write", {
  type: "article.write",
  status: "succeeded",
  subjectType: "article",
  subjectId: edited.article.id,
  payload: { articleId: edited.article.id },
  attempts: 1,
  result: { words: 1010 },
  steps: [
    planStep(),
    {
      name: "Write",
      status: "succeeded",
      started_at: ago(4).toISOString(),
      finished_at: ago(4).toISOString(),
    },
    ...["SEO", "Images", "Edit", "Ready"].map((name) => ({
      name,
      status: "succeeded",
      started_at: ago(4).toISOString(),
      finished_at: ago(4).toISOString(),
    })),
  ],
  startedAt: ago(4),
  finishedAt: ago(4),
  createdAt: ago(4),
  createdBy: editorId,
});
await addJob("succeeded-rebuild", {
  type: "signals.rebuild",
  status: "succeeded",
  attempts: 1,
  result: { clusters: 8 },
  startedAt: ago(2),
  finishedAt: ago(2),
  createdAt: ago(2),
  steps: [
    {
      name: "Collect",
      status: "succeeded",
      started_at: ago(2).toISOString(),
      finished_at: ago(2).toISOString(),
    },
    {
      name: "Cluster",
      status: "succeeded",
      started_at: ago(2).toISOString(),
      finished_at: ago(2).toISOString(),
    },
  ],
});
await addJob("succeeded-sync", {
  type: "wordpress.sync",
  status: "succeeded",
  attempts: 1,
  result: { posts: 40 },
  startedAt: ago(1),
  finishedAt: ago(1),
  createdAt: ago(1),
});
await addJob("research", {
  type: "playbook.research",
  status: "succeeded",
  attempts: 1,
  result: {
    outcome: "proposed",
    summary: research.summary,
    proposal_id: research.id,
    report: researchReport,
  },
  startedAt: ago(3),
  finishedAt: ago(3),
  createdAt: ago(3),
});
await addJob("cancelled", {
  type: "ideas.generate",
  status: "cancelled",
  attempts: 1,
  cancelRequested: true,
  startedAt: ago(6),
  finishedAt: ago(6),
  createdAt: ago(6),
  createdBy: adminId,
});
await db
  .update(articles)
  .set({ lastJobId: jobIds.queued ?? null })
  .where(eq(articles.id, aQueued.id));
await db
  .update(articles)
  .set({ lastJobId: jobIds.running ?? null })
  .where(eq(articles.id, aWorking.id));
await db
  .update(articles)
  .set({ lastJobId: jobIds.failed ?? null })
  .where(eq(articles.id, aFailed.id));
await db
  .update(articles)
  .set({ lastJobId: jobIds["succeeded-write"] ?? null })
  .where(eq(articles.id, edited.article.id));
await db
  .update(signalSources)
  .set({ updatedAt: ago(2) })
  .where(eq(signalSources.siteId, siteId));

// Schedules (the server adds any a module defines that are missing)
await db
  .insert(schedulesTable)
  .values([
    {
      siteId,
      key: "playbook.research",
      jobType: "playbook.research",
      intervalSeconds: 14 * 86400,
      enabled: true,
      nextRunAt: new Date(NOW + 11 * DAY),
      lastRunAt: ago(3),
      lastJobId: jobIds.research ?? null,
    },
    {
      siteId,
      key: "ideas.topup",
      jobType: "ideas.topup",
      intervalSeconds: 86400,
      enabled: true,
      nextRunAt: new Date(NOW + 8 * 3_600_000),
      lastRunAt: ago(0, 16),
    },
    {
      siteId,
      key: "signals.rebuild",
      jobType: "signals.rebuild",
      intervalSeconds: 7 * 86400,
      enabled: false,
      nextRunAt: new Date(NOW + 5 * DAY),
      lastRunAt: ago(2),
      lastJobId: jobIds["succeeded-rebuild"] ?? null,
    },
    {
      siteId,
      key: "wordpress.sync",
      jobType: "wordpress.sync",
      intervalSeconds: 86400,
      enabled: true,
      nextRunAt: new Date(NOW + 23 * 3_600_000),
      lastRunAt: ago(1),
      lastJobId: jobIds["succeeded-sync"] ?? null,
    },
  ])
  .onConflictDoNothing();

// ---------------------------------------------------------------------------------------------
// Search performance (90 days) for the two pushed articles and ten synced posts
// ---------------------------------------------------------------------------------------------

type Curve = "rising" | "falling" | "flat";
const pages: {
  url: string;
  wpPostId: string | null;
  curve: Curve;
  base: number;
  /** Days ago of the first day with data (default: 89, the start of the 90 days). */
  since?: number;
  /** Outcome articles: steady daily impressions and click rate instead of a curve. */
  daily?: { impressions: number; ctr: number };
}[] = [
  {
    url: pushedA.article.wpUrl ?? "",
    wpPostId: must(pushedPosts.get(pushedA.article.wpPostId ?? 0), "post").id,
    curve: "rising",
    base: 18,
    since: 9,
  },
  {
    url: pushedB.article.wpUrl ?? "",
    wpPostId: must(pushedPosts.get(pushedB.article.wpPostId ?? 0), "post").id,
    curve: "flat",
    base: 30,
    since: 17,
  },
  ...Array.from({ length: 10 }, (_, i) => ({
    url: post(i).url,
    wpPostId: post(i).id,
    curve: (["falling", "rising", "flat"] as const)[i % 3] as Curve,
    base: 8 + ((i * 7) % 40),
  })),
  // Outcome articles: the long guides get clearly more impressions than the short ones, so the
  // length experiment has a visible difference.
  ...outcomeArticles.map((o, i) => ({
    url: o.article.wpUrl ?? "",
    wpPostId: o.post.id,
    curve: "flat" as Curve,
    base: 20,
    since: o.startDaysAgo - 1,
    daily: o.long
      ? { impressions: 105 + ((i * 11) % 30), ctr: 0.034 }
      : { impressions: 36 + ((i * 7) % 16), ctr: 0.028 },
  })),
];
const metricRows: (typeof searchMetrics.$inferInsert)[] = [];
for (const p of pages) {
  for (let d = p.since ?? 89; d >= 0; d -= 1) {
    const t = (89 - d) / 89;
    const trend = p.curve === "rising" ? 0.4 + 1.6 * t : p.curve === "falling" ? 1.7 - 1.3 * t : 1;
    const weekday = new Date(NOW - d * DAY).getUTCDay();
    const dip = weekday === 0 || weekday === 6 ? 0.75 : 1;
    let impressions = Math.max(5, Math.round(p.base * 22 * trend * dip * (0.85 + rand() * 0.3)));
    let ctrRaw =
      (p.curve === "falling" ? 0.045 - 0.02 * t : 0.03 + (p.curve === "rising" ? 0.02 * t : 0)) *
      (0.85 + rand() * 0.3);
    if (p.daily) {
      const ramp = Math.min(1, 0.4 + (0.6 * ((p.since ?? 0) - d)) / 14);
      impressions = Math.round(p.daily.impressions * ramp * dip * (0.85 + rand() * 0.3));
      ctrRaw = p.daily.ctr * (0.85 + rand() * 0.3);
    }
    const clicks = Math.round(impressions * ctrRaw);
    const position =
      Math.round(
        (p.curve === "rising" ? 14 - 8 * t : p.curve === "falling" ? 5 + 7 * t : 8) * 10 +
          rand() * 6,
      ) / 10;
    metricRows.push({
      siteId,
      pageUrl: p.url,
      wpPostId: p.wpPostId,
      date: new Date(NOW - d * DAY).toISOString().slice(0, 10),
      clicks,
      impressions,
      ctr: impressions > 0 ? clicks / impressions : 0,
      position,
    });
  }
}
for (let i = 0; i < metricRows.length; i += 500)
  await db.insert(searchMetrics).values(metricRows.slice(i, i + 500));
const periodStart = new Date(NOW - 28 * DAY).toISOString().slice(0, 10);
const periodEnd = new Date(NOW - DAY).toISOString().slice(0, 10);
const queryRows: (typeof searchQueries.$inferInsert)[] = [];
for (const p of pages) {
  const kw = p.url.split("/").filter(Boolean).pop()?.replaceAll("-", " ") ?? "coffee";
  for (const [i, q] of [
    kw,
    `${kw} guide`,
    `how to ${kw}`,
    `${kw} ratio`,
    `${kw} tips`,
    `best ${kw}`,
  ].entries()) {
    const impressions = Math.round((300 - i * 40) * (0.6 + rand() * 0.8));
    queryRows.push({
      siteId,
      pageUrl: p.url,
      query: q,
      periodStart,
      periodEnd,
      clicks: Math.round(impressions * (0.06 - i * 0.008)),
      impressions,
      position: Math.round((4 + i * 2.5 + rand() * 3) * 10) / 10,
    });
  }
}
await db.insert(searchQueries).values(queryRows);

// ---------------------------------------------------------------------------------------------
// Model calls, usage limit, notifications, events
// ---------------------------------------------------------------------------------------------

const ROLE_PLAN: {
  role: ModelRole;
  provider: Provider;
  model: string;
  inTok: [number, number];
  outTok: [number, number];
  costPerCall: [number, number] | null;
}[] = [
  {
    role: "writing",
    provider: "anthropic",
    model: "fixture-large",
    inTok: [6000, 14000],
    outTok: [2500, 6000],
    costPerCall: [0.08, 0.22],
  },
  {
    role: "review",
    provider: "anthropic",
    model: "fixture-large",
    inTok: [5000, 9000],
    outTok: [800, 1800],
    costPerCall: [0.04, 0.09],
  },
  {
    role: "fast",
    provider: "openai",
    model: "fixture-small",
    inTok: [1500, 4000],
    outTok: [300, 900],
    costPerCall: [0.002, 0.01],
  },
  {
    role: "research",
    provider: "openai",
    model: "fixture-large",
    inTok: [8000, 20000],
    outTok: [2000, 5000],
    costPerCall: [0.15, 0.4],
  },
  {
    role: "vision",
    provider: "anthropic",
    model: "fixture-small",
    inTok: [1200, 2500],
    outTok: [150, 400],
    costPerCall: [0.003, 0.012],
  },
  {
    role: "embeddings",
    provider: "openai",
    model: "fixture-embed",
    inTok: [2000, 12000],
    outTok: [0, 0],
    costPerCall: null,
  },
  {
    role: "image",
    provider: "openai",
    model: "fixture-image",
    inTok: [100, 300],
    outTok: [0, 0],
    costPerCall: [0.04, 0.08],
  },
];
const callRows: (typeof llmCalls.$inferInsert)[] = [];
const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
for (let d = 29; d >= 0; d -= 1) {
  const perDay = 3 + Math.floor(rand() * 5);
  for (let n = 0; n < perDay; n += 1) {
    const plan = pick(ROLE_PLAN);
    const failed = rand() < 0.04;
    const unknownCost = plan.costPerCall === null || rand() < 0.1;
    callRows.push({
      siteId,
      jobId: n === 0 && d < 5 ? (jobIds["succeeded-write"] ?? null) : null,
      role: plan.role,
      provider: plan.provider,
      model: plan.model,
      inputTokens: Math.round(between(...plan.inTok)),
      outputTokens: Math.round(between(...plan.outTok)),
      cachedInputTokens: rand() < 0.3 ? Math.round(between(500, 4000)) : null,
      costUsd:
        unknownCost || failed || !plan.costPerCall ? null : between(...plan.costPerCall).toFixed(6),
      durationMs: Math.round(between(900, 38000)),
      status: failed ? "error" : "ok",
      error: failed ? "The provider returned a temporary error." : null,
      createdAt: ago(d, Math.floor(rand() * 20)),
    });
  }
}
await db.insert(llmCalls).values(callRows);
await setSetting(db, siteId, "usage_limit", { monthly_usd: 50 });

await db.insert(notifications).values([
  {
    siteId,
    kind: "draft_ready",
    subjectType: "article",
    subjectId: clean.article.id,
    payload: { title: clean.article.title, word_count: 1005 },
    channel: "in_app",
    status: "sent",
    sentAt: ago(3),
    createdAt: ago(3),
  },
  {
    siteId,
    kind: "draft_ready",
    subjectType: "article",
    subjectId: failing.article.id,
    payload: { title: failing.article.title, word_count: 980 },
    channel: "in_app",
    status: "pending",
    createdAt: ago(2),
  },
  {
    siteId,
    kind: "job_failed",
    subjectType: "article",
    subjectId: aFailed.id,
    payload: {
      title: aFailed.title,
      job_type: "articles.write",
      error: "The model provider rejected the request (rate limit).",
    },
    channel: "in_app",
    status: "sent",
    sentAt: ago(5),
    createdAt: ago(5),
  },
  {
    siteId,
    kind: "playbook_proposal_pending",
    subjectType: "playbook_proposal",
    subjectId: research.id,
    payload: { summary: research.summary, changes: 4 },
    channel: "in_app",
    status: "pending",
    createdAt: ago(3),
  },
  {
    siteId,
    kind: "refresh_proposed",
    subjectType: "idea",
    subjectId: must(
      ideaRows.find((i) => i.kind === "refresh"),
      "refresh idea",
    ).id,
    payload: { title: "Update: Brew Ratios Explained With a Kitchen Scale" },
    channel: "in_app",
    status: "pending",
    createdAt: ago(0, 20),
  },
  {
    siteId,
    kind: "connection_error",
    subjectType: "site",
    subjectId: siteId,
    payload: {
      connection: "WordPress",
      error: "The site answered with HTTP 401. Check the application password.",
    },
    channel: "in_app",
    status: "sent",
    sentAt: ago(8),
    createdAt: ago(8),
  },
  {
    siteId,
    kind: "usage_limit_reached",
    subjectType: "site",
    subjectId: siteId,
    payload: { spent_usd: 50.12, limit_usd: 50 },
    channel: "in_app",
    status: "pending",
    createdAt: ago(0, 6),
  },
  {
    siteId,
    kind: "draft_ready",
    subjectType: "article",
    subjectId: edited.article.id,
    payload: { title: edited.article.title },
    channel: "email",
    status: "failed",
    error: "No mail server is configured.",
    createdAt: ago(4),
  },
  {
    siteId,
    kind: "draft_ready",
    subjectType: "article",
    subjectId: pushedA.article.id,
    payload: { title: pushedA.article.title },
    channel: "email",
    status: "sent",
    sentAt: ago(12),
    createdAt: ago(12),
  },
]);

const eventRows: EventIn[] = [
  ...ideaRows
    .filter((i) => i.status === "rejected")
    .map(
      (i): EventIn => ({
        siteId,
        type: "idea.rejected",
        subjectType: "idea",
        subjectId: i.id,
        actorUserId: editorId,
        data: { reason: i.rejectReason },
        createdAt: i.decidedAt ?? ago(10),
      }),
    ),
  ...ideaRows
    .filter((i) => i.status === "accepted")
    .map(
      (i): EventIn => ({
        siteId,
        type: "idea.accepted",
        subjectType: "idea",
        subjectId: i.id,
        actorUserId: editorId,
        data: {},
        createdAt: i.decidedAt ?? ago(10),
      }),
    ),
  {
    siteId,
    type: "article.drafted",
    subjectType: "article",
    subjectId: clean.article.id,
    data: {
      version_id: clean.versionId,
      word_count: 1005,
      editor_verdict: "approve",
      edits: 0,
    },
    createdAt: ago(3),
  },
  {
    siteId,
    type: "article.drafted",
    subjectType: "article",
    subjectId: failing.article.id,
    data: {
      version_id: failing.versionId,
      word_count: 980,
      editor_verdict: "revised",
      edits: 2,
    },
    createdAt: ago(2),
  },
  {
    siteId,
    type: "article.pushed",
    subjectType: "article",
    subjectId: pushedA.article.id,
    actorUserId: adminId,
    data: { wp_post_id: 4101 },
    createdAt: ago(10),
  },
  {
    siteId,
    type: "article.pushed",
    subjectType: "article",
    subjectId: pushedB.article.id,
    actorUserId: adminId,
    data: { wp_post_id: 4102 },
    createdAt: ago(18),
  },
  {
    siteId,
    type: "article.archived",
    subjectType: "article",
    subjectId: archived.article.id,
    actorUserId: editorId,
    data: {},
    createdAt: ago(25),
  },
  {
    siteId,
    type: "document.created",
    data: { kind: "brand_brief", source: "manual" },
    actorUserId: adminId,
    createdAt: ago(40),
  },
  { siteId, type: "site.profile_updated", actorUserId: adminId, data: {}, createdAt: ago(40) },
];
await db.insert(events).values(eventRows);

// ---------------------------------------------------------------------------------------------
// Learning: editor observations (12 events across 5 articles) and idea guidance notes
// ---------------------------------------------------------------------------------------------

type ObsStats = NonNullable<ObservationEventData["stats"]>;
const obsStats = (o: Partial<ObsStats> = {}): ObsStats => ({
  changed_share: 0.18,
  sections_total: 6,
  sections_changed: 3,
  words_before: 1020,
  words_after: 940,
  comments: 2,
  instructions: 1,
  suggestions_accepted: 1,
  suggestions_rejected: 0,
  revised: true,
  ...o,
});
const obs = (
  category: Observation["category"],
  what: string,
  direction: string,
  strength: Observation["strength"],
  evidence: [string, string, string][],
): Observation => ({
  category,
  what_changed: what,
  direction,
  strength,
  evidence: evidence.map(([section_key, before_snippet, after_snippet]) => ({
    section_key,
    before_snippet,
    after_snippet,
  })),
});
const o0 = must(outcomeArticles[0], "outcome article 0");
const o1 = must(outcomeArticles[1], "outcome article 1");
type ObsSeed = {
  article: Made;
  versionId: string | null;
  days: number;
  data: Pick<ObservationEventData, "outcome" | "observations"> & {
    reason?: string;
    stats?: ObsStats;
    model_called?: boolean;
  };
};
const OBS_SEEDS: ObsSeed[] = [
  {
    article: pushedA.article,
    versionId: pushedA.versionId,
    days: 10,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "tone",
          "Opening sentences were made shorter and more direct.",
          "shorter intros",
          "clear",
          [
            [
              "intro",
              "Brewing at home can feel like a long list of variables, and it is easy to feel lost before you start.",
              "Brewing at home takes a scale, a timer and one recipe.",
            ],
          ],
        ),
        obs(
          "structure",
          "A short list of steps was added before the explanation.",
          "steps first",
          "weak",
          [],
        ),
      ],
    },
  },
  {
    article: pushedA.article,
    versionId: pushedA.versionId,
    days: 9,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "seo",
          "The meta description was shortened to fit the length limit.",
          "tighter meta descriptions",
          "weak",
          [
            [
              "meta",
              "Learn how to make coffee with exact amounts, grind size, water temperature and timing, plus fixes.",
              "Exact amounts, grind size and timing, plus fixes for common problems.",
            ],
          ],
        ),
      ],
      stats: obsStats({ changed_share: 0.06, sections_changed: 1, comments: 0, instructions: 0 }),
    },
  },
  {
    article: pushedA.article,
    versionId: pushedA.versionId,
    days: 8,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "formatting",
          "Long paragraphs were split into two or three sentences each.",
          "shorter paragraphs",
          "clear",
          [
            [
              "step-by-step",
              "Weigh the coffee, then heat the water, then rinse the filter, then add the coffee and start the timer once the water touches it.",
              "Weigh the coffee. Heat the water. Rinse the filter. Add the coffee and start the timer when the water touches it.",
            ],
          ],
        ),
      ],
      stats: obsStats({ changed_share: 0.09, sections_changed: 2 }),
    },
  },
  {
    article: pushedB.article,
    versionId: pushedB.versionId,
    days: 18,
    data: {
      outcome: "observed",
      observations: [
        obs("length", "Two sections were cut by about a third.", "shorter sections", "clear", [
          [
            "storage",
            "Cold brew keeps for up to two weeks in the fridge, although the flavour changes after the first week and some people notice a flat taste.",
            "Cold brew keeps for up to two weeks in the fridge.",
          ],
        ]),
        obs("tone", "Hedging phrases were removed.", "fewer hedges", "clear", [
          [
            "intro",
            "It is probably best to start with a coarse grind.",
            "Start with a coarse grind.",
          ],
        ]),
      ],
      stats: obsStats({ changed_share: 0.24, words_before: 1120, words_after: 870 }),
    },
  },
  {
    article: pushedB.article,
    versionId: pushedB.versionId,
    days: 17,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "sourcing",
          "A claim about steeping time was given a source.",
          "cite claims",
          "weak",
          [],
        ),
        obs(
          "links",
          "A link to the grind size guide was added in the first third.",
          "link early",
          "clear",
          [["grind", "Use a coarse grind.", "Use a coarse grind (see the grind size guide)."]],
        ),
      ],
      stats: obsStats({ changed_share: 0.05, sections_changed: 1, comments: 1 }),
    },
  },
  {
    article: pushedB.article,
    versionId: pushedB.versionId,
    days: 16,
    data: {
      outcome: "accepted_as_written",
      reason:
        "The editor accepted the draft as written (under 2% of words changed, no comments or instructions).",
      observations: [],
      stats: obsStats({
        changed_share: 0.01,
        sections_changed: 0,
        comments: 0,
        instructions: 0,
        suggestions_accepted: 0,
        revised: false,
      }),
      model_called: false,
    },
  },
  {
    article: archived.article,
    versionId: archived.versionId,
    days: 25,
    data: {
      outcome: "archived_untouched",
      reason: "The draft was archived without edits, comments or instructions.",
      observations: [],
      stats: obsStats({
        changed_share: 0,
        sections_changed: 0,
        comments: 0,
        instructions: 0,
        suggestions_accepted: 0,
        revised: false,
      }),
      model_called: false,
    },
  },
  {
    article: o1.article,
    versionId: o1.versionId,
    days: 75,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "accuracy",
          "A temperature range was corrected before the draft was set aside.",
          "check numbers",
          "weak",
          [["temperature", "Use water at 85 degrees.", "Use water between 90 and 96 degrees."]],
        ),
      ],
      stats: obsStats({ changed_share: 0.04, sections_changed: 1, comments: 1, instructions: 0 }),
    },
  },
  {
    article: o0.article,
    versionId: o0.versionId,
    days: 80,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "tone",
          "Opening sentences were made shorter and more direct.",
          "shorter intros",
          "clear",
          [
            [
              "intro",
              "Choosing a grind size for a V60 is something many people struggle with at first.",
              "For a V60, grind medium-fine.",
            ],
          ],
        ),
        obs(
          "images",
          "A generic image was replaced with one that shows the step.",
          "show the step",
          "weak",
          [],
        ),
      ],
      stats: obsStats({ changed_share: 0.21 }),
    },
  },
  {
    article: o0.article,
    versionId: o0.versionId,
    days: 79,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "structure",
          "A short answer box was added under the first heading.",
          "answer first",
          "clear",
          [["intro", "", "Short answer: medium-fine, about the texture of table salt."]],
        ),
      ],
      stats: obsStats({ changed_share: 0.08, sections_changed: 1, comments: 1 }),
    },
  },
  {
    article: o1.article,
    versionId: o1.versionId,
    days: 77,
    data: {
      outcome: "observed",
      observations: [
        obs("length", "Two sections were cut by about a third.", "shorter sections", "clear", [
          [
            "faq",
            "Many readers ask whether the exact temperature matters, and the answer is that it matters less than the grind and the ratio.",
            "Temperature matters less than grind and ratio.",
          ],
        ]),
        obs(
          "seo",
          "The target keyword was moved into the first sentence.",
          "keyword early",
          "clear",
          [],
        ),
      ],
      stats: obsStats({ changed_share: 0.27, words_before: 1480, words_after: 1130 }),
    },
  },
  {
    article: o1.article,
    versionId: o1.versionId,
    days: 76,
    data: {
      outcome: "observed",
      observations: [
        obs(
          "formatting",
          "A table replaced a paragraph that listed ratios.",
          "tables for numbers",
          "clear",
          [
            [
              "ratios",
              "For one cup use 15 g of coffee and 250 g of water, for two cups 30 g and 500 g, and for a pot 60 g and 1000 g.",
              "Cups / coffee / water: 1 / 15 g / 250 g; 2 / 30 g / 500 g; pot / 60 g / 1000 g.",
            ],
          ],
        ),
      ],
      stats: obsStats({ changed_share: 0.11, sections_changed: 2, comments: 0 }),
    },
  },
];
await db.insert(events).values(
  OBS_SEEDS.map(
    (o): EventIn => ({
      siteId,
      type: "learning.observation",
      subjectType: "article",
      subjectId: o.article.id,
      data: {
        outcome: o.data.outcome,
        ...(o.data.reason ? { reason: o.data.reason } : {}),
        article_status: o.article.status,
        baseline_version_id: o.versionId,
        final_version_id: o.versionId,
        stats: o.data.stats ?? obsStats(),
        observations: o.data.observations,
        model_called: o.data.model_called ?? o.data.outcome === "observed",
        job_id: null,
      } satisfies ObservationEventData as unknown as Record<string, unknown>,
      createdAt: ago(o.days),
    }),
  ),
);
await setSetting(db, siteId, "learning_notes", [
  {
    id: randomUUID(),
    text: "Ideas about coffee machines for offices are rejected more often than other ideas.",
    counts: { rejections: 4, decisions: 6 },
    created_at: ago(21).toISOString(),
  },
  {
    id: randomUUID(),
    text: "Comparison posts that name brands are usually rejected; method and technique posts are usually accepted.",
    counts: { rejections: 5, decisions: 8 },
    created_at: ago(14).toISOString(),
  },
  {
    id: randomUUID(),
    text: "Refresh ideas for posts under 90 days old were declined as too early.",
    counts: { rejections: 3, decisions: 4 },
    created_at: ago(6).toISOString(),
  },
]);
await db.insert(events).values(
  [
    { id: expLengthId, name: "Short or long guides", dimension: "length_band", days: 60 },
    { id: expHeadlineId, name: "Question or statement headlines", dimension: "custom", days: 30 },
  ].map(
    (e): EventIn => ({
      siteId,
      type: "experiment.created",
      subjectType: "experiment",
      subjectId: e.id,
      actorUserId: adminId,
      data: { name: e.name, dimension: e.dimension },
      createdAt: ago(e.days),
    }),
  ),
);

// Last write: the seed counts as done only now.
await db
  .update(settings)
  .set({ value: { state: "done", at: new Date().toISOString(), rtl }, updatedAt: new Date() })
  .where(and(eq(settings.siteId, siteId), eq(settings.key, "dev_seed")));

// ---------------------------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------------------------

type Countable =
  | typeof ideas
  | typeof articles
  | typeof wpPosts
  | typeof images
  | typeof signalRows
  | typeof topicClusters
  | typeof searchMetrics
  | typeof jobs
  | typeof llmCalls
  | typeof notifications
  | typeof events;
async function n(table: Countable): Promise<number> {
  const [row] = await db.select({ c: count() }).from(table);
  return row?.c ?? 0;
}
const openComments = (a: Made | undefined) =>
  (a?.editorialReport as EditorialReport | null | undefined)?.blocking.filter(
    (b) => b.status === "open",
  ).length ?? 0;
const [fresh1] = await db.select().from(articles).where(eq(articles.id, failing.article.id));
const [fresh2] = await db.select().from(articles).where(eq(articles.id, clean.article.id));
console.log(`Seeded "${dbName}" (${language}${rtl ? ", right-to-left sample included" : ""}).`);
console.log(
  `  site: ${(rtl ? profileHe : profileEn).site_name}; users: editor${adminId ? " + admin" : " (admin is created when the server starts)"}`,
);
console.log(
  `  ideas ${await n(ideas)}, articles ${await n(articles)}, synced posts ${await n(wpPosts)}, images ${await n(images)}, signal rows ${await n(signalRows)}, clusters ${await n(topicClusters)}`,
);
console.log(
  `  search metric rows ${await n(searchMetrics)}, jobs ${await n(jobs)}, model calls ${await n(llmCalls)}, notifications ${await n(notifications)}, events ${await n(events)}`,
);
console.log(
  `  playbook: version ${playbookVersion.number}, 1 pending research proposal (4 changes); review articles: failing article has ${openComments(fresh1)} open blocking comment(s), clean article has ${openComments(fresh2)}`,
);
for (const [label, a] of [
  ["failing", fresh1],
  ["clean", fresh2],
] as const) {
  const w = Number((a?.attributes as Record<string, unknown> | undefined)?.word_count ?? 0);
  console.log(`  ${label} article: ${w} words`);
}
if (generatedEditorPassword) console.log(`  editor password (generated): ${editorPassword}`);
void hebrewIdeas;
void hebrewArticle;
await pool.end();
