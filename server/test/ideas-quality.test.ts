import { DEFAULT_SITE_PROFILE } from "@scp/shared/site-profile";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ideas } from "../src/db/schema.js";
import {
  LEXICAL_BORDERLINE,
  LEXICAL_DUPLICATE,
  LEXICAL_SIMILAR_POST_MIN,
  lexicalMatches,
  type Match,
  postDocument,
  resolveCandidates,
  type TextTarget,
  TFIDF_POST_TEXT_CHARS,
} from "../src/modules/ideas/dedupe.js";
import {
  buildVolumeIndex,
  evidenceSentence,
  stripStrayJson,
  volumeFacts,
} from "../src/modules/ideas/generate.js";
import ideasModule from "../src/modules/ideas/index.js";
import { saveSiteProfile } from "../src/modules/site/profile.js";
import { createTestApp, type TestApp } from "./app.js";
import { disableRole, generate, installFakes, plan, reset, seedCluster } from "./ideas-helpers.js";

type Doc = { title: string; text: string };

const GARDEN: Doc[] = [
  {
    title: "Companion planting for a healthy vegetable bed",
    text: "Some plants help each other. Plant marigolds beside tomatoes to keep pests away, and basil near peppers. Avoid putting beans next to onions.",
  },
  {
    title: "How to water your garden in a heatwave",
    text: "Water early in the morning, soak the soil deeply and avoid wetting the leaves. A slow drip works better than a quick spray.",
  },
  {
    title: "How to mulch your beds for the winter",
    text: "A thick layer of bark or straw protects roots from frost and keeps the soil moist. Spread it after the first hard rain.",
  },
  {
    title: "How to start a compost heap",
    text: "Mix kitchen scraps with dry leaves, turn the pile every few weeks and keep it damp. In six months you have rich compost.",
  },
  {
    title: "How to prune your roses in spring",
    text: "Cut back dead wood, open the centre of the bush and make clean cuts just above an outward facing bud.",
  },
  {
    title: "How to grow tomatoes from seed",
    text: "Sow indoors six weeks before the last frost, give the seedlings light and move them outside once the nights are warm.",
  },
  {
    title: "How to choose a lawn mower for your garden",
    text: "Think about the size of your lawn, the power source and how much you want to store. Cordless mowers suit small gardens.",
  },
  {
    title: "How to attract bees to your garden",
    text: "Plant lavender, borage and other flowers in sunny groups, leave a shallow dish of water out and skip the pesticides.",
  },
];

function gardenTargets(): TextTarget[] {
  return GARDEN.map((p, i) => ({
    type: "post" as const,
    id: `p${i}`,
    title: p.title,
    text: postDocument(p.title, p.text),
  }));
}

function scoreOf(matches: Match[], cand: number, id: string): number {
  return matches.find((m) => m.cand === cand && m.id === id)?.score ?? 0;
}

describe("text-mode de-duplication, English garden site", () => {
  const ideasText = [
    "Marigolds as a natural pest repellent marigold flowers pest control",
    "How to fix your fence in autumn how to repair a garden fence",
    "How to water your garden in a heatwave",
  ];

  it("matches a marigold idea to the companion planting post and to nothing else", () => {
    const m = lexicalMatches(ideasText, gardenTargets(), "en");
    const marigold = m.filter((x) => x.cand === 0);
    expect(marigold.map((x) => x.id)).toEqual(["p0"]);
    expect(marigold[0]?.score).toBeGreaterThanOrEqual(LEXICAL_SIMILAR_POST_MIN);
  });

  it("does not match an unrelated idea just because it shares how, to and your", () => {
    const m = lexicalMatches(ideasText, gardenTargets(), "en");
    // The fence idea shares "how", "to", "your" and "garden" with many posts and nothing else.
    expect(m.filter((x) => x.cand === 1)).toEqual([]);
  });

  it("still finds a real duplicate of a post by title", () => {
    const m = lexicalMatches(ideasText, gardenTargets(), "en");
    expect(scoreOf(m, 2, "p1")).toBeGreaterThanOrEqual(LEXICAL_DUPLICATE);
  });

  it("folds English plurals", () => {
    const m = lexicalMatches(["marigold"], gardenTargets(), "en");
    expect(m.map((x) => x.id)).toEqual(["p0"]);
  });

  it("only counts the first part of a post's text, with the cap in a named constant", () => {
    const filler = "pad ".repeat(TFIDF_POST_TEXT_CHARS);
    const doc = postDocument("Soil notes", `${filler} marigold`);
    expect(doc.length).toBeLessThanOrEqual("Soil notes\n".length + TFIDF_POST_TEXT_CHARS);
    expect(doc).not.toContain("marigold");
    const near = postDocument("Soil notes", `marigold ${filler}`);
    expect(near).toContain("marigold");
  });

  it("drops words found in most of the site's own posts, in any language", () => {
    // "zork" is in every post and so carries no weight; "lavender" decides.
    const posts: TextTarget[] = Array.from({ length: 8 }, (_, i) => ({
      type: "post" as const,
      id: `q${i}`,
      text: `zork article ${i} ${i === 3 ? "lavender" : `topic${i}`}`,
    }));
    const noise = lexicalMatches(["zork"], posts, "xx");
    expect(noise).toEqual([]);
    const real = lexicalMatches(["lavender zork"], posts, "xx");
    expect(real.map((x) => x.id)).toEqual(["q3"]);
  });

  it("shows no similar post below the threshold", () => {
    const m = lexicalMatches(ideasText, gardenTargets(), "en");
    const decisions = resolveCandidates(ideasText.length, m, {
      mode: "text",
      judgedSame: new Set(),
      refreshPostIds: new Set(),
    });
    for (const d of decisions) {
      if (d.action === "drop") continue;
      for (const s of d.similarPosts)
        expect(s.score).toBeGreaterThanOrEqual(LEXICAL_SIMILAR_POST_MIN);
    }
    const first = decisions[0];
    expect(first?.action).toBe("new");
    if (first && first.action !== "drop")
      expect(first.similarPosts.map((s) => s.id)).toEqual(["p0"]);
    const second = decisions[1];
    if (second && second.action !== "drop") expect(second.similarPosts).toEqual([]);
  });

  it("keeps the thresholds ordered", () => {
    expect(LEXICAL_SIMILAR_POST_MIN).toBeLessThan(LEXICAL_BORDERLINE);
    expect(LEXICAL_BORDERLINE).toBeLessThan(LEXICAL_DUPLICATE);
  });
});

