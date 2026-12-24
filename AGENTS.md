# Contributor and agent guide

SEO Content Pipeline is a self-hosted tool: AI proposes SEO article ideas and writes drafts, a person edits and approves them in a web UI, and approved drafts are pushed to WordPress. It runs with `docker compose up`.

## Stack

Node 22, TypeScript (strict), ESM. npm workspaces. Fastify 5, zod, pino, Postgres 17 with Drizzle ORM, React 19 with Vite, vitest, Biome. No ESLint, no Prettier.

## Layout

- `shared/src/`: zod schemas and types shared by server and web. `index.ts` is the root export; `model.ts` holds the string unions used as database column types. Every file is also importable as a subpath (see "Shared schemas"). Built to `shared/dist` (run `npm run build -w shared` before typecheck or tests; the root scripts do this).
- `server/src/config.ts`: env loading and validation.
- `server/src/db/`: `schema.ts` (Drizzle schema), `client.ts`, `migrate.ts` (programmatic migrator), `ensure-site.ts`.
- `server/drizzle/`: generated SQL migrations. Commit them.
- `server/src/http/app.ts`: `buildApp(deps)` returns a Fastify instance without listening. Routes live in `server/src/http/routes/`.
- `server/src/main.ts`: server entry. `server/src/worker.ts`: worker entry.
- `server/src/modules/`: one folder per feature module (see "Modules"). `server/src/lib/`: shared helpers (see "Shared helpers"). `server/src/scheduler/`: the scheduler.
- `server/test/`: tests. `server/test/db.ts` creates a throwaway database per test file. `server/test/app.ts` is the app test helper (see "Test helper").
- `web/`: Vite app, built to `web/dist` and served by the server in production.
- `server/src/connectors/`: clients for outside services (`wordpress`, `search-console`), each with a local mock server for tests. `server/src/llm/`: the model layer and provider adapters.
- `server/src/seed/`: seed data files (SEO playbook, editorial guidelines, research watch list), validated at start. See "Writer and editor".
- `scripts/`: backup, restore and the dev UI script. `evals/`: the writer evaluation set. `docs/`: user documentation (architecture, connectors, audience data).

## Commands

- `npm install`
- `npm run lint` and `npm run format` (Biome)
- `npm run typecheck`
- `npm run build`
- `npm run db:generate` after changing `schema.ts`; commit the new SQL file
- `npm run dev` runs server and web; Vite proxies `/api` to the server
- `npm run eval` runs the writer evaluation set (see `evals/README.md`)

Tests need Postgres. Start the test database, then run the tests:

```
docker compose -f docker-compose.test.yml up -d --wait
TEST_DATABASE_URL=postgres://scp:scp@127.0.0.1:54330/postgres npm test
docker compose -f docker-compose.test.yml down -v
```

The test database is its own Compose project on 127.0.0.1:54330, with its own volume. Never run `down -v` on `docker-compose.yml` (with or without the dev override): that deletes the installed app's content and images. The default for `TEST_DATABASE_URL` in the vitest config matches the command above.

## Rules

- TypeScript strict. No `any`.
- Validate all request input with zod.
- Every table except `users` and `sessions` has `site_id`.
- Never log or return secrets (API keys, passwords, session tokens, `APP_SECRET`).
- Hash and check passwords only through `auth/password.ts` (its queue bounds the CPU use). A login limit that refuses is keyed to the client, never to a username alone.
- Only the app process migrates the database. The worker waits for it (`waitForDatabase` in `db/migrate.ts`).
- No silent fallbacks. Fail with a clear error.
- No model names or provider names hard-coded outside the provider layer.
- Tests must not call real external APIs.
- Serve static files only from the built web folder, never the project root.
- Write plain, factual docs. No em dashes.

## Modules

Features live in `server/src/modules/<name>/index.ts`. The folder name must equal the module name (lowercase letters, digits, dashes). Add a module by creating the folder; you never edit `app.ts`, `worker.ts`, `schema.ts` or `package.json` just to register one. The loader (`modules/loader.ts`) imports every folder at startup, in the web process and in the worker.

