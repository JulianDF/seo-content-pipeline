# SEO Content Pipeline

This self-hosted application helps editorial teams turn audience research into WordPress drafts. One model writes, a second reviews the draft for SEO and a third pass edits it. A person picks the brief and approves the final article. It is in production for a publisher.

[Watch the walkthrough](https://julianfeder.me/work/sparks-content-pipeline/) · [Run locally](#quick-start) · [Testing](#development) · [Deployment limits](#status-and-limits)

[![SEO Content Pipeline walkthrough preview](https://julianfeder.me/media/content-pipeline-walkthrough.jpg)](https://julianfeder.me/work/sparks-content-pipeline/)

You bring your own model provider keys and WordPress site. It runs with `docker compose up`. The [licence](#licence) allows free noncommercial use.

## Business problem

Publishing search content usually starts with briefing a writer and waiting for the draft. The draft often needs heavy rewriting. SEO rules are applied by hand, and they go stale because nobody has time to re-check them. When an editor fixes the same problem in ten drafts, nothing records it, so the eleventh draft has the same problem.

## Workflow and integrations

```mermaid
flowchart TD
  A[Audience reports and WordPress posts] --> B[Ideas with evidence]
  B --> C[Person picks an idea and adjusts the brief]
  C --> D[Writer model drafts]
  D --> E[SEO specialist model reviews, writer revises once if asked]
  E --> G[Editor model checks risky claims and edits]
  G --> H[Person edits and approves]
  H --> I[WordPress draft]
  H --> K[Edits, comments, search results and watched SEO sources]
  K --> M{Person accepts proposed changes}
  M --> P[SEO playbook and style guide]
  P -.->|guide the next articles| B
```

Search results arrive from Search Console after a person publishes the draft; they also produce refresh ideas. The writer works from the brief, the site's editorial guidelines and the style guide. The SEO playbook is a set of researched SEO rules; the writer does not see it and acts on the SEO specialist's requests.

### Design decisions

A person can edit an idea before writing starts, so changes to the brief come before the cost of a full article. The editor model checks risky claims against the pages the draft cites, what it knows and, where the provider supports it, web search, and lists each as supported, contradicted or not found. These are a model's judgments, not verified facts. The push creates a WordPress draft; the app has no publish function.

### Validation and deployment

The [writer evaluation](evals/README.md) compares prompts and models on six invented cases. Its rubric scores are given by a model, and no quality results from it are published yet. An offline provider with canned answers checks that the evaluation runs, not how good the writing is. Development checks exercised the Anthropic adapter and the WordPress connector (with Yoast SEO) against real services. The Search Console connector was tested only against a local mock server. See [Status and limits](#status-and-limits).

### My role

I made all the product decisions and devised the business logic. The engineering was done with coding agents, and I tested and reviewed the result.

## What it does

1. You give it audience data (keyword and topic reports as CSV, TSV, TXT or XLSX files, or a few seed topics) and it reads the posts already published on your WordPress site.
2. It groups the terms into topic groups and proposes article ideas. Each idea shows its evidence: the keywords behind it, the topic group, and any overlap with existing posts.
3. A person accepts or rejects ideas. "Write this" asks for the length (prefilled from the idea or the default in Settings, Writing) and optional notes for the writer, then starts writing.
4. For an accepted idea, a writer model drafts the article in one call from a short brief. An SEO specialist reads the draft against the playbook and asks for changes, which the writer makes once. An editor model then reads it once, checks its risky claims, sourcing and voice, and edits the text. You see each change and its reason.
5. A person edits the draft in the app. Comments on a section can be turned into a rewrite of that section, which comes back as a suggestion to accept or reject.
6. A person approves and pushes. The app creates a draft post in WordPress. It never publishes.
7. Search results from Google Search Console come back per published page. The app compares posts, flags declining ones, and proposes refreshes as new ideas.
8. Edits, comments, rejected ideas and search results are turned into proposed changes to the playbook and the style guide. A person accepts or rejects each change. Playbook research also only proposes changes (see "Playbook research").

## What a person decides and what the software does

| A person decides                                                     | The software does                                                                                          |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Which ideas become articles                                          | Collects and groups audience terms, proposes ideas with evidence, drops near-duplicates                    |
| The site profile, voice notes, topics to cover and avoid             | Applies them in every prompt and distills a voice profile from existing posts and the brand brief          |
| The final text of every article                                      | Writes a draft, then has an editor model check it and repair it in one pass                                |
| Whether to push                                                      | Uploads images and creates the WordPress draft post. It refuses only for technical reasons (see below)     |
| Which playbook and style guide changes to accept                     | Checks watched SEO sources every two weeks, learns from edits and search results, and writes the proposals |
| Which connections and model providers to use, and the spending limit | Counts cost only from prices you enter and stops model calls at the limit                                  |
| When to publish the draft in WordPress                               | Nothing. The app has no publish function.                                                                  |

## How it connects

| Connector                                   | Direction | What travels                                                                              | Authentication                                        |
| ------------------------------------------- | --------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| WordPress REST API                          | Both      | In: published posts, categories, tags, media. Out: draft posts, uploaded images           | Application password (HTTP Basic)                     |
| SEO plugin fields (Yoast SEO)               | Out       | SEO title and meta description, written as post meta                                      | Same application password                             |
| Google Search Console                       | In        | Clicks, impressions, CTR and position per page and day, and top queries per page          | Service account JSON key, read-only scope             |
| Model providers (Anthropic, OpenAI, Google) | Out       | Prompts and the text of your drafts, audience terms, fetched source text, and images      | API key per provider                                  |
| File imports                                | In        | Audience reports (`.csv`, `.tsv`, `.txt`, `.xlsx`) and documents (`.txt`, `.md`, `.docx`) | A signed-in admin uploads them                        |
| Outgoing webhook                            | Out       | Notification events as signed JSON                                                        | HMAC-SHA256 signature with a secret the app generates |
| SMTP email                                  | Out       | Notification emails                                                                       | SMTP login, optional                                  |

The app has no endpoint that receives webhooks. Details and setup steps are in [docs/connectors.md](docs/connectors.md).

## Quick start

Prerequisites: Docker with Compose v2, and a WordPress site (5.6 or later) where you can create an application password. For writing you need an API key for at least one model provider.

1. Copy the example environment file.

   ```
   cp .env.example .env
   ```

2. Set the required variables in `.env`. Generate the secrets like this:

   ```
   openssl rand -hex 24      # POSTGRES_PASSWORD
   openssl rand -base64 48   # APP_SECRET (at least 32 characters)
   ```

   | Variable            | Rule                                                                              |
   | ------------------- | --------------------------------------------------------------------------------- |
   | `POSTGRES_PASSWORD` | Required by Compose. Use hex so the connection string needs no escaping.          |
   | `APP_SECRET`        | Required. At least 32 characters. Keep it: stored keys cannot be read without it. |
   | `ADMIN_PASSWORD`    | Required. At least 12 characters. Not `admin` or `password`.                      |

   `ADMIN_USERNAME` defaults to `admin`. Provider API keys are optional here, because you can enter them in Settings later.

   If port 3000 is already in use on the host, set `APP_PORT` to a free port and set `APP_BASE_URL` to the same address (for example `APP_PORT=4050` and `APP_BASE_URL=http://localhost:4050`). The two must agree: the app refuses sign-in and every other change from an address that does not match `APP_BASE_URL`, with the error `bad_origin`.

3. Start the stack.

   ```
   docker compose up -d --build --wait
   ```

   Compose builds the image, starts Postgres, the app and the worker, and returns when the app reports healthy. Database migrations run when the app starts. The first build takes a few minutes. `docker compose ps` shows the state of each container, and `docker compose logs -f app worker` shows their logs. Without `-d`, Compose stays in the foreground and Ctrl+C stops the stack.

4. Open `APP_BASE_URL` (default http://localhost:3000) and sign in with `ADMIN_USERNAME` and `ADMIN_PASSWORD`. If you change `ADMIN_PASSWORD` later and restart, the admin account's password is replaced and its sessions are signed out. If another admin disabled this account, a restart leaves it disabled, unless `ADMIN_PASSWORD` changed or no enabled admin is left. If you change `ADMIN_USERNAME`, a second admin is created: disable or delete the old one in Settings, Users.

5. Work through the setup checklist in Settings, in this order:
   1. Site profile: site name, language, audience. Voice notes, voice examples and editorial guidelines are on the Style guide page.
   2. Models: add an API key and check the writing role has a model.
   3. Audience data: upload a report, or enter seed topics.
   4. WordPress: base URL, username and application password. Run the connection test.
   5. Optional: a brand brief document, embeddings, image generation, Search Console, notifications, brand kit.

The published port is bound to `127.0.0.1` by default (`APP_BIND`). To use the app from other machines, put a TLS reverse proxy in front of it. Set `APP_BASE_URL` to the public HTTPS address (this also turns on the `Secure` flag on the session cookie) and set `TRUST_PROXY` to the number of proxy hops (for example `1`) so the login throttle sees the real client address. With an https address and an empty `TRUST_PROXY` the app refuses to start, because every visitor would then share one login limit. Set `TRUST_PROXY=none` only when nothing in front of the app passes on the visitor's address. Do not set `APP_BIND=0.0.0.0` without HTTPS in front.

## Configuration

The app reads these environment variables (`server/src/config.ts`). `.env.example` lists them with comments. Docker Compose passes some of them through and fixes others, as the last column shows.

| Variable             | Required | Default                 | Meaning                                                                        | In Compose                                                |
| -------------------- | -------- | ----------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `DATABASE_URL`       | Yes      | none                    | Postgres connection string                                                     | Built from `POSTGRES_PASSWORD`                            |
| `APP_SECRET`         | Yes      | none                    | At least 32 characters. Encrypts stored keys and connection secrets            | Passed through                                            |
| `ADMIN_PASSWORD`     | Yes      | none                    | At least 12 characters, not `admin` or `password`                              | Passed through                                            |
| `ADMIN_USERNAME`     | No       | `admin`                 | Username of the admin account                                                  | Passed through                                            |
| `APP_PORT`           | No       | `3000`                  | Port the app listens on                                                        | Container always uses 3000. `APP_PORT` sets the host port |
| `APP_BASE_URL`       | No       | `http://localhost:3000` | Public URL. Used for links, the CSRF origin check and the cookie `Secure` flag | Passed through                                            |
| `MEDIA_DIR`          | No       | `/data/media`           | Folder for uploaded and generated images                                       | Fixed to `/data/media`                                    |
| `NODE_ENV`           | No       | `production`            | `development`, `production` or `test`                                          | Fixed to `production`                                     |
| `LOG_LEVEL`          | No       | `info`                  | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                 | Passed through                                            |
| `WORKER_CONCURRENCY` | No       | `2`                     | Jobs run in parallel in the worker, 1 to 16                                    | Passed through                                            |
| `WORKER_POLL_MS`     | No       | `1000`                  | Milliseconds between queue checks, 50 or more                                  | Passed through                                            |
| `TRUST_PROXY`        | On https | empty (trust none)      | Proxy hops (a number), a list of IPs and CIDRs, or `none`. Required with https | Passed through                                            |
| `ANTHROPIC_API_KEY`  | No       | none                    | Anthropic key                                                                  | Passed through                                            |
| `OPENAI_API_KEY`     | No       | none                    | OpenAI key                                                                     | Passed through                                            |
| `GOOGLE_API_KEY`     | No       | none                    | Google key (image generation only)                                             | Passed through                                            |

Compose also reads `POSTGRES_PASSWORD` (required) and `APP_BIND` (default `127.0.0.1`).

A provider key can be set in the environment or in Settings. A key saved in Settings wins over the environment variable. Removing the Settings key makes the app fall back to the environment variable.

## Models

The app asks for a model by role. Each role has a provider and a model. Without a row in Settings, the app uses the first provider that has a key and a default model for the role, in the order Anthropic, OpenAI, Google. Every default can be changed in Settings.

| Role         | Used for                                                                      | Default provider and model (`server/src/llm/defaults.ts`)                       |
| ------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `writing`    | Ideas, drafts, section rewrites, the voice profile                            | Anthropic `claude-opus-5-5`                                                     |
| `editor`     | The SEO specialist and the AI editor                                          | Anthropic `claude-opus-5-6`                                                     |
| `review`     | Learning from edits, planning a whole-article rewrite                         | Anthropic `claude-sonnet-5-5`                                                   |
| `fast`       | Column mapping, related terms, duplicate judging, picking research feed items | Anthropic `claude-haiku-5-5`                                                    |
| `research`   | Reading and finding playbook sources                                          | Anthropic `claude-sonnet-5-5`                                                   |
| `vision`     | Describing images in the image library                                        | Anthropic `claude-sonnet-5-5`                                                   |
| `embeddings` | Duplicate detection and grouping by meaning                                   | OpenAI `text-embedding-3-small`                                                 |
| `image`      | Generating images                                                             | OpenAI `gpt-image-2.6-flare`. Google has no default model: pick one in Settings |

Adapters exist for Anthropic (text, search, vision), OpenAI (text, search, vision, embeddings, images) and Google (images only). OpenAI has no default for the text roles, so choose a model in Settings if you want OpenAI to write.

Thinking effort (Settings, Models and keys): each text role has an effort of low, medium or high, stored with its provider and model. Higher effort costs more output tokens and takes more time. Defaults: `writing` medium, `editor` medium, `review` medium, `research` low, `fast` low, `vision` low. For Anthropic the effort is sent as `output_config.effort`, and the output token limit of a call is the answer budget plus an allowance for thinking (about 4,000 tokens at low, 8,000 at medium, 16,000 at high, up to 64,000 in all), because thinking counts toward `max_tokens`. Thinking tokens are part of the output tokens that are billed, and the call log also stores them separately when the provider reports them. The OpenAI adapter has no effort setting yet: the value is stored and shown but not sent.

The `writing` role is required for ideas and drafts. The others are optional:

- Without `research`, playbook research does not run. Looking for new sources also needs a provider with web search for this role.
- Without `editor`, the SEO specialist and the AI editor do not read drafts (the article carries a warning).
- Without `review`, learning from edits does not run, and a rewrite instruction for a whole article is refused.
- Without `fast`, topic groups cannot be built, playbook research does not run, and the model is not asked to propose a column mapping for audience files.
- Without `embeddings`, duplicate detection uses word overlap and grouping asks the `fast` model to group terms. Settings says so.
- Without `vision`, library images are not described automatically.
- Without `image`, the app does not generate images. You can upload images instead.

Cost is counted only from prices you enter in Settings, Models, Prices (input, output and cached input, per million tokens, per model, using the model name exactly as the usage page lists it). For a model that searches the web, also set the price under "Per 1,000 web searches": the writer, the SEO specialist, the editor and the monthly search for sources can run searches that your provider bills. The app has no default prices. A call to a model without a price is stored with an unknown cost (`cost_usd` empty) and counts as zero. `GET /api/usage` and `GET /api/usage/limit-status` list those models in `unpriced_models` and say so in `cost_note`, with or without a limit; the limit status also reports how many calls this month have an unknown cost. A monthly limit in US dollars is optional. When this UTC month's recorded cost reaches the limit, new model calls are refused until the next month or until the limit is raised.

As a guide, in one test five articles of 700 to 900 target words cost $0.72 on average ($0.95 at most) and took about 2.5 minutes of model time each. This is one test, not a promise.

## The writer and the editor

The writer is not a rule checker. It works like a staff writer who is handed a brief and advice. Three documents steer it, and all three are data that people and the learning loops can change:

| Document             | What it holds                                                                                                                                                                                      | Where it starts                                                                                           | How it changes                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| SEO playbook         | 24 rules from research, each with a reason, when it applies, when to set it aside, an evidence level, a tier (must, should, nice) and sources. It also has a list of beliefs that are not enforced | `server/src/seed/seo-playbook.json`, loaded as playbook version 1 the first time a site uses the playbook | Through proposals that an admin accepts, from the research job, rule health and search performance; by an admin editing a rule or restoring a version |
| Editorial guidelines | Free text: the publication's own standards, including a default line against inventing facts, quotes or sources                                                                                    | `server/src/seed/editorial-guidelines.json`, used as the default of the `editorial_guidelines` setting    | An admin edits it on the Style guide page, Editorial guidelines tab                                                                                   |
| Style guide          | The voice profile (distilled from your posts and brand brief, with your voice notes) plus short learned notes                                                                                      | Built from your documents and posts                                                                       | Admins edit the voice and notes on the Style guide page; learned notes come from proposals an admin accepts                                           |

The steps of `article.write`:

1. Write. One call. The writer gets the brief (title, search phrases, intent, angle, length, notes), the editorial guidelines, the style guide, a few voice examples and the site's posts it may link, but not the playbook rules. It may search the web. It returns the article and an optional note to the editor.
2. SEO. An SEO specialist (the `editor` role) reads the draft against the playbook, looks at what ranks for the search phrase, and asks for up to six changes, or none. The writer makes them once in its own words, or declines with a reason. You see each request, the answer, and what only you can add. If this step fails, the article goes on with a warning.
3. Images. Picks fitting images from the library, or generates one as a proposal when automatic generation is on.
4. Edit. The `editor` role reads the article once, with the pages it cites, the measurements and the playbook's rules about trust, sourcing and the brief, and may search. It asks whether the article delivers its title, whether risky claims hold, whether rules are missed and whether it reads as written for a person. It returns edits, applied by exact match. An edit that cannot be applied becomes a note. Nothing is sent back to the writer. Claims are listed as supported, contradicted or not found, and a problem that edits cannot repair is flagged for you. If the editor fails, the article goes to review with a warning.
5. Ready. The article moves to review and a notification is raised. You see the editor's summary, every change with its reason, the claims, the notes, missed rules and the measurements. The writer's versions, before and after the SEO changes, stay in the history.

Writer settings (Settings, Writing): "Let the AI editor change the draft" (on by default; off turns every edit into a note), searches by the writer (default 3, 0 turns them off), searches by the SEO specialist (default 2), the search cap per article for all three together (default 10, of which the editor uses up to three), pinned example posts and automatic image generation.

Voice examples are pinned on the Style guide page, Examples tab: up to three synced posts and texts added by hand in all.

Comments on a section can also be turned into a rewrite of that section. The rewrite gets the same guidelines and style guide, and the writer rules with their tiers.

What code still decides, and what it does not:

- Measurements are facts computed by code, because models count words, characters and links poorly: words against the target, title, meta title, meta description and excerpt characters, the slug, headings, paragraphs and the longest paragraph, keyword placement, outside and internal links by host, requested links that are present, image count, images without alt text, and links that could not be loaded. They are shown to the AI editor and to the person. Nothing passes or fails because of them.
- Technical contracts are enforced in code: article HTML is sanitized, cited links are loaded, a link to a page that does not exist is removed (kept when the editor may not change the draft) and other failures are listed, outside text is wrapped as untrusted material, and the monthly spending limit stops model calls.
- Push refuses only for technical reasons: the article has no content, the version is stale (someone changed it after you looked), or WordPress is not connected. The editor's verdict, open comments and missing alt text are shown to you, but you decide.
- The article cannot be edited while a push is running, so what you approved is what is sent.
- Push starts at once when nothing about the article is open. When images lack alt text, or the article refreshes a published post, a short dialog says so first, and you can still push. For a refresh it also says how many images, embeds and links the live post has that the new version does not, and whether the live post was changed in the meantime.
- The Site health page shows the site check: your newest published post is read for an author name, Article markup, a preview image, noindex and a robots.txt that blocks search crawlers. It runs once after the first sync, and an admin can run it again. It needs a site on the public internet. The page also lists the playbook's rules for the person who publishes (byline, markup, dates, images).
- Whether a rule applies, whether a claim is right and whether the article is good enough are judgments by the writer, the SEO specialist, the editor and the person. They are not coded.

Changing the seed data. The playbook seed is only used when a site first uses the playbook. After that the live playbook lives in the database and changes through the Playbook page. To change what new installations start with, edit the seed files in `server/src/seed/` (`seo-playbook.json`, `editorial-guidelines.json`, `watch-list.json`). They are validated when the server starts, and the server refuses to start with an invalid file. More settings hold the other editable data: `playbook_not_enforced` (beliefs the research found unsupported, which the editor does not edit for), `research_watch_list` (the sources research reads), `playbook_max_rules` (research proposes no new rule beyond this many, default 30) and `writer_settings`. They are saved through the settings API; defaults come from the seed files until you save a value.

Playbook research. Each run (job `playbook.research`, every 14 days, or "Run research now" on the Playbook page, Learning tab) reads a list of watched sources and proposes changes when what they say has changed. It does not search the web. The seed list has 25 sources: 19 official pages, 2 official feeds and 4 feeds on GEO (being cited in AI answers). You can edit the list and the rule limit on the same tab.

Keeping the list current. Every 30 days (job `playbook.sources`, or "Look for new sources" on the Playbook page, Sources tab) one model call searches the web for sources the list should have and for ones it no longer needs. The app checks that each new source loads, then shows it under "Suggested sources". The list changes only when an admin accepts a suggestion, and a rejected one is not suggested again.

- A page is compared with the text of the last run in plain code. An unchanged page costs no model call. A new or changed page gets one call to the `research` model.
- A feed is checked for new items. One call to the `fast` model picks the few worth reading.
- Each proposed change quotes its source, and the code drops a proposal whose quote is not on the page. The same holds when the model says a page backs a rule.
- Rules a person created or edited by hand, and rules based on this site's data, are not changed. A GEO source cannot change a documented rule or a must rule. Findings about such rules are listed as suggestions.
- A new writing or planning rule that would take the playbook over `playbook_max_rules` (default 30), and replaces none, is listed as a suggestion. Rules for the person who publishes do not count.
- The result is always a proposal under Proposals. Nothing changes until an admin decides. A change you reject comes back only when the source has new text for it.

Both the `research` and the `fast` role must be configured. The first run reads every page. In a test with 8 of the 25 sources, the first read took about a minute and cost about $0.20, and a repeat with no changes cost nothing. Any version can be restored on the Versions tab (`POST /api/playbook/versions/:number/restore`); the restore is a new version.

Learning. Rule health counts, per rule and over the last 90 days, in how many articles the SEO specialist or the editor found it applicable, met or missed. A rule often found missed is a candidate for a proposal to revise it (narrow it or retire it). Length bands for performance comparisons are the site's own terciles (shortest third, middle third, longest third of its articles), not fixed word counts. The length is that of the published post, not of the draft. A playbook rule can carry the evidence level `site_data`, which marks a finding from the site's own performance data. That is a correlation, not a controlled test.

Prompt caching. The system prompts of the writer, the SEO specialist and the editor are marked cacheable, so a provider that supports explicit caching can reuse them. Cache write tokens are recorded per model call.

## Security notes

- Stored provider keys and connection secrets (WordPress application password, Search Console key, SMTP password) are encrypted with AES-256-GCM. The encryption key is derived from `APP_SECRET` with HKDF-SHA256. APIs never return a secret.
- Passwords are hashed with scrypt. Sessions are stored server-side and only the SHA-256 hash of the token is kept. The cookie is `HttpOnly` and `SameSite=Lax`, and has `Secure` when `APP_BASE_URL` is HTTPS. A session ends after 14 days without use, and at the latest 30 days after sign-in. "Log out on all devices" in the account menu ends all of your sessions.
- There are two roles. An admin manages settings, connections, users, the playbook and schedules. An editor works with ideas, drafts and images, and can cancel or retry only those kinds of jobs.
- Failed logins are limited per client: in 15 minutes 5 per username and address, 30 per address, and for IPv6 100 per /48 (an IPv6 /64 counts as one address). These limits never lock an account for other clients. When one username is tried many times from different addresses, each further attempt on it waits up to 2 seconds before it is checked. At most two passwords are checked at a time and 50 wait, and beyond that the server answers 503. The counters are in memory: a restart clears them, and several app instances would not share them.
- State-changing requests must send `Content-Type: application/json` (or multipart), and the `Origin` header, when present, must match `APP_BASE_URL`. A `DELETE` may have an empty body, but it still needs the JSON content type.
- The content security policy allows same-origin resources only. Article HTML is sanitized before it is stored.
- Text that did not come from the app (fetched web pages, uploaded files, WordPress content, search data) is wrapped in markers and the prompts tell the model to treat it as material, not instructions. This lowers the risk of prompt injection. It does not remove it.
- URLs that a model or a user supplies are fetched through a guard that blocks private, loopback, link-local and metadata addresses, limits redirects and refuses non-text types. The WordPress URL is set by an admin and may be on a private network, so the WordPress client does not use this guard. It does not follow redirects.
- Uploads are limited to 10 MB per file. Brand logos are limited to 512 KB, and SVG logos are sanitized. Reports, Word files and SVG logos are read in a separate process with a time and memory limit.
- The outgoing webhook is signed with HMAC-SHA256 (see [docs/connectors.md](docs/connectors.md)).
- The app never publishes a post. It only creates drafts in WordPress.
- Report problems as described in [SECURITY.md](SECURITY.md).

## Operations

Backup and restore (run on the Docker host, in the folder with `docker-compose.yml`):

```
scripts/backup.sh [folder]            # default ./backups, writes scp-backup-<time>.tar
scripts/restore.sh <file.tar> --yes   # replaces the database and the media volume
```

- Backup needs the `db` container running. The app can keep running. The file holds the database dump, the media volume and a manifest with checksums.
- Restore checks the checksums, refuses a backup with more migrations than the app image, stops `app` and `worker`, replaces the database and media, and starts them again. Everyone must sign in again. Users and passwords are as they were in the backup, so check Settings, Users for accounts you removed or disabled since then. Without `--yes` it only prints what it would overwrite.
- Secrets in the backup are encrypted with `APP_SECRET`. Restore with the same `APP_SECRET` or you must enter keys and connection passwords again. The backup holds all your content, so keep it private.
- The scripts have no option for the Compose project or the env file. They use Compose's own defaults (the folder name and `.env`). If you started the stack with `-p <name>` or `--env-file <file>`, set the same values in the environment: `COMPOSE_PROJECT_NAME=<name> COMPOSE_ENV_FILES=<file> scripts/backup.sh`.

Upgrades: pull the new code, take a backup, then run `docker compose up --build`. Migrations run when the app process starts (`server/src/main.ts` runs the migrator before it listens). The worker waits until they are done.

Logs: `docker compose logs -f app worker`. Logs are JSON (pino). Cookies and authorization headers are redacted. Set `LOG_LEVEL` to change detail. Health check: `GET /api/health` (status 503 when the database does not answer).

Schedules (Settings, Schedules). Users can change the interval (minimum one hour), switch each one on or off, and run it now. A new schedule first runs one interval after it is created. The worker checks every 30 seconds.

| Key                             | Default interval | On by default | What it does                                                                      |
| ------------------------------- | ---------------- | ------------- | --------------------------------------------------------------------------------- |
| `ideas.topup`                   | 1 day            | Yes           | Generates ideas when open ideas are below the backlog target (default 12)         |
| `signals.rebuild`               | 7 days           | No            | Rebuilds topic groups                                                             |
| `wordpress.sync`                | 1 day            | Yes           | Syncs published posts from WordPress                                              |
| `performance.sync`              | 1 day            | Yes           | Pulls Search Console data                                                         |
| `performance.propose_refreshes` | 7 days           | Yes           | Proposes refresh ideas for declining posts                                        |
| `playbook.research`             | 14 days          | Yes           | Checks the watched sources and proposes playbook changes                          |
| `playbook.sources`              | 30 days          | Yes           | Searches the web for sources to add to or remove from the watch list              |
| `learning.collect`              | 1 hour           | Yes           | Queues the review of edits on pushed or archived articles                         |
| `learning.health`               | 1 day            | Yes           | Recomputes how often the editor found each rule met or missed                     |
| `learning.propose`              | 7 days           | Yes           | Turns observations into proposed playbook and style guide changes                 |
| `learning.performance`          | 30 days          | Yes           | Compares article groups by clicks and may propose a playbook change               |
| `notifications.sweep`           | 1 hour           | Yes           | Delivers pending notifications                                                    |
| `notifications.watch`           | 1 hour           | Yes           | Raises notifications for events that no module raises itself, such as failed jobs |

Background jobs retry with growing waits (30 seconds, 2 minutes, 8 minutes, up to 1 hour) and stop after their attempt limit. A job whose worker stops sending heartbeats is treated as crashed and returned to the queue. Old finished jobs are deleted once a day: after 90 days, or 180 days for failed ones. The latest jobs, the event history and the spending history stay.

## Development

Repository layout:

| Path       | Contents                                                                                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/`  | Fastify API (`src/http`), worker (`src/worker.ts`), job engine (`src/jobs`), scheduler, model layer (`src/llm`), connectors (`src/connectors`), feature modules (`src/modules`), Drizzle schema and migrations (`src/db`, `drizzle/`), tests (`test/`) |
| `web/`     | React and Vite front end, built to `web/dist` and served by the server                                                                                                                                                                                 |
| `shared/`  | zod schemas and types used by server and web                                                                                                                                                                                                           |
| `scripts/` | `backup.sh`, `restore.sh`, `dev-ui.sh`                                                                                                                                                                                                                 |
| `evals/`   | Evaluation set for the writer (see `evals/README.md`)                                                                                                                                                                                                  |
| `docs/`    | Architecture, connectors, audience data                                                                                                                                                                                                                |

Commands (Node 22 or later):

```
npm install
npm run lint
npm run typecheck
npm run build
npm run dev        # server and web together, Vite proxies /api
```

Tests need Postgres. Start the test database, run the tests, then remove it:

```
docker compose -f docker-compose.test.yml up -d --wait
TEST_DATABASE_URL=postgres://scp:scp@127.0.0.1:54330/postgres npm test
docker compose -f docker-compose.test.yml down -v
```

The test database is a separate Compose project. Do not run `down -v` without `-f docker-compose.test.yml`: on the main project it deletes your content and images.

To work on the interface with sample data, no model keys and no `.env`, start the test database and run `scripts/dev-ui.sh [port] [--rtl] [--fresh]`. It prints throwaway logins for that run. See `AGENTS.md`.

The evaluation set compares writer prompts and models on six invented cases. `npm run eval -- --provider fake` runs offline. See `evals/README.md`.

To add a feature module, create `server/src/modules/<name>/index.ts` that exports an `AppModule`. The loader finds it. To add a connector, put the client in `server/src/connectors/<name>/` with a local mock server for tests, and call it from a module. `AGENTS.md` has the rules and helpers. See also [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/architecture.md](docs/architecture.md).

## Status and limits

This is version 0.1.0.

What was verified, and how:

- The Anthropic adapter and the WordPress connector (with Yoast SEO) were exercised against real services during development.
- The OpenAI adapter (text, embeddings, images) and the Google image adapter were written against documentation and have never been called live.
- The Google Search Console connector was written against documentation and tested only against a local mock server.
- Email and webhook delivery were tested with injected transports, not against a real mail server or receiver.
- CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs lint, type checks, the build and the server and web tests, with Postgres, on pull requests and pushes to `main`. Runs on `main` were passing as of 2026-12-24. It has no model keys, so it does not check live providers or writing quality.

Limits:

- The tool measures Google Search results only, through Search Console. It does not measure visibility in AI answer engines.
- Search performance comparisons between article groups are observational, not controlled experiments. Groups can differ in age, topic and season. With little data the app says "Not enough data" and names no winner.
- The WordPress connector reads and writes through the REST API only. SEO fields are written for Yoast SEO only.
- There is one site per installation and two user roles.
- The app has no endpoint that receives webhooks.
- Real webhooks, WordPress and Search Console need network access from the server to those services.

Not done, as marked in the source:

- SEO plugin adapters for Rank Math and AIOSEO. They are detected from their REST namespaces but cannot be written to.
- Text models from Google. The Google adapter serves image generation only.
- A default Google image model. You pick one in Settings.

## Licence

Free to download, run and modify for noncommercial use. Commercial use needs written permission: ask through [julianfeder.me](https://julianfeder.me). Modify it only in a fork, and credit Julian Feder with a link to this repository. The full terms are in [`LICENSE`](LICENSE). This is a source-available licence, not an open source one.