describe("text-mode de-duplication, Hebrew site", () => {
  const POSTS: Doc[] = [
    {
      title: "איך לשתול עגבניות בגינה",
      text: "עגבניות אוהבות שמש ואדמה עשירה. שותלים אחרי החורף ומשקים באופן קבוע.",
    },
    {
      title: "איך להשקות את הגינה בקיץ",
      text: "משקים בבוקר מוקדם, משרים את האדמה לעומק ומונעים אידוי במים.",
    },
    {
      title: "איך לעשות קומפוסט בבית",
      text: "מערבים שאריות מטבח עם עלים יבשים והופכים את הערימה כל כמה שבועות.",
    },
    {
      title: "איך לגזום ורדים באביב",
      text: "חותכים ענפים יבשים ופותחים את מרכז השיח כדי שיכנס אור.",
    },
    {
      title: "איך למשוך דבורים לגינה",
      text: "שותלים לבנדר ופרחי בר ומשאירים קערת מים רדודה בשמש.",
    },
    {
      title: "איך לבחור מכסחת דשא לגינה",
      text: "חושבים על גודל הדשא ועל מקור הכוח. מכסחות אלחוטיות מתאימות לגינות קטנות.",
    },
    {
      title: "איך להגן על הגינה מפני כנימות",
      text: "מרססים בסבון אורגני ושותלים ציפורני חתול ליד הירקות כדי להרחיק מזיקים.",
    },
  ];
  const targets: TextTarget[] = POSTS.map((p, i) => ({
    type: "post" as const,
    id: `h${i}`,
    title: p.title,
    text: postDocument(p.title, p.text),
  }));

  it("matches an idea to the post it overlaps", () => {
    const m = lexicalMatches(["גידול עגבניות בגינה ביתית עגבניות"], targets, "he");
    expect(m.map((x) => x.id)).toEqual(["h0"]);
  });

  it("does not match an unrelated idea that shares only the question word", () => {
    const m = lexicalMatches(["איך לצלם תמונות בלילה"], targets, "he");
    expect(m).toEqual([]);
  });
});

describe("stray JSON punctuation", () => {
  it.each([
    ["Readers search for yoga mats.}", "Readers search for yoga mats."],
    ["Readers search for yoga mats}", "Readers search for yoga mats"],
    ['Readers search for yoga mats."}', "Readers search for yoga mats."],
    ["Readers search for yoga mats]}", "Readers search for yoga mats"],
    ["Readers search for yoga mats,", "Readers search for yoga mats"],
  ])("strips %j", (input, expected) => {
    expect(stripStrayJson(input)).toBe(expected);
  });

  it.each([
    "Readers ask about {curly} plans.",
    "Use the [intro] section (see below).",
    'He said "go" and left.',
    "Readers search for yoga mats.",
  ])("leaves balanced text %j alone", (input) => {
    expect(stripStrayJson(input)).toBe(input);
  });
});