```ts
import type { AppModule } from "../types.js";

const mod: AppModule = {
  name: "ideas",
  registerRoutes(app, ctx) {
    // ctx: db, config, log, getSiteId(), llm({ siteId, jobId? }), enqueue(input), adapters, guards
    app.get("/api/ideas", { preHandler: ctx.guards.requireUser }, async () => {
      const siteId = await ctx.getSiteId();
      // every query is scoped by siteId
    });
  },
  registerJobs(ctx) {
    registerHandler("ideas.generate", { payloadSchema, handler }); // from jobs/runner.ts
  },
  schedules: [
    {
      key: "ideas.weekly",
      jobType: "ideas.generate",
      intervalSeconds: 604800,
      enabledByDefault: false,
    },
  ],
};
export default mod;
```

- Types: `AppModule`, `AppContext`, `RouteContext`, `ScheduleDefinition` from `server/src/modules/types.ts`. Context is built by `modules/context.ts`.
- Routes: validate every body, query and param with zod. Use `ctx.guards.requireUser` or `requireAdmin`. Error bodies look like `{ error: "code" }`. State-changing requests on any path must send JSON or multipart (CSRF hook). Never decide access from the raw `req.url`: the router decodes the path first.
- Jobs: handlers are registered only in the worker. Use `ctx.llm({ siteId, jobId })` inside a handler so model calls are linked to the job. Use `ctx.enqueue({ siteId, type, payload, subjectType, subjectId, dedupe })` to start jobs. Give a job a subject and `dedupe` unless parallel runs are intended: retry uses the subject to refuse a second run. A job type that editors can start goes in `EDITOR_JOB_TYPES` (`shared/src/auth.ts`); only an admin can cancel or retry the others. A job type that calls a model goes in `PAID_JOB_TYPES`, and its start route in the list next to it (`llm/limit-guard.ts`). A record and the job it waits for are stored in one transaction (`enqueue(tx, ...)` from `jobs/queue.ts`). A step's result is reused after a retry, so check an answer inside the step and never store positions in data that can change.
- Schedules: created for the site at worker start (and at server start). A user's edited interval and enabled flag are never overwritten. A new schedule first runs one interval after creation. The scheduler checks every 30 seconds and enqueues with `dedupe` on the schedule id. Users manage them at `GET /api/schedules`, `PATCH /api/schedules/:key` (minimum interval 3600), `POST /api/schedules/:key/run`.
- Other modules' code: import from `../<other>/<file>.js` only for exported helpers (for example `getSiteProfile` from `../site/profile.js`).
- The tables for the current modules are in `schema.ts`. If you need a schema change, add it with `npm run db:generate`, commit the new SQL file and say so in your report.

## Shared schemas

Put a module's request and response schemas in `shared/src/<name>.ts`. No index to edit: `import { x } from "@scp/shared/<name>"` resolves to `shared/dist/<name>.js` through the package `exports` pattern, in the server (tsc, vitest, node) and in the web app (tsc, vite). The root `@scp/shared` still works. String unions for database columns are in `shared/src/model.ts`.

## Shared helpers (`server/src/lib/`)

Use these; do not write your own.

