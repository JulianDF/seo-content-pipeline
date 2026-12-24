# Architecture

This page describes how the pieces fit together. Paths are relative to the repository root.

## Processes and storage

Docker Compose starts three services and uses two volumes.

| Part            | What it is                                                                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`           | Node 22 process (`server/src/main.ts`). Serves the API under `/api`, the built web app, and stored media under `/media`. Runs migrations at start, creates the admin user from the environment, and creates schedules. |
| `worker`        | Same image, started with `node dist/worker.js` (`server/src/worker.ts`). Claims background jobs from Postgres and runs them. It also creates schedules and enqueues due ones.                                          |
| `db`            | Postgres 17. All state except media files.                                                                                                                                                                             |
| `pgdata` volume | The Postgres data directory.                                                                                                                                                                                           |
| `media` volume  | Image files, mounted at `/data/media` in `app` and `worker`. Files are named by their SHA-256 hash and extension. Brand logos are in a `brand` subfolder.                                                              |

The web front end (`web/`, React and Vite) is built into `web/dist` and served by the `app` process. There is no separate front end server in production.

## Job engine

Long work runs as jobs, not inside web requests. A job is a row in the `jobs` table with a type, a JSON payload, a status (`queued`, `running`, `succeeded`, `failed`, `cancelled`), attempt counters and a list of steps.

- The worker claims the oldest due job with `FOR UPDATE SKIP LOCKED`, so several workers or slots never take the same job. `WORKER_CONCURRENCY` sets the slots.
- A running job sends a heartbeat every 10 seconds. If three intervals pass without one, the job is treated as crashed and returned to the queue.
- A handler reports named steps. Each step stores a JSON result (at most 256 KB), so the interface can show progress.
- A failed job that may be retried waits 30 seconds, then 2 minutes, then 8 minutes, up to one hour, with some random jitter. It stops at its attempt limit (3 by default). A permanent error stops it at once.
- Callers can pass `dedupe` to avoid queuing a second job of the same type and subject while one is queued or running.
- Jobs can be cancelled and retried from the interface. An editor may do this only for job types that an editor can start (`EDITOR_JOB_TYPES` in `shared/src/auth.ts`), an admin for all. Both write an event (`job.cancel_requested`, `job.retried`). A retry is refused with `already_running` while another job of the same type and subject is queued or running, image generation keeps its limit of 3 active jobs, and the checks of the start route apply again: the monthly limit for paid work, and no new description for an image while a push uses it.
- On shutdown the worker aborts running jobs and gives them back to the queue.
- The scheduler (`server/src/scheduler/scheduler.ts`) checks every 30 seconds for due schedules and enqueues their jobs. Marking a schedule as run and adding its job happen in one transaction, so a failure loses no run: that schedule is tried again after a minute and the others go on.
- An article and its write job are stored together, also when an idea is accepted or a post is refreshed. An article that is waiting or being written without a job for 10 minutes is marked as failed, so it can be tried again.
- Once a day the worker cleans up old jobs (`server/src/jobs/retention.ts`). Succeeded and cancelled jobs are deleted after 90 days, failed ones after 180. The newest 50 of each type and result, the last one of each subject, and the last job of every article and schedule always stay. Step results over 4 KB are dropped from jobs that succeeded more than 30 days ago. `llm_calls` and `events` are kept, so the spending history does not change.

## Module system

Features live in `server/src/modules/<name>/index.ts`. The loader (`modules/loader.ts`) imports every folder at startup, in both the app and the worker, and checks its shape with zod. A module can export:

- `registerRoutes(app, ctx)` to add HTTP routes. Routes use `ctx.guards.requireUser` or `requireAdmin`.
- `registerJobs(ctx)` to register job handlers. Handlers are used only in the worker.
- `schedules`, a list of `{ key, jobType, intervalSeconds, enabledByDefault }`.

Current modules: `articles`, `brand`, `ideas`, `images`, `learning`, `notifications`, `performance`, `playbook`, `schedules`, `signals`, `site`, `voice`, `wordpress`. Shared helpers are in `server/src/lib/` (HTML sanitizing, untrusted-text wrapping, guarded fetch, embeddings, media storage, uploads, connection secrets, audit events).

## Model layer

`server/src/llm/` is the only place that knows provider names and model ids.

- Callers ask for a role (`writing`, `editor`, `review`, `fast`, `research`, `vision`, `embeddings`, `image`), never for a model.
- `roles.ts` resolves a role to a provider, a model and a key. A row in Settings wins. Without a row, the first provider (Anthropic, then OpenAI, then Google) that has a key and a default model for the role is used. Defaults are in `llm/defaults.ts`.
- Each text role has a thinking effort (low, medium or high) stored in `model_roles.effort`, with defaults per role in `shared/src/index.ts`. The Anthropic adapter sends it as `output_config.effort` and adds a thinking allowance to `max_tokens`. `llm_calls.thinking_tokens` holds the thinking share of the output tokens when the provider reports it.
- Adapters in `llm/providers/` wrap the Anthropic, OpenAI and Google SDKs behind one interface: text, structured output (checked with zod), web search, embeddings and images. A fake adapter serves tests and the offline evaluation.
- Every call is written to `llm_calls` with its role, model, token counts, linked job and cost. Cost is computed only from prices stored in Settings (no default prices); calls to a model without a price have no cost, and the usage routes name such models in `unpriced_models` and `cost_note`. Each call also records its job step (`step`).
- A call that was sent but failed, timed out or was cut off is recorded too. When the provider did not report its usage, the layer records a careful estimate (the size of the prompt and the full output limit) and the row's error text ends with "(estimated usage)". A refusal that providers do not charge for (rate limit, overload, invalid request) costs nothing. The layer resends a failed request itself, at most twice and never after a timeout, and records every attempt that may be billed.
- Before each call, and before each resend, the layer checks the monthly spending limit and refuses the call at the limit. Routes that start paid work check it as well (`llm/limit-guard.ts`), so the person sees it at once.
- An answer that is cut off by its output limit is asked for once more with twice the limit. If that is cut off too, the step fails for good instead of paying for the same failure again. This applies to the SEO, editing, rewrite planning and idea calls.

## Data model

All tables except `users` and `sessions` have a `site_id`. The app creates one site. Schema: `server/src/db/schema.ts`. Migrations: `server/drizzle/`.

Platform

| Table                  | Purpose                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------- |
| `sites`                | The site this installation serves                                                  |
| `users`                | Accounts with role admin or editor                                                 |
| `sessions`             | Login sessions, keyed by the hash of the cookie token                              |
| `settings`             | Key-value settings as JSON (site profile, pricing, usage limit, brand, and others) |
| `provider_credentials` | Encrypted provider API keys saved in Settings                                      |
| `model_roles`          | Provider and model chosen for each role                                            |
| `connections`          | WordPress, Search Console, SMTP and webhook configuration, with encrypted secrets  |
| `jobs`                 | The job queue and its history                                                      |
| `schedules`            | Recurring jobs with interval, enabled flag and next run                            |
| `events`               | Audit log and internal events                                                      |
| `llm_calls`            | One row per model call, for usage and cost                                         |
| `documents`            | Brand brief, voice profile and other uploaded or typed text                        |
| `notifications`        | In-app, email and webhook notifications and their delivery state                   |

Audience and ideas

| Table            | Purpose                                                      |
| ---------------- | ------------------------------------------------------------ |
| `signal_sources` | An imported audience file with its column mapping and weight |
| `signal_rows`    | Terms from a source, with kind, weight and volume            |
| `topic_clusters` | Groups of terms with a name, summary and score               |
| `embeddings`     | Stored vectors for terms, ideas and posts                    |
| `ideas`          | Proposed articles, with evidence, score and status           |

Site content

| Table      | Purpose                     |
| ---------- | --------------------------- |
| `wp_posts` | Posts synced from WordPress |

Writing

| Table              | Purpose                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `articles`         | An article being written, with status, meta fields, editorial report and push state        |
| `article_versions` | Every saved version of the HTML, with its source (AI draft, revision, rewrite, human edit) |
| `article_comments` | Editor comments anchored to a section                                                      |
| `suggestions`      | Proposed rewrites of a section, to accept or reject                                        |
| `images`           | The image library with descriptions and alt text                                           |
| `article_images`   | Which image fills which slot in an article                                                 |

Playbook and learning

| Table                | Purpose                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `playbook_rules`     | The rules, with category, when they apply and when to set them aside, sources and evidence |
| `playbook_versions`  | A numbered snapshot each time rules change, with a change summary (from 0014)              |
| `playbook_proposals` | A batch of changes from research, edits or search results, with a research run report      |
| `playbook_changes`   | One proposed change with before, after, rationale and evidence                             |
| `watched_pages`      | What research last read of each watched source (from 0016)                                 |

Style guide

| Table             | Purpose                                            |
| ----------------- | -------------------------------------------------- |
| `style_notes`     | Short learned style notes, with origin and status  |
| `style_proposals` | Proposed changes to the notes, to accept or reject |

Performance

| Table            | Purpose                                                |
| ---------------- | ------------------------------------------------------ |
| `search_metrics` | Clicks, impressions, CTR and position per page and day |
| `search_queries` | Top queries per page for a 28-day window               |
| `experiments`    | Named groupings used to compare articles               |

## The writer job

`article.write` runs these steps (`server/src/modules/articles/writer.ts`): Write, SEO, Images, Edit, Ready. That is three model calls per article (writer, SEO specialist, editor), a fourth when the specialist asks the writer for changes, plus an optional image generation. Each model call records its job step in `llm_calls.step`. Nothing loops and nothing in the job is a coded editorial gate. The writer, the SEO specialist and the editor are models that judge; code supplies measurements and enforces technical contracts.

The three documents (all data, none written in code):

- SEO playbook: rules in `playbook_rules`, versioned in `playbook_versions`. Version 1 is loaded from `server/src/seed/seo-playbook.json` the first time a site uses the playbook (24 rules, each with sources, an evidence level: documented, study, practitioner consensus, contested, or site data, a tier: must, should or nice, and who acts on it, `acted_by`: the writer, the planner, or the publisher, meaning the person who publishes). The tier says how much a rule matters: must where breaking the rule risks a penalty or demotion or the rule has a significant, well-evidenced effect, should where following it may improve standing, nice for marginal, contested or untested advice (see `docs/seo-playbook-tiers.md`). Rules stored before tiers existed read as should. The same file has a list of beliefs the research found unsupported, which is the default of the setting `playbook_not_enforced`. After version 1, the rules change through proposals that an admin accepts (from the research job, rule health and search performance), by an admin editing a rule, or by restoring an earlier version.
- Editorial guidelines: the setting `editorial_guidelines` (free text). Its default is `server/src/seed/editorial-guidelines.json`. It is edited on the Style guide page, as are the voice notes, voice profile, style notes and voice examples.
- Style guide: the voice profile and its attributes, the owner's voice notes and the brand brief, plus learned notes in `style_notes`. Notes change through accepted proposals in `style_proposals`. Reference texts (`reference_texts`, routes under `/api/voice/references`) are examples of voice a person adds by hand: pasted, or fetched once from a public URL and kept as text.

Voice examples: the writer gets up to three texts that show the voice, chosen in this order: pinned examples (posts pinned in `writer_settings.exemplar_post_ids` and pinned reference texts, up to three in all); else up to three articles pushed from this app, those a person edited first, topped up with synced posts closest in meaning (or the most recent). Posts of at least 300 words come first; shorter ones down to 80 words fill the remaining places. With none, the report says so and the writer relies on the voice profile, brand brief and style guide. Reference texts are wrapped as outside text and the writer is told to take only their voice. Each text is cut to about 500 words. The report lists the examples used (`exemplars`).

Length: every new article has a target length in `attributes.target_word_count`. It is the idea's own length, else `writer_settings.default_words` (default 1000), or for a refresh the post's own word count to the nearest 50 when that is longer (at most 8000). A person can ask for 150 to 8,000 words everywhere a length is typed (`TARGET_WORDS_MIN`, `TARGET_WORDS_MAX`), with titles of at least 3 characters. "Write this" on the Ideas page opens a window with this length and the notes for the writer, and saves both to the idea before writing starts.

An article of one's own: "New article" (Ideas and Drafts) either saves an idea (`POST /api/ideas`) or writes at once (`POST /api/articles` with title, keyword, length, language and notes). Writing at once answers 409 `keyword_ranks` when a post already ranks for the keyword, unless `allow_overlap` is sent, and 409 `writing_not_configured` without a usable writing model.

Images in model output: the writer, its revision and the editor may keep the images of the existing post of a refresh, and a rewrite may keep those of the article. Code removes every other `img` a model returns (`keepKnownImages`). Embeds are not kept.

Refresh: "Refresh this article" (pushed draft and Published page) reads `GET` and starts with `POST` on `/api/articles/:id/refresh` or `/api/posts/:wpPostId/refresh` (`modules/articles/refresh.ts`). One refresh draft per post. From a pushed article the draft starts with a copy of its text; from a post the writer imports the published HTML (paragraphs of plain text when no HTML is stored). The sync resolves relative link and image addresses against the post's URL before it cleans the HTML; links to an anchor on the same page are dropped. An open refresh idea for the post is used and marked accepted. The post must be synced and published. The playbook has no length rule.

Steps:

- Write: one call to the writing role. The system prompt holds a short framing (staff writer; written from its own knowledge, the notes and the site's experience; nothing demonstrably wrong; no URL from memory), the site, its voice requirements, editorial guidelines and style guide, and the output contract. The request holds the voice examples, the brief (title, search phrases, intent, angle, target length, the person's notes), for a refresh the cleaned HTML of the published post (complete up to 12,000 words, then cut between top-level blocks), and site posts it may link. It holds no playbook rules. With search, the writer looks at the pages that rank for the target phrase and checks facts that change over time, not to collect sources to quote. It returns HTML, meta title, meta description, slug, excerpt, an optional sources list (`sources_list`, rendered by the app as the last h2 section) and an optional `note` to the editor. It keeps the brief's title; a refresh keeps the published slug. The report lists publisher rules, and writer rules with a `person_input` text when the brief has no notes, for the person (`person_rules`). Text cut off by the output limit is retried once with a higher cap. A draft far shorter than expected is treated as broken and not saved.
- SEO (`seo.ts`): one call to the `editor` role as the SEO specialist. It gets the brief and notes, the guidance, the draft by section and the writer rules of all tiers, except those of the categories `trust` and `sourcing`, which the editor checks. With search it first looks at what ranks for the target phrase. It returns an assessment, up to six requests (place, problem, what the change should achieve, the rules it serves), what only the site's owner can add, and the rules missed or not applicable. If there are requests, one call to the `writing` role gets the writer's material again, the article and the requests, and returns `edits`, `meta_edits` and an answer per request (done, adapted or declined, with a note). Code applies the edits like the editor's. A changed text is saved as an `ai_seo` version ("SEO changes"). The report's `seo` holds the assessment, each request with its answer, the number of edits applied and the ones that were not. A rule named by requests counts as met when all of them are in the text, and otherwise as missed. A missed rule that no request names stays missed. The specialist's answer is stored before the writer is asked, so a retry repeats only the call that failed. A call that fails for good, no editor model, or no rules for the specialist leaves a warning in the report and the job goes on.
- Images: picks fitting images from the library: a featured image for the title and angle, and up to two inline images matched to h2 headings. If no featured image fits and automatic generation is on and the image role is usable, it generates one as a proposal that a person accepts.
- Edit: one call to the `editor` role (default in `llm/defaults.ts`). Code first loads the outside pages the draft cites (at most 25). The editor gets the brief and notes, the trust and sourcing rules and the planner rules of all tiers, what the SEO step changed and why, the guidance, the `playbook_not_enforced` list, the site's own posts the writer saw, excerpts of up to 8 cited pages, the links that did not load, the writer's note, the measurements and the article by section. It asks whether the article delivers its title, whether risky claims are right, whether rules are missed (a rule set aside for a good reason is not) and whether it reads like a person wrote it for a reader. It returns a summary, `edits`, `meta_edits`, `claims` (up to 20 kept), `notes_for_person`, `rules_missed`, `rules_not_applicable` and `needs_person`.
- Applying edits (`edits.ts`): a program applies them in order where `find` occurs exactly once in its section (an empty `find` replaces the section). An edit that cannot be matched, or would leave less than half the draft's words, becomes a note. A changed text is saved as an `ai_revision` version. With `editor_edits` off every edit becomes a note. A claim marked supported with no page and no person's note is stored as not found. A rule is assessed as missed when the editor says so or an edit for it was not applied; no score is computed. Then links to pages that do not exist (404, 410, unknown host, invalid URL) are removed, unless `editor_edits` is off; other failures are listed in `broken_links`.
- Ready: the article moves to `review` and a `draft_ready` notification is raised. The report's `verdict` is `approve` (nothing changed), `revised` (edits applied), `needs_person` (a problem edits cannot repair) or `not_reviewed` (no editor model, or it failed; the report carries a warning and the job goes on). Reports from older versions are read into this shape by `readReport` in `modules/articles/service.ts`.

Search: `writer_settings.searches_per_article` (default 3) is the writer's allowance, `seo_searches_per_article` (default 2) the SEO specialist's, `search_cap_per_article` (default 10) covers writer, specialist and editor, and the editor gets up to 3 of what is left. A role searches only when its provider has hosted web search. `searches.calls` in the report lists each call that could search.

Measurements (`modules/articles/measure.ts`) are computed by code from the stored text and shown as facts to the editor and in the draft editor's review panel: words against the target, title, meta title, meta description and excerpt characters, slug, headings, paragraphs and the longest paragraph, keyword placement, outside links in the body and internal links by host, links in the sources list counted apart, requested links, planned sections that are missing (only for articles with a stored plan from older versions), image count and images without alt text, and links that could not be loaded. They do not pass or fail anything.

What code enforces: allowed HTML (`sanitizeArticleHtml`), link loading checks (a link to a page that does not exist is removed or listed), untrusted-text wrapping, the search cap and the monthly spending limit.

The system prompts of the writer, the SEO specialist and the editor, which change only with the site's settings, are marked cacheable. The adapters that support explicit caching use it. Cache write tokens are stored in `llm_calls.cache_write_tokens`.

Push is a separate job. `POST /api/articles/:id/push` (job `wordpress.push`) refuses only for technical reasons (`server/src/modules/wordpress/gate.ts`): the article has no content (`no_content`), the base revision is not the current one (`stale_version`), or WordPress is not connected (`not_connected`). The editor's verdict, open comments and missing alt text are shown to the person, who decides.

The click approves one state of the article: its revision, version and featured image are stored in the job. While the push is queued or running, changes to the text, details, images and status are refused with `push_running` (`modules/articles/edit-lock.ts`). If the state differs when an attempt starts or finishes, the job fails with `changed_since_push` and the article is not marked as pushed. Pushing again updates the same WordPress draft, unless a person edited it in WordPress: then that draft is left as it is and a new one is created, with a warning.

When the WordPress address changes, `modules/wordpress/site-change.ts` compares stored posts with the new address. The same site after a move keeps all stored ids. For another site the synced posts and all WordPress ids are forgotten, and open refresh ideas are archived. Both queue a full sync. Details are in `server/src/connectors/wordpress/README.md`.

Before the push, the app asks `GET /api/articles/:id/before-push` (`before-push.ts`) what is open for the article: images without alt text (featured, in sections, in the text) and whether it refreshes a published post. For a refresh it also reads the live post from WordPress (one try, 5 seconds) and reports how many images, embeds and links it has that the new version lacks, and whether it was modified after the refresh was created. Images are compared by file name without the size suffix, links by address. If the live post cannot be read, `live_post` is null and the dialog says that it could not be compared. When nothing is open the push starts at once; otherwise a dialog lists the points and the person can still push.

The site check (`site-check.ts`) loads the newest synced post and robots.txt through `fetchPublicUrl` and reports each point as in order, missing or not possible to tell: a byline, Article JSON-LD (headline, author name, dates, image), og:image, noindex (page and response header), and whether robots.txt lets Googlebot, Bingbot and OAI-SearchBot load the post. It runs once after the first sync and then when an admin starts it (`POST /api/wordpress/site-check`). The result is stored in the setting `site_check`. It is a heuristic reading of the HTML the server sends: content added by scripts is not seen, and a site on a private network cannot be checked. The Site health page (`web/src/pages/site-health/`) shows it, with the playbook rules whose `acted_by` is `publisher`.

## Learning loops

Every loop produces proposals, and a person decides each proposal in the Playbook page (admins only). Thresholds below are the values in the source.

Research (`playbook.research`, every 14 days; `server/src/modules/playbook/research.ts`)

- Sources. The setting `research_watch_list` (default `server/src/seed/watch-list.json`) lists pages and feeds, each with a title, an authority (`official` or `geo`) and the rule categories it informs. The seed has 25: 19 official pages, 2 official feeds and 4 GEO feeds. This job does not search the web. Pages are fetched by `pages.ts`.
- Pages (`page:1`, ...). The main text of a page is compared with the text of the last run in plain code. Labels, menu entries, date lines and a change of order do not count. An unchanged page means no model call. A page read for the first time, or a changed one, gets one call (role `research`, structured output). The call gets the whole page or the changed passages, the rules in the source's categories and those that cite it in full, the titles of the other rules, the changes waiting or rejected, and the unsupported beliefs. Only the first 40,000 characters of a page are read, and the report says so.
- Feeds (`feed:1`, ..., `pick`, `item:1`, ...). New items are those not seen before and at most 60 days old: up to 10 on the first run and 25 later. One call (role `fast`) picks up to 3 per feed, and each picked item is read like a new page.
- Quotes. Every proposal and every supported check needs a quote that code finds on the page. Only white space, quote marks and dashes may differ. Others are listed in `dropped`. Checks are stored on the rules (`evidence.page_checks`) without a decision. An unsupported check changes no rule text.
- Limits on changes (`plan.ts`). Rules a person created or edited by hand (`handEditedKeys` in `store.ts`) and `site_data` rules are not changed or retired. A `geo` source cannot change or retire a `documented` or `must` rule, and cannot make a rule `documented`. A `must` needs the level `documented`, otherwise it is kept at should. A rule with a change that waits is not changed again. Findings about these rules are listed as `suggestions`. So is a new writer or planner rule beyond `playbook_max_rules` (default 30) that replaces none; publisher rules do not count toward the limit.
- Rejections. A change a person rejected is not proposed again unless the source has new text for it.
- Result (`save`). The changes are stored as one research proposal that a person decides, and a `playbook_proposal_pending` notification is raised. Research never applies a change itself. Earlier proposals that wait stay open. With no changes there is no proposal. The text read is kept in `watched_pages`.
- Failures. A source that cannot be loaded, or whose answer cannot be used, is marked failed and tried again in the next run. The job fails when no source could be read. Both the `research` and the `fast` role must be configured, otherwise the route answers 409 and a scheduled job fails.
- Report. The run report (`researchRunReportSchema`) stores each source with its status, and the checks, proposed changes, suggestions and dropped answers. Proposals show it, and so does the Versions tab under "What changed". `GET /api/playbook/research` returns the watch list with its state and the last report.
- Every version from 0014 on stores `change_summary` (added, changed with field names, `refreshed` for rules where only sources or evidence changed, retired, rules per tier, the restored version, and the research run report). Proposals store `run_report`. `POST /api/playbook/versions/:number/restore` (admin) restores a version's rules as a new version through a manual proposal approved at once; it answers 409 `already_current` when nothing differs.

Sources of the watch list (`playbook.sources`, every 30 days; `server/src/modules/playbook/sources.ts`)

- Search (`search`). One call (role `research`, up to 8 web searches) gets the list with the state of each source, the suggestions that wait and those a person rejected. It suggests up to 5 sources to add and 5 to remove, each with a reason.
- Checks (`check`), in plain code. An addition must not be on the list, waiting or rejected before, and it must load and have readable text or feed items. It stays `official` only when its host is that of an official page on the list. Otherwise it becomes `geo` and the reason says so. A removal must be on the list. What is dropped is listed with the reason in the run report.
- Result (`save`). Suggestions are stored in `source_suggestions` and a `source_suggestions_pending` notification is raised when there are new ones. An admin accepts or rejects each one on the Playbook page, Sources tab. Accepting changes the setting `research_watch_list`. The list keeps 1 to 60 sources.
- Routes. `POST /api/playbook/sources` starts a run and `POST /api/playbook/sources/:id/decide` takes `{ "accept": true }` or `false` (both admin). `GET /api/playbook/research` returns the waiting suggestions and the last report.
- Failures. Without a `research` model whose provider has web search the route answers 409 and a scheduled job fails. Playbook research does not need web search.

Editors' edits (`learning.collect` hourly, `learning.propose` weekly)

- For each pushed or archived article, one model call (review role) compares the last AI version before a person changed anything with the final one, with the comments, rewrite instructions and the editor's open comments. If under 2 percent of words changed and there are no comments or instructions, no model call is made.
- Patterns are counted over a 90-day window. A pattern about drafts needs observations from at least 3 different articles. A pattern about ideas needs at least 5 rejected ideas. Fewer than 10 supporting cases is marked as a small sample in the rationale.
- A run proposes at most 8 changes. Changes that a person rejected before are not proposed again with the same evidence.
- Patterns about how the text was written become proposals to the style guide notes (`style_proposals`), not playbook rules. Patterns about SEO advice become playbook proposals. A person accepts each one.
- Idea rejections can also produce short guidance notes for idea generation. These are not playbook rules. A person accepts each note.
- `learning.health` (daily) computes rule health from the rule assessment by the SEO specialist and the AI editor in the stored editorial reports of the last 90 days: for each writer rule, with its tier, the number of articles where it applied, and in how many it was met or missed. A rule is marked "often missed" when it was missed in at least 3 articles and in at least half of the articles where it applied. This leads at most to a proposal to revise the rule (narrow it or retire it), which a person decides. The research job gives a tier to every rule it writes.

Search results (`performance.propose_refreshes` weekly, `learning.performance` every 30 days)

- A post is declining when clicks fall by at least 30 percent and at least 20 clicks against the previous period, and also against what the site's other posts did in the same time, and the post is at least 90 days old. A drop of the whole site therefore flags no single post. When the other posts had fewer than 100 clicks there is no site trend, and the idea says so. The refresh targets the query that lost the most clicks, including one that is not reported any more. Up to 5 refresh ideas are created per run. A refresh idea that was rejected keeps its post out of proposals for 90 days.
- The monthly performance run compares groups of pushed articles by median clicks in days 1 to 28 after the first impression. The dimensions are length band, search intent and playbook version. Length bands come from the site's own articles: the shortest third, the middle third and the longest third by word count, so the cut points differ from site to site (with fewer than 6 articles there are no bands). The length is that of the published post. An article counts once it was online for 60 days with stored data; one that never appeared in Google by then counts with zero clicks. A group needs at least 8 such articles. The difference between groups is tested with a bootstrap interval (at least 1,000 resamples, fixed seed), widened with a Bonferroni adjustment for the number of comparisons. Only a length finding becomes a proposed playbook change, with the evidence level `site_data` (measured on this site's own articles, a correlation and not a controlled test). Other findings are listed for a person to read. No length rule is proposed while the playbook lists word counts as not enforced. An existing length rule is changed only when another third wins, and proposed for retirement when the groups are large enough and the difference is no longer found.
- The result is an observational comparison. Groups can differ in article age, topic mix, search demand and season.
- Experiments (`POST /api/experiments`) are named groupings on a dimension (length band, intent, cluster, playbook version, revised, or custom). Articles can be tagged. Results use the same articles and the same minimum of 8 per group. Smaller groups are shown and left out of the comparison. Every other group is compared with the largest one, with intervals widened for the number of comparisons.
- Before and after view: for a post, the app compares a window before and after a chosen date. It gives no change when any day of either window has no stored data, and says which days are missing.
- Confidence labels of a change: low when either period has fewer than 200 impressions or a day without stored data, or when the difference in clicks is within what chance can produce (under 2 standard errors). High needs 1,000 impressions in both periods and 3 standard errors. A small change counts too when there are so many clicks that the margin is within 10 percent (medium) or 5 percent (high).

Sync details: the first Search Console sync pulls up to 16 months in 30-day batches. Later runs re-pull the last 5 days because recent data is revised, and start 2 days before the newest stored day after an outage. Top queries are stored for each page (up to 50) over a 28-day window. A post keeps its history when its address changes: rows of a former address stay linked to it, also in a full sync. Rows of two Search Console properties are never mixed: after a change of property the next sync checks that the new one can be read, deletes the stored rows and pulls the full history.
