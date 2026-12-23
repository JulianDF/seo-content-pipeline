import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { articles, articleVersions, events, sites, suggestions } from "../src/db/schema.js";
import { splitSections } from "../src/lib/html.js";
import { emptyReport, getArticleHistory } from "../src/modules/articles/service.js";
import { createTestApp, type TestApp } from "./app.js";
import {
  articleRow,
  draftHtml,
  insertArticle,
  installWeb,
  jsonReply,
  reviewArticle,
  type Scripted,
  scripted,
  userText,
} from "./articles-helpers.js";

let t: TestApp;
let s: Scripted;

beforeAll(async () => {
  t = await createTestApp();
  t.registerJobs();
});
afterAll(async () => {
  await t.cleanup();
});
beforeEach(() => {
  s = scripted(t);
  installWeb();
});

const url = (id: string, rest = "") => `/api/articles/${id}${rest}`;

async function versionsOf(id: string) {
  return t.db
    .select()
    .from(articleVersions)
    .where(eq(articleVersions.articleId, id))
    .orderBy(articleVersions.number);
}

describe("articles routes", () => {
  it("creates an article from scratch and lists it in the drafts view", async () => {
    const res = await t.request("editor", "POST", "/api/articles", {
      title: "Compost bins for balconies",
      target_keyword: "compost bins",
      angle: "Balcony composting",
    });
    expect(res.statusCode).toBe(202);
    const id = res.json().id as string;
    let list = await t.request("editor", "GET", "/api/articles?view=drafts");
    const item = list.json().articles.find((a: { id: string }) => a.id === id);
    expect(item).toMatchObject({ status: "queued", kind: "new", target_keyword: "compost bins" });
    expect(item.latest_job.status).toBe("queued");

    await t.runJobs();
    expect(userText(s.calls.draft[0] as never)).toContain("Balcony composting");
    list = await t.request("editor", "GET", "/api/articles?view=drafts&q=balconies");
    const done = list.json().articles[0];
    expect(done.status).toBe("review");
    expect(done.word_count).toBeGreaterThan(100);
    expect(done.latest_job.steps.map((x: { name: string }) => x.name)).toContain("Ready");

    const one = await t.request("editor", "GET", url(id));
    expect(one.statusCode).toBe(200);
    const body = one.json();
    expect(body.article.direction).toBe("ltr");
    expect(body.current_version.source).toBe("ai_draft");
    expect(body.sections.map((x: { key: string }) => x.key)).toContain("how-to-start-composting");
    // No planning step: new articles have no plan.
    expect(body.plan).toBeNull();
    expect(body.editorial_report.verdict).toBe("approve");
    expect(body.images).toEqual({ featured: null, inline: [] });

    const published = await t.request("editor", "GET", "/api/articles?view=published");
    expect(published.json().articles).toHaveLength(0);
  });

  it("saves content: stale check, autosave coalescing, status gate, sanitising", async () => {
    const { article, version } = await reviewArticle(t);
    const put = (user: "editor" | "admin", rev: number, body: Record<string, unknown>) =>
      t.request(user, "PUT", url(article.id, "/content"), { base_revision: rev, ...body });
    const stale = await put("editor", article.revision + 7, { html: "<p>x</p>" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({
      error: "stale_version",
      current_revision: article.revision,
      current_version_id: version.id,
    });
    // base_version_id is still accepted but is not what is compared.
    const compat = await put("editor", 9999, { base_version_id: version.id, html: "<p>x</p>" });
    expect(compat.statusCode).toBe(409);

    const first = await put("editor", article.revision, {
      html: `${draftHtml()}<script>alert(1)</script><p onclick="x()">Edited</p>`,
      meta_title: "New SEO title",
    });
    expect(first.statusCode).toBe(200);
    const v2 = first.json().current_version_id as string;
    expect(first.json().created_version).toBe(true);
    expect(first.json().revision).toBe(article.revision + 1);
    const second = await put("editor", first.json().revision, {
      html: `${draftHtml()}<p>Edited again</p>`,
    });
    expect(second.json().current_version_id).toBe(v2);
    expect(second.json().created_version).toBe(false);
    // A merged save still moves the revision on.
    expect(second.json().revision).toBe(article.revision + 2);
    let vs = await versionsOf(article.id);
    expect(vs.map((v) => v.source)).toEqual(["ai_draft", "human_edit"]);
    expect(vs[1]?.html).toContain("Edited again");

    // A second editor who still holds the revision before the merged save is refused, so the
    // first editor's text is not dropped silently.
    const lost = await put("editor", first.json().revision, { html: "<p>Other editor</p>" });
    expect(lost.statusCode).toBe(409);
    expect(lost.json().current_revision).toBe(article.revision + 2);
    expect((await versionsOf(article.id))[1]?.html).toContain("Edited again");

    // The edit event records every save, not only the first of the window.
    const edited = await t.db.select().from(events).where(eq(events.subjectId, article.id));
    const edits = edited.filter((x) => x.type === "article.edited");
    expect(edits).toHaveLength(1);
    expect(edits[0]?.data).toMatchObject({ from_version: 1, to_version: 2, saves: 2 });

    // An older human edit, or another user, starts a new version.
    await t.db
      .update(articleVersions)
      .set({ createdAt: new Date(Date.now() - 11 * 60 * 1000) })
      .where(eq(articleVersions.id, v2));
    const third = await put("editor", second.json().revision, {
      html: `${draftHtml()}<p>Later</p>`,
    });
    expect(third.json().created_version).toBe(true);
    const fourth = await put("admin", third.json().revision, {
      html: `${draftHtml()}<p>By admin</p>`,
    });
    expect(fourth.json().created_version).toBe(true);
    vs = await versionsOf(article.id);
    expect(vs).toHaveLength(4);
    expect(vs.every((v) => !v.html.includes("<script") && !v.html.includes("onclick"))).toBe(true);
    expect((await articleRow(t, article.id)).metaTitle).toBe("New SEO title");
    const one = await t.request("editor", "GET", url(article.id));
    expect(one.json().article.revision).toBe(fourth.json().revision);

    await t.db.update(articles).set({ status: "working" }).where(eq(articles.id, article.id));
    const gated = await put("editor", fourth.json().revision, { html: "<p>x</p>" });
    expect(gated.statusCode).toBe(409);
    expect(gated.json().error).toBe("not_editable");
  });

  it("keeps the editorial report on the version it read and measures each new revision", async () => {
    const { article, version } = await reviewArticle(t);
    const report = { ...emptyReport(), verdict: "approve", final_version_id: version.id };
    await t.db.update(articles).set({ editorialReport: report }).where(eq(articles.id, article.id));
    let res = await t.request("editor", "POST", url(article.id, "/measurements"));
    expect(res.statusCode).toBe(200);
    expect(res.json().measurements.revision).toBe(article.revision);
    expect(res.json().measurements.version_id).toBe(version.id);
    const before = res.json().measurements.words as number;
    const s1 = await t.request("editor", "PUT", url(article.id, "/content"), {
      base_revision: article.revision,
      html: `${version.html}<p>One more short paragraph here.</p>`,
    });
    res = await t.request("editor", "POST", url(article.id, "/measurements"));
    expect(res.json().measurements.revision).toBe(s1.json().revision);
    expect(res.json().measurements.words).toBe(before + 5);
    const detail = (await t.request("editor", "GET", url(article.id))).json();
    expect(detail.editorial_report.final_version_id).toBe(version.id);
    expect(detail.measurements.revision).toBe(s1.json().revision);
    expect(detail).not.toHaveProperty("check_report");
  });

  it("lists versions and restores one as a new version", async () => {
    const { article, version } = await reviewArticle(t);
    const saved = await t.request("editor", "PUT", url(article.id, "/content"), {
      base_revision: article.revision,
      html: "<p>Short replacement text.</p>",
    });
    expect(saved.statusCode).toBe(200);
    const list = await t.request("editor", "GET", url(article.id, "/versions"));
    expect(list.json().versions.map((v: { number: number }) => v.number)).toEqual([2, 1]);
    expect(list.json().versions[0].word_count).toBe(3);
    const v1 = await t.request("editor", "GET", url(article.id, "/versions/1"));
    expect(v1.json().html).toBe(version.html);
    const restored = await t.request("editor", "POST", url(article.id, "/versions/1/restore"));
    expect(restored.json().version_number).toBe(3);
    const vs = await versionsOf(article.id);
    expect(vs.map((v) => v.source)).toEqual(["ai_draft", "human_edit", "restore"]);
    expect(vs[2]?.html).toBe(version.html);

    const history = await getArticleHistory(t.db, t.siteId, article.id);
    expect(history.versions).toHaveLength(3);
    expect(history.firstAiVersionId).toBe(version.id);
    expect(history.finalVersionId).toBe(vs[2]?.id);
  });

  it("rewrites one section into a pending suggestion and changes nothing else", async () => {
    const { article, version } = await reviewArticle(t);
    const c = await t.request("editor", "POST", url(article.id, "/comments"), {
      section_key: "common-mistakes",
      quote: "kitchen scraps",
      body: "Make this friendlier.",
    });
    expect(c.statusCode).toBe(201);
    const bad = await t.request("editor", "POST", url(article.id, "/comments"), {
      section_key: "nope",
      body: "x",
    });
    expect(bad.json().error).toBe("unknown_section");

    s.set({
      rewrite: {
        text: `<rewrite><h2>Common mistakes</h2><p>Friendlier text about compost bins. <a href="https://evil.example/x">bad</a></p></rewrite><summary>Made the tone friendlier.</summary>`,
      },
    });
    const r = await t.request("editor", "POST", url(article.id, "/rewrite"), {
      comment_ids: [c.json().comment.id],
    });
    expect(r.statusCode).toBe(202);
    await t.runJobs();
    expect(s.count("rewrite")).toBe(1);
    const prompt = userText(s.calls.rewrite[0] as never);
    expect(prompt).toContain("Change only this passage");
    expect(prompt).toContain("Make this friendlier.");
    const sug = await t.db.select().from(suggestions).where(eq(suggestions.articleId, article.id));
    expect(sug).toHaveLength(1);
    expect(sug[0]).toMatchObject({
      status: "pending",
      sectionKey: "common-mistakes",
      summary: "Made the tone friendlier.",
      commentId: c.json().comment.id,
    });
    // Links in a rewrite are kept for the person to judge; measurements report unverified ones.
    expect(sug[0]?.proposedHtml).toContain("evil.example");
    expect(sug[0]?.originalHtml).toBe(
      splitSections(version.html).find((x) => x.key === "common-mistakes")?.html,
    );
    expect((await articleRow(t, article.id)).currentVersionId).toBe(version.id);

    const accepted = await t.request(
      "editor",
      "POST",
      url(article.id, `/suggestions/${sug[0]?.id}/accept`),
    );
    expect(accepted.statusCode).toBe(200);
    const vs = await versionsOf(article.id);
    expect(vs.map((v) => v.source)).toEqual(["ai_draft", "ai_rewrite"]);
    expect(vs[1]?.note).toBe("Made the tone friendlier.");
    const before = splitSections(version.html);
    const after = splitSections(vs[1]?.html ?? "");
    for (const [i, sec] of before.entries()) {
      if (sec.key === "common-mistakes") expect(after[i]?.html).toContain("Friendlier");
      else expect(after[i]?.html).toBe(sec.html);
    }
    const one = await t.request("editor", "GET", url(article.id));
    expect(one.json().comments[0].status).toBe("applied");
    const ev = await t.db.select().from(events).where(eq(events.subjectId, article.id));
    const acc = ev.find((e) => e.type === "suggestion.accepted");
    expect(acc?.data).toMatchObject({ instruction: "Make this friendlier." });
  });

  it("splits a general instruction into per-section suggestions and skips unchanged ones", async () => {
    const { article, version } = await reviewArticle(t);
    const sections = splitSections(version.html);
    const intro = sections.find((x) => x.key === "intro");
    s.set({
      rewrite_plan: jsonReply({
        changes: [
          { section_key: "intro", instruction: "Shorter" },
          { section_key: "how-to-start-composting", instruction: "Shorter" },
          { section_key: "not-a-section", instruction: "x" },
        ],
      }),
      rewrite: (r) => {
        const u = userText(r);
        return u.includes('key "intro"')
          ? { text: `<rewrite>${intro?.html}</rewrite><summary>No change.</summary>` }
          : {
              text: "<rewrite><h2>How to start composting</h2><p>Start small.</p></rewrite><summary>Shortened.</summary>",
            };
      },
    });
    await t.request("editor", "POST", url(article.id, "/rewrite"), {
      general_instruction: "Make it shorter",
    });
    await t.runJobs();
    expect(s.count("rewrite")).toBe(2);
    const sug = await t.db.select().from(suggestions).where(eq(suggestions.articleId, article.id));
    expect(sug.map((x) => x.sectionKey)).toEqual(["how-to-start-composting"]);
  });

  it("refuses a suggestion whose section changed, and accept-all applies the rest", async () => {
    const { article, version } = await reviewArticle(t);
    const secs = splitSections(version.html);
    const mk = async (key: string, proposed: string) => {
      const orig = secs.find((x) => x.key === key)?.html ?? "";
      const [row] = await t.db
        .insert(suggestions)
        .values({
          siteId: t.siteId,
          articleId: article.id,
          baseVersionId: version.id,
          sectionKey: key,
          originalHtml: orig,
          proposedHtml: proposed,
          summary: `Changed ${key}.`,
        })
        .returning();
      return row?.id as string;
    };
    const a = await mk("common-mistakes", "<h2>Common mistakes</h2><p>New A</p>");
    const b = await mk("how-to-start-composting", "<h2>How to start composting</h2><p>New B</p>");
    const c = await mk("intro", "<p>New intro</p>");

    // The editor changes the section of suggestion A by hand.
    const edited = version.html.replace(
      /<h2>Common mistakes<\/h2><p>[^<]*<\/p>/,
      "<h2>Common mistakes</h2><p>Hand edit</p>",
    );
    const saved = await t.request("editor", "PUT", url(article.id, "/content"), {
      base_revision: article.revision,
      html: edited,
    });
    expect(saved.statusCode).toBe(200);
    const conflict = await t.request("editor", "POST", url(article.id, `/suggestions/${a}/accept`));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe("section_changed");

    const rejected = await t.request("editor", "POST", url(article.id, `/suggestions/${c}/reject`));
    expect(rejected.statusCode).toBe(200);

    const all = await t.request("editor", "POST", url(article.id, "/suggestions/accept-all"));
    expect(all.json().applied).toEqual([b]);
    expect(all.json().conflicts).toEqual([a]);
    const rows = await t.db.select().from(suggestions).where(eq(suggestions.articleId, article.id));
    const st = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(st).toEqual({ [a]: "pending", [b]: "accepted", [c]: "rejected" });
    const vs = await versionsOf(article.id);
    expect(vs.at(-1)?.html).toContain("New B");
    expect(vs.at(-1)?.html).toContain("Hand edit");
  });

  it("exports Markdown and HTML, including right-to-left text", async () => {
    const html =
      '<p>שלום <strong>עולם</strong> עם <a href="https://example.org/a">קישור</a>.</p><h2>כותרת</h2><ul><li>אחד</li><li>שניים<ul><li>פנימי</li></ul></li></ul><blockquote><p>ציטוט</p></blockquote><table><thead><tr><th>א</th><th>ב</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table><pre><code>x = 1</code></pre><p><img src="https://example.org/i.png" alt="תמונה"></p>';
    const { article } = await reviewArticle(t, html, {
      language: "he",
      title: "מדריך קומפוסט",
      slug: "מדריך-קומפוסט",
      metaDescription: "תיאור",
    });
    const md = await t.request("editor", "GET", url(article.id, "/export?format=md"));
    expect(md.statusCode).toBe(200);
    expect(md.headers["content-type"]).toContain("text/markdown");
    expect(md.headers["content-disposition"]).toContain("attachment");
    const text = md.body;
    expect(text).toMatch(/^---\ntitle: "מדריך קומפוסט"/);
    expect(text).toContain('direction: "rtl"');
    expect(text).toContain("שלום **עולם** עם [קישור](https://example.org/a).");
    expect(text).toContain("## כותרת");
    expect(text).toContain("- אחד\n- שניים\n  - פנימי");
    expect(text).toContain("> ציטוט");
    expect(text).toContain("| א | ב |\n| --- | --- |\n| 1 | 2 |");
    expect(text).toContain("```\nx = 1\n```");
    expect(text).toContain("![תמונה](https://example.org/i.png)");

    const h = await t.request("editor", "GET", url(article.id, "/export?format=html"));
    expect(h.headers["content-type"]).toContain("text/html");
    expect(h.body).toContain('<html lang="he" dir="rtl">');
    expect(h.body).toContain('<meta name="description" content="תיאור">');
    expect(h.body).toContain("<h1>מדריך קומפוסט</h1>");
    expect(h.body).toContain("<strong>עולם</strong>");
  });

  it("archives and unarchives", async () => {
    const { article } = await reviewArticle(t);
    expect((await t.request("editor", "POST", url(article.id, "/archive"))).statusCode).toBe(200);
    expect((await articleRow(t, article.id)).status).toBe("archived");
    const list = await t.request("editor", "GET", "/api/articles");
    expect(list.json().articles.map((a: { id: string }) => a.id)).not.toContain(article.id);
    const un = await t.request("editor", "POST", url(article.id, "/unarchive"));
    expect(un.json().status).toBe("review");
  });

  it("scopes every route to the site and requires a signed-in user", async () => {
    const [other] = await t.db.insert(sites).values({ name: "other" }).returning();
    const foreign = await insertArticle(t, { siteId: other?.id, status: "review" });
    const vid = "00000000-0000-4000-8000-000000000001";
    const routes: [string, string, unknown?][] = [
      ["GET", url(foreign.id)],
      ["PUT", url(foreign.id, "/content"), { base_revision: 0, html: "<p>x</p>" }],
      ["GET", url(foreign.id, "/versions")],
      ["GET", url(foreign.id, "/versions/1")],
      ["POST", url(foreign.id, "/versions/1/restore")],
      ["POST", url(foreign.id, "/comments"), { section_key: "intro", body: "x" }],
      ["PATCH", url(foreign.id, `/comments/${vid}`), { body: "x" }],
      ["DELETE", url(foreign.id, `/comments/${vid}`)],
      ["POST", url(foreign.id, "/rewrite"), { general_instruction: "x" }],
      ["POST", url(foreign.id, `/suggestions/${vid}/accept`)],
      ["POST", url(foreign.id, `/suggestions/${vid}/reject`)],
      ["POST", url(foreign.id, "/suggestions/accept-all")],
      ["POST", url(foreign.id, "/measurements")],
      ["POST", url(foreign.id, "/retry")],
      ["POST", url(foreign.id, "/archive")],
      ["POST", url(foreign.id, "/unarchive")],
      ["GET", url(foreign.id, "/export?format=md")],
    ];
    for (const [method, path, body] of routes) {
      const res = await t.request("editor", method as "GET", path, body);
      expect([method, path, res.statusCode]).toEqual([method, path, 404]);
      const anon = await t.request("anon", method as "GET", path, body);
      expect(anon.statusCode).toBe(401);
    }
    const list = await t.request("editor", "GET", "/api/articles?status=review");
    expect(list.json().articles.map((a: { id: string }) => a.id)).not.toContain(foreign.id);
    expect((await t.request("anon", "GET", "/api/articles")).statusCode).toBe(401);
    expect((await articleRow(t, foreign.id)).status).toBe("review");
  });
});