- `lib/html.ts`: `sanitizeArticleHtml(html)` is **required before storing any model or user HTML**. Run `resolveRelativeUrls(html, pageUrl)` before it on HTML from a web page, and `keepKnownImages(html, known)` after it on model output. Also `htmlToText`, `countWords(text, locale?)` (Intl.Segmenter, works for CJK, Thai, Arabic, Hebrew), `extractHeadings`, `extractLinks`, `extractImages`, `splitSections(html)` (keys: `intro`, then heading slug plus occurrence counter, stable when other sections change), `joinSections`, `replaceSection(html, key, sectionHtml)`.
- `lib/html-parse.ts`: `parsePage(html)`, `parseFragment(html)` and `parseXml(xml)` are **required for parsing any HTML or XML from outside** (never `cheerio.load` on the string). They build the same tree as cheerio, stop at `HTML_LIMITS` and then return null: treat that as an unreadable page. A returned page can go into `cheerio.load(doc)`. On a big tree use `walk`, `elementsNamed`, `removeNodes` and `textOf`, because cheerio's `.remove()` and its selectors on many top-level nodes take quadratic time.
- `lib/untrusted.ts`: `wrapUntrusted(label, text)` is **required for any external text in a prompt** (fetched pages, uploaded files, WordPress content, search data). Put `UNTRUSTED_CONTENT_RULES` in the system prompt of every such call.
- `lib/fetch.ts`: `fetchPublicUrl(url, opts)` is **required for any outbound fetch to a user- or model-supplied URL**. It blocks private, loopback, link-local, CGNAT, multicast, unspecified and metadata addresses, pins the connection to the checked address, follows at most 3 redirects and re-checks each, caps the size, and refuses non-text types. It throws `FetchError` with a `code`. The one exception is the user's own WordPress site, which can legitimately sit on a private network (see "WordPress connector"). Tests inject `resolver` and `request`.
- `lib/embeddings.ts`: `embeddingsAvailable(ctx, siteId)`, `upsertEmbeddings(ctx, siteId, items)`, `nearest(ctx, siteId, { subjectTypes, text | vector, k, minScore?, model? })`, `cosine(a, b)`. Vectors are stored in `embeddings.vector` (real[]), similarity is computed in the app. When embeddings are unavailable, features must degrade visibly (say so in the UI), not silently.
- `lib/events.ts`: `recordEvent(db, { siteId, type, subjectType?, subjectId?, actorUserId?, data? })` for the audit log. Never put secrets in `data`.
- `lib/media.ts`: `storeMedia(mediaDir, bytes)` (content-addressed `<sha256>.<ext>`, type detected from bytes), `resolveMediaPath` (refuses paths outside `MEDIA_DIR`), `mediaUrl(fileName)`. `GET /media/:file` serves stored files to signed-in users with `nosniff` and `Content-Security-Policy: default-src 'none'`. Store the file name in `images.storage_path`.
- `lib/connections.ts`: `getConnection` (decrypted secret, server side only), `describeConnection` (safe for APIs), `setConnection` (`secret: undefined` keeps, `null` removes), `setConnectionStatus`, `deleteConnection`. Secrets are encrypted with `crypto/secretbox.ts`.
- `lib/upload.ts`: `@fastify/multipart` is registered once in `app.ts` (10 MB per file, 20 files). Use `readUpload(req, { maxBytes? })`; it returns the first file as a Buffer plus the text fields that came before it. Send form fields before the file. Errors are `UploadError` (400 or 413).
- `lib/isolated.ts`: `runIsolated(import.meta.url, "exportName", args, { timeoutMs?, memoryMb? })` runs an exported function in its own process with a deadline and a memory limit. It is **required for parsing uploaded files with a library** (reports, .docx, SVG), because a hostile file can hold or crash the process that reads it. `IsolatedLimitError` means over a limit: answer with a readable 4xx error. Call `checkZipSize` (`lib/zip.ts`) inside it before opening an archive.
- `lib/roles.ts`: `roleUsable(ctx, siteId, role)` tells whether a model role can run, without a provider call.

## Site module

`modules/site`: settings key `site_profile` (schema `shared/src/site-profile.ts`), `getSiteProfile(db, siteId)` and `textDirection(language)` from `modules/site/profile.ts`. `outline_review` lives in the generic `outline_review` setting; `getSiteProfile` fills it in so the two never disagree. Routes: `GET/PUT /api/site/profile`, `GET/POST/PUT/DELETE /api/site/documents` (POST takes JSON or a multipart `.txt`, `.md` or `.docx` upload with fields `kind` and optional `title` before `file`; 500 KB text cap), `GET /api/site/setup-status`.

## Test helper

`server/test/app.ts` exports `createTestApp(opts?)`. It creates a migrated throwaway database, loads every module, builds the app with fake model adapters, and logs in an admin and an editor. Use it in `beforeAll`, and call `await t.cleanup()` in `afterAll`.