describe("evidence sentence", () => {
  const source = (estimated: boolean) => ({
    id: null,
    name: "Wellness",
    summary: "",
    score: 0.8,
    estimated,
    questions: [],
    terms: [
      { term: "yoga mat", weight: 1, volume: 5000, kind: "keyword" as const, source: "export" },
      {
        term: "yoga blocks",
        weight: 0.8,
        volume: 1200,
        kind: "keyword" as const,
        source: "export",
      },
      { term: "yoga strap", weight: 0.6, volume: null, kind: "keyword" as const, source: "export" },
    ],
  });
  const index = buildVolumeIndex([source(false)], "en");
  const estimatedIndex = buildVolumeIndex([source(true)], "en");

  it("ranks a term among the run's rows and says whether it is measured", () => {
    const top = volumeFacts("Yoga Mat", index, "en");
    expect(top?.rank).toBe(1);
    expect(evidenceSentence(top, source(false))).toBe(
      'Closest audience term "yoga mat": volume 5,000, rank 1 of 2 terms with a volume in this run (from imported audience data).',
    );
    const second = volumeFacts("yoga blocks", estimatedIndex, "en");
    expect(second?.rank).toBe(2);
    expect(evidenceSentence(second, source(true))).toContain("rank 2 of 2");
    expect(evidenceSentence(second, source(true))).toContain("estimated, not measured");
  });

  it("says so when the term has no volume or no row matches", () => {
    expect(evidenceSentence(volumeFacts("yoga strap", index, "en"), source(false))).toContain(
      "no volume recorded",
    );
    const none = volumeFacts("pottery glaze", index, "en");
    expect(none).toBeNull();
    expect(evidenceSentence(none, source(false))).toContain("no volume is recorded");
  });
});

describe("rationales through the generate job", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ modules: [ideasModule] });
    t.registerJobs();
  });
  afterAll(async () => {
    await t.cleanup();
  });
  beforeEach(async () => {
    await reset(t);
    installFakes(t);
    await saveSiteProfile(t.db, t.siteId, { ...DEFAULT_SITE_PROFILE, site_name: "Well site" });
    await disableRole(t, "embeddings");
    await seedCluster(t, {
      name: "Yoga basics",
      score: 0.9,
      terms: ["yoga for beginners", "yoga mat", "yoga strap"],
    });
  });

  async function rationales(): Promise<Record<string, string>> {
    const rows = await t.db.select().from(ideas).where(eq(ideas.siteId, t.siteId));
    return Object.fromEntries(
      rows.map((r) => [r.title, (r.evidence as { rationale: string }).rationale]),
    );
  }

  it("stores model rationale cleaned, with a code-built evidence sentence", async () => {
    t.fake.anthropic.setResponder((r) => {
      if (r.op !== "object" || r.req.schemaName !== "article_ideas") return { text: "{}" };
      return {
        text: JSON.stringify({
          ideas: [
            {
              title: "Choosing a yoga mat",
              angle: "What to look for.",
              target_keyword: "yoga mat",
              secondary_keywords: [],
              intent: "informational",
              cluster: "Yoga basics",
              rationale: "Readers search for yoga mats.}",
            },
            {
              title: "Yoga for first classes",
              angle: "What to expect.",
              target_keyword: "yoga for beginners",
              secondary_keywords: [],
              intent: "informational",
              cluster: "Yoga basics",
              rationale: "It has the highest volume. Readers want a first class.",
            },
          ],
        }),
      };
    });
    const job = await generate(t, 2);
    expect(job.status).toBe("succeeded");
    const r = await rationales();
    const mat = r["Choosing a yoga mat"] ?? "";
    expect(mat).not.toContain("}");
    expect(mat).toContain("Readers search for yoga mats.");
    // yoga for beginners has the top volume in the seeded cluster (1000), the mat (900) does not.
    expect(mat).toContain("volume 900, rank 2 of 3");
    const first = r["Yoga for first classes"] ?? "";
    expect(first).toContain("It has the highest volume.");
    // The wording is the model's; only the code-built evidence sentence is added.
    expect(first).toContain("rank 1 of 3");
  });

  it("passes the intent and meta playbook rules as advice, not a hard-coded title rule", async () => {
    plan.items = [{ title: "Yoga for desk workers", keyword: "yoga mat", cluster: "Yoga basics" }];
    await generate(t, 1);
    const req = t.fake.anthropic.requests.find(
      (r) => r.op === "object" && r.req.schemaName === "article_ideas",
    );
    expect(req?.op).toBe("object");
    const system = req && req.op === "object" ? String(req.req.system) : "";
    const user = req && req.op === "object" ? JSON.stringify(req.req) : "";
    // Title and meta advice come from the playbook seed (category meta), intent advice too.
    expect(user).toContain("[ttl-1] Write a descriptive, specific title");
    expect(user).toContain("[int-1]");
    expect(user).not.toContain("[str-1]");
    expect(system).toMatch(/set it aside when it does not fit/);
    expect(system).not.toMatch(/clickbait/);
    expect(system).not.toMatch(/no year/);
    expect(system).not.toMatch(/highest, most, top, biggest/);
  });

  it("keeps the model's rationale wording and only strips stray braces", async () => {
    t.fake.anthropic.setResponder((r) => {
      if (r.op !== "object" || r.req.schemaName !== "article_ideas") return { text: "{}" };
      return {
        text: JSON.stringify({
          ideas: [
            {
              title: "Choosing a yoga mat",
              angle: "What to look for.",
              target_keyword: "yoga mat",
              secondary_keywords: [],
              intent: "informational",
              cluster: "Yoga basics",
              rationale: "It has the highest volume.",
            },
          ],
        }),
      };
    });
    await generate(t, 1);
    expect((await rationales())["Choosing a yoga mat"]).toContain("It has the highest volume.");
  });
});