```ts
const t = await createTestApp(); // opts: { modules?, env?, providerKeys? }
const res = await t.request("admin", "POST", "/api/x", { a: 1 }); // "admin" | "editor" | "anon"
await t.inject("admin", {
  method: "POST",
  url,
  ...multipartBody({ kind: "other" }, { name: "file", filename: "a.txt", data: "x" }),
});
t.fake.anthropic.enqueue({ text: "..." }); // fake text model; t.fake.openai serves embeddings and images too
t.registerJobs();
await t.ctx.enqueue({ siteId: t.siteId, type, payload });
await t.runJobs(); // run jobs in-process
await t.syncSchedules(); // create schedules like the worker does
// also: t.db, t.siteId, t.ctx, t.config, t.admin.cookie, t.editor.cookie, t.mediaDir
```

`providerKeys: false` starts with no model usable. No test may call a real external API: inject fake adapters, `resolver`/`request` for `fetchPublicUrl`, and local mock servers.

## WordPress connector

`server/src/connectors/wordpress/` (client, SEO adapters, mock, README) and `server/src/modules/wordpress/` (connection, sync, push). Other modules use `getWordPressClient(ctx, siteId)` and `listSyncedPosts(db, siteId, { limit? })` from `modules/wordpress/service.ts`.

- Decision: the WordPress base URL is set by an admin and may be on localhost or a private network, so the connector does not use `fetchPublicUrl`. It accepts only http and https, rejects credentials in the URL, strips trailing slashes, does not follow redirects (credentials are never sent to a redirect target) and only downloads media from the connected origin. Only admins can set the URL.
- The connector never publishes. Posts are created as drafts. A refresh of a published post is stored as an autosave revision (fallback: a separate draft).
- Push starts at once unless something about the article is open: `before-push.ts` (`GET /api/articles/:id/before-push`) reports images without alt text by place, whether it is a refresh, and for a refresh what the live post has that the new version lacks (images, embeds, links) and whether it was modified since. Then `web/src/pages/draft/BeforePush.tsx` lists the points. They never stop a push.
- `site-check.ts` reads the newest synced post and robots.txt through `fetchPublicUrl` and reports technical facts (byline, Article markup, og:image, noindex, crawlers blocked). An admin starts it (`POST /api/wordpress/site-check`), and the first sync runs it once. The Site health page (`web/src/pages/site-health/`) shows it. The result is in the setting `site_check`; a result for another WordPress address is ignored. These are facts about pages, not writing rules, so they may live in code.
- Push idempotency uses a token in `articles.push_state` and an HTML comment marker in the post content. Details in `connectors/wordpress/README.md`.

## Front end

`web/` is React 19 with Vite, react-router (data router), TanStack Query, CSS Modules. No Tailwind, no CSS-in-JS. The CSP allows same-origin scripts, styles and fonts only, so: no inline `<style>` or `<script>`, no `style` prop in our code, no `dangerouslySetInnerHTML` for styles, no CDN fonts. Radix menus and popovers run with `modal={false}` (modal mode injects a `<style>` element). Dialogs use the native `<dialog>`. Positioning libraries set coordinates through the CSSOM, which the CSP allows.

- Layout: `src/styles/` (tokens, base, fonts), `src/ui/` (components, one per file with a `.module.css`), `src/shell/` (AppShell, Page, ErrorBoundary, NotFound, Logo, UserMenu), `src/app/` (router, nav), `src/auth/`, `src/api/` (see `src/api/README.md`), `src/hooks/`, `src/brand/`, `src/i18n/`, `src/pages/<name>/index.tsx`.
- Tokens: every colour, size, space, radius, z-index and duration is a custom property in `src/styles/tokens.css`; the naming scheme is at the top of that file. Never hard-code a colour. Colours use `light-dark()`, so any subtree can force a theme with `data-theme`. Run `node web/scripts/contrast.mjs` after changing colours.
- White-label: the brand kit sets the product name, `--brand-accent`, a light and a dark logo and a favicon (`brand/brand.ts`, `brand/useBrand.ts`, `shell/Logo.tsx`; server side in `modules/brand`). Hover, subtle, focus and text-on-accent colours are derived in CSS. Brand fonts are not supported: the `--brand-font-*` variables in `tokens.css` are unused hooks, and the font files are the bundled ones.
- Pages: each page folder has a default export and is lazy-loaded from `app/router.tsx`. Start every page with `<Page title actions>` from `shell/Page.tsx` (sets the h1 and document title; `layout="full"` for the editor). Use `<EmptyState>` for empty lists and `<PageSection>` for sections. Adding a page: create the folder, add a route, add a nav entry in `app/nav.ts` if needed.
- Style guide page (`pages/voice/`): the one place to edit how the site sounds. Tabs kept in `?tab=`: `voice` (voice notes, voice profile), `notes` (proposals, notes; the default when proposals wait), `examples` (pinned posts and pinned texts, one limit of three), `guidelines` (admins only). Panels stay mounted so typed text survives a tab change. The site profile and `writer_settings` are replaced whole by their APIs, so save them through `useSaveProfile` and `saveWriterSettings` (`pages/settings/`), which apply a patch to a fresh read.
- Draft side panel (`pages/draft/panel/`): four tabs (Review, Rewrite, Images, Details; the outline is a section of Details). Version history is a view of the panel opened from the top bar. Typed rewrite and comment input lives in `pages/draft/index.tsx` (`RewriteInput`), and the Images tab stays mounted once opened so that placing a generated image is not interrupted.
- Strings: every interface string is in `src/i18n/messages.ts` under a prefix per area (`ideas.`, `draft.`), used through `t(key, vars)`. Dates, numbers, durations and sizes go through the formatters in `i18n/t.ts`.
- Article content: wrap anything that shows article text, titles or keywords in `<ContentScope lang={site.language}>` (`prose` for article typography). It sets `lang` and `dir`. Use logical CSS properties everywhere (`margin-inline`, `padding-inline-start`, `inset-inline-end`).
- Status: `<StatusDot tone>` with a word, never colour alone. One primary button per view.
- Background jobs: never a bare spinner. `useTrackedJob(key)` plus `<JobProgress jobId title steps>` (pass the planned steps with labels; the server only reports steps once they start).
- AI is shown as a robot (`<Robot as state>`), and only where a model works. `web/src/ui/robotSteps.ts` is the one place that says which job steps are AI: add a new AI step there. The text next to the robot says AI too.
- Unsaved work: `useAutosave({ value, save })`, `<AutosaveStatus>`, and `useLeaveGuard({ when: autosave.dirty, onBeforeLeave: autosave.flush })` (render the element it returns). `hold` keeps changes without sending them, for example while a push runs. The draft page starts its editor only from text fetched after it opened, and watches pushes with `usePush` (`web/src/pages/draft/`).
- Errors: `useApiErrorToast()` for request failures; render errors are caught per page by the shell.
- Review: `/styleguide` (signed-in users) shows every token and component in both themes, with right-to-left samples.

## Notifications

`modules/notifications` (see its README). Raise an event with `notify(db, { siteId, kind, subjectType?, subjectId?, payload? })` from `modules/notifications/service.ts`. It stores an in-app row and one pending row per configured external channel (email over SMTP, outgoing signed webhook), then queues `notifications.send`. Rows that other modules insert directly into `notifications` with channel `in_app` are also picked up and fanned out by the sender (within 24 hours of creation). Channels are off until an admin configures them. In-app read state is per site: status `pending` is unread, `sent` is read. The app has no incoming webhook endpoints.

## Performance and learning

`modules/performance` syncs Google Search Console data (`connectors/search-console/`) into `search_metrics` and `search_queries`, finds declining posts and proposes refresh ideas. Every threshold is named in `modules/performance/constants.ts`. When the data does not support a conclusion, the app says "Not enough data" and names no winner: use `changeConfidence` for a change in clicks and `ArticleOutcome.comparable` for article groups. Write search rows only through `writeForProperty` (`stored-data.ts`), so two properties never mix. `modules/learning` turns editors' edits, rejected ideas and search results into proposals. Learning code never edits rules, notes or prompts directly: it creates a `playbook_proposals` row through `modules/playbook/store.ts` (or a style proposal through `modules/voice/style-guide.ts`), and an admin decides each change. The Search Console connector was only tested against its local mock.

## Writer and editor

Prompts hold no SEO rules or style advice: those are data (playbook, editorial guidelines, learned notes). Working methods do belong in prompts: how a role does its job, such as looking at the pages that rank now, working a change in so that no seam shows, or phrasing keywords the way people type them. The article writer is not a rule checker. Do not add coded checks, rule constants or regex policing of article text; improve the prompts or the data instead. The job is in `modules/articles/writer.ts` (steps Write, SEO, Images, Edit, Ready; four model calls at most), the calls and bookkeeping of the SEO step in `modules/articles/seo.ts`, prompts in `modules/articles/prompts.ts`, applying the editor's edits in `modules/articles/edits.ts`, measurements in `modules/articles/measure.ts`, section rewrites in `modules/articles/rewrite.ts`.

- Three documents steer the writer and the editor, and all are data: the SEO playbook (`playbook_rules`, seeded as version 1 from `server/src/seed/seo-playbook.json`, 24 rules with sources, an evidence level, a tier (`must`, `should` or `nice`), `acted_by` (writer, planner or publisher) and `person_input` (what only a person can supply; such a rule goes to the person when the brief has no notes), plus a `not_enforced` list), the editorial guidelines (setting `editorial_guidelines`, default from `server/src/seed/editorial-guidelines.json`) and the style guide (`modules/voice/style-guide.ts`: voice profile plus learned notes). Publisher rules are edited on the Playbook page like the others and listed on the Site health page: they go into no writer or editor prompt and no article report, and do not count toward `playbook_max_rules`. No writing rule belongs in code. To change what new installations start with, edit the seed files; to change a running site, use the app (the Playbook page, Settings, Writing, the Style guide page).
- Write: the writer (role `writing`) gets a thin brief (title, search phrases, intent, angle, length, the person's notes), the site and its audience, the style guide, the guidelines, up to three voice examples, site posts it may link and, for a refresh, the HTML of the existing post, whose images it may keep. It gets no playbook rules. It writes in one call, may search, and may add a free-text note to the editor.
- SEO: the SEO specialist (role `editor`) reads the draft against the writer rules except those of the categories `trust` and `sourcing` (`routeRules`, by the rule's `category`, never by key), may search, and returns an assessment, up to six requests and what only the person can add. If there are requests, the writer (role `writing`) answers once with exact-match edits and an answer per request (done, adapted, declined). A request names every rule it serves (`rule_keys`), and a rule counts as met once all requests naming it are in the text. The text is saved as an `ai_seo` version, and requests, answers and edits that could not be applied go to `editorial_report.seo`. The specialist's answer is stored before the writer is asked, so a retry does not pay twice. A failing call, no editor model or no rules for it leaves a warning in the report and the article goes on.
- Edit: the AI editor (role `editor`, default in `llm/defaults.ts`) reads once, in one call, with the draft, the pages it cites, links that did not load, the measurements, what the SEO step changed and why, and the trust, sourcing and planner rules of all tiers. It may search. It checks the title's promise, risky claims, the rules and the voice, and returns edits that code applies by exact match in one pass. An edit whose text is not found exactly once, or that would leave less than half the words, becomes a note. Nothing loops and the editor sends nothing back to the writer. With `editor_edits` off every edit becomes a note. It also reports claims (supported, contradicted, not found), rules missed or not applicable, and `needs_person` for what edits cannot repair. No rule score is computed. A failing editor does not fail the article.
- The person can mark an open point of the editor (`editorial_report.blocking`) as handled and reopen it: `PATCH /api/articles/:id/blocking`, in the statuses where the text is editable. A point is named by its place plus its content and the report's `generated_at`, under a row lock; a mismatch is 409 `point_changed`. Only that point's `status` changes. Counts include open points only. A new writer run replaces the report.
- A failed article that has text can go to review as it is: `POST /api/articles/:id/continue`. It refuses without a current version or while a write or rewrite job is queued or running, clears `editorial_report.error` and records `article.continued`. The push checks are unchanged.
- Code decides only facts and technical contracts. Measurements (counts, link lists, keyword placement, images without alt text) are facts shown to the editor and the person, never a pass or fail. Technical contracts: allowed HTML and sanitising, link loading checks (a link to a page that does not exist is removed unless `editor_edits` is off), untrusted-content wrapping, search and spending limits. Push refuses only for technical reasons (no content, stale version, WordPress not connected; `modules/wordpress/gate.ts`).
- Settings added for this: `editorial_guidelines`, `playbook_not_enforced`, `research_watch_list`, `playbook_max_rules` (default 30), and inside `writer_settings`: `default_words` (150 to 8000, default 1000; the target length of an article whose idea sets none, see `startingWords` in `modules/articles/service.ts`; a refresh keeps a longer post's own length), `auto_generate_images`, `editor_edits` (default on; a stored `editor_rounds: 0` reads as off), `searches_per_article` (the writer's searches, 0 to 20, default 3), `seo_searches_per_article` (the SEO specialist's, 0 to 20, default 2), `search_cap_per_article` (0 to 50, default 10, all three together; the editor gets up to 3 of what is left), `exemplar_post_ids`. The `outline_review` profile field is no longer used by the writer. Defaults come from the seed files. Web search in a structured call asks for JSON in the prompt (the providers do not combine search with a strict JSON format); the client parses and repairs once.
- Rule health (`modules/learning/health.ts`) counts, per writer rule, the articles where the SEO specialist or the editor found it met or missed. Length bands (`modules/performance/length-bands.ts`) are the site's own terciles. Evidence level `site_data` marks findings from the site's own performance data.
- The writer, specialist and editor system prompts are marked cacheable (`cacheableSystem`); cache write tokens are stored in `llm_calls.cache_write_tokens`.
- Migrations 0007 to 0009 belong to the first redesign (style guide tables, removal of the old per-article report and the per-rule check columns, cache write tokens). 0010 adds `playbook_rules.acted_by` (existing rows read as writer; no data migration), 0011 adds `reference_texts`, 0012 adds `llm_calls.step` and `playbook_rules.person_input`, 0013 adds `playbook_rules.tier` (existing rows become should) and clamps a stored `editor_rounds` above 2 to 2. 0014 adds `playbook_versions.change_summary` and `playbook_proposals.run_report` and deletes the replaced `research_questions` setting. 0015 deletes a stored `research_brief` whose areas are plain text (areas became `{name, categories}`). 0016 adds the `watched_pages` table, deletes the `research_brief`, `research_budget`, `playbook_research_apply` and `research_primary_hosts` settings and removes the `playbook_updated` notification kind from stored settings and webhooks. 0017 adds the `source_suggestions` table.

- Two flows have one implementation each. "New article" (`pages/ideas/NewArticleDialog.tsx`, on Ideas and Drafts) saves an idea or writes at once; `POST /api/articles` refuses a keyword a post already ranks for unless `allow_overlap` is sent. "Refresh this article" (`pages/published/RefreshDialog.tsx`, `modules/articles/refresh.ts`) keeps one open refresh draft per post and takes over an open refresh idea. Title, length and notes limits are in `shared/src/articles.ts`.

## Playbook research

`modules/playbook/research.ts` (job `playbook.research`) reads the sources of the setting `research_watch_list` (default `server/src/seed/watch-list.json`) and proposes changes. This job does not search the web. `pages.ts` loads and compares pages and feeds and checks quotes, in plain code. An unchanged page means no model call. A new or changed page gets one `research` call. One `fast` call picks the feed items to read. `plan.ts` turns the answers into changes: every proposal and every supported check needs a quote that code finds on the page, hand-edited and `site_data` rules are protected, a `geo` source cannot change a `documented` or `must` rule, and a writer or planner addition beyond `playbook_max_rules` becomes a suggestion in the run report. The result is one proposal that a person decides. Both roles must be configured. What was read of each source is kept in `watched_pages`. Sizes are in `RESEARCH_LIMITS` and `PAGE_LIMITS`, prompts in `prompts.ts`. Do not add SEO advice to the code: sources and rules are data. Store helpers: `recordResearchRun`, `researchChanges`, `listWatchedPages`, `restoreVersion`. Shared shapes: `watchListSchema`, `maxRulesSchema`, `researchRunReportSchema`, `researchStateSchema` in `shared/src/playbook.ts`. Details in `docs/architecture.md`, "Learning loops".

`modules/playbook/sources.ts` (job `playbook.sources`, every 30 days) keeps the list itself current: one `research` call with web search (`generateObject` with `webSearch`) suggests sources to add and remove, code checks each one (`checkSuggestions`), and an admin accepts or rejects it. The app never changes the list itself. Only this job needs a provider with web search, so keep `webSearch` out of `ROLE_CAPABILITIES.research`; `sourceSearchNotConfigured` checks it. `official` is kept only when the host is that of an official page on the list, because official sources can back a must rule. Suggestions are in `source_suggestions`; rejected rows stay, so they are not suggested again.

## Backup and restore

State is the Postgres database and the `media` volume. Run these on the host, in the folder with `docker-compose.yml`:

```
scripts/backup.sh [folder]            # default ./backups; writes scp-backup-<time>.tar
scripts/restore.sh <file.tar> --yes   # replaces the database and the media volume
```

- Backup needs the `db` container running. The app can keep running. The file holds `db.dump` (pg_dump custom format), `media.tar` and `manifest.json` (app version, migration count and hash, sizes, SHA-256 of each part).
- Restore checks the checksums and refuses a backup that has more migrations than the app image. Without `--yes` it only prints what it would overwrite. With `--yes` it stops `app` and `worker`, drops and recreates the database, restores it, empties and refills the media volume, starts `app` and `worker` and waits until the app is healthy. Login sessions in the backup are removed before the swap.
- API keys and connection secrets inside the backup are encrypted with `APP_SECRET`. A restore needs the same `APP_SECRET` in `.env`, or those secrets cannot be read and must be entered again. The backup also holds all your content, so keep the file private. `backups/` is in `.gitignore` and `.dockerignore`.
- Neither script prints secrets. Back up before you update the app and keep copies off the machine.

## Developing the interface

Front-end work needs a running app with data in it and a login, without paid model calls and without the real `.env`. One command does it:

```
scripts/dev-ui.sh [port] [--rtl] [--fresh] [--print-only]
```

- It uses the dev Postgres from "Commands" (start it first). It creates the database `scp_dev_<port>` (default port 4000), fills it with sample data, builds shared, web and server when their sources are newer than the build, then runs the server and the worker from the built output in the foreground. Ctrl+C stops both.
- It does not read `.env`. It starts the app with a clean environment: a fresh `APP_SECRET` and `ADMIN_PASSWORD` for this run, `APP_BASE_URL=http://localhost:<port>`, `NODE_ENV=development`, a temporary media folder, and no model provider keys. Model-backed actions therefore report that no model is set up.
- It prints the logins for this run: `admin` and `editor`, each with a generated password. These credentials are throwaway and local. They only work on that local database and change on every start.
- `--fresh` drops and recreates the database before seeding. Without it, an existing database is reused and its data is kept. `--rtl` seeds a Hebrew site (right-to-left) with Hebrew titles and one Hebrew article. `--print-only` prints the environment it would use and exits.
- The build is incremental by file time only. If a build fails because another module is half written, fix or wait, then run the script again.

The sample data comes from `server/scripts/dev-seed.ts`, which you can also run alone: `DATABASE_URL=... MEDIA_DIR=... npx tsx server/scripts/dev-seed.ts [--rtl]`. It refuses any database whose name does not start with `scp_dev`, and it does nothing on a database it already seeded. The content is invented (home coffee brewing, a made-up site at `brewnotes.example`) and is fixture data only. It covers every state the interface shows: ideas open, rejected and accepted; articles queued, working with a running job, in outline review, in review (with versions, comments and suggestions), failed, pushed and archived; images, signals and topic clusters, playbook versions and proposals, 90 days of search metrics, jobs in every status, schedules, model calls and a usage limit, notifications and events. When you add a table or a state the interface must render, add it to the seed.
