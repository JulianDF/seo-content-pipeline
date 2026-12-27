# Contributing

## Setup

You need Node 22 or later, and Docker for the Postgres that the tests use.

```
npm install
docker compose -f docker-compose.test.yml up -d --wait
```

The test database is separate from an installed app and listens on `127.0.0.1:54330`. Stop and remove it when you are done:

```
docker compose -f docker-compose.test.yml down -v
```

Always pass `-f docker-compose.test.yml` to `down -v`. On the main project that command deletes the installed app's content and images.

`npm run dev` runs the server and the web app together, with the settings from your environment. To work on the interface with sample data, start the test database and run:

```
scripts/dev-ui.sh [port] [--rtl] [--fresh] [--print-only]
```

It creates the database `scp_dev_<port>` (default port 4000), fills it with invented sample data, builds what is out of date, and runs the server and the worker until you press Ctrl+C. It reads no `.env`, sets no model keys and prints logins for that run. `--rtl` seeds a Hebrew site, `--fresh` recreates the database, and `--print-only` prints the environment and exits. When you add a table or a state that the interface shows, add it to `server/scripts/dev-seed.ts`.

## Checks to run before you open a pull request

```
npm run lint
npm run typecheck
npm run build
TEST_DATABASE_URL=postgres://scp:scp@127.0.0.1:54330/postgres npm test
```

`npm run format` fixes formatting with Biome. If you change `server/src/db/schema.ts`, run `npm run db:generate` and commit the new migration file. If you change colours in the web app, run `node web/scripts/contrast.mjs`.

Tests must not call real external services. Use the fake model adapters, injected transports and local mock servers.

## Conventions

- Strict TypeScript with no `any`.
- Validate every request body, query and parameter with zod.
- Every table except `users` and `sessions` has a `site_id`, and queries are scoped by it.
- Never log or return secrets (API keys, passwords, session tokens, `APP_SECRET`).
- Fail with a clear error. No silent fallbacks.
- Model and provider names belong only in `server/src/llm/`. Callers ask for a role.
- SEO rules and style advice are data (playbook, editorial guidelines, style guide), not code or prompt text.
- Write plain factual text in docs and interface strings.

Shared request and response schemas go in `shared/src/<name>.ts` and are imported as `@scp/shared/<name>`. There is no index to edit.

Use the helpers in `server/src/lib/` for anything that comes from outside:

| Helper                                                     | Required for                                                                                         |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `sanitizeArticleHtml` (`html.ts`)                          | Any model or user HTML before it is stored                                                           |
| `parsePage`, `parseFragment`, `parseXml` (`html-parse.ts`) | Parsing HTML or XML from outside. They return null when a size limit is reached                      |
| `wrapUntrusted` (`untrusted.ts`)                           | External text in a prompt, with `UNTRUSTED_CONTENT_RULES` in the system prompt                       |
| `fetchPublicUrl` (`fetch.ts`)                              | Fetching a URL that a user or a model supplied. The WordPress connector is the exception (see below) |
| `runIsolated` (`isolated.ts`)                              | Parsing uploaded files with a library                                                                |

### Adding a module

Create `server/src/modules/<name>/index.ts` with a default export of type `AppModule` (`server/src/modules/types.ts`). Its `name` must equal the folder name: lowercase letters, digits and dashes. The loader finds it in the app and in the worker, so there is nothing to register.

- `registerRoutes(app, ctx)`: use `ctx.guards.requireUser` or `ctx.guards.requireAdmin` on each route. Errors look like `{ error: "code" }`. State-changing requests must send JSON or multipart.
- `registerJobs(ctx)`: call `registerHandler` from `server/src/jobs/runner.ts`. Inside a handler use `ctx.llm({ siteId, jobId })`, so model calls are linked to the job. Start jobs with `ctx.enqueue`, with a subject and `dedupe` unless parallel runs are intended.
- `schedules`: recurring jobs. Users can change the interval and turn them on or off.
- Add a job type that editors can start to `EDITOR_JOB_TYPES` (`shared/src/auth.ts`). Add one that needs a model to `PAID_JOB_TYPES`, and its start route to the list next to it (`server/src/llm/limit-guard.ts`).

In tests, `createTestApp()` from `server/test/app.ts` gives a migrated throwaway database, every module, fake model adapters, and a signed-in admin and editor. Call its `cleanup()` in `afterAll`.

### Adding a connector

Put the client in `server/src/connectors/<name>/` with a local mock server for tests, and call it from a module. Store its credentials through `server/src/lib/connections.ts`, which encrypts them.

The WordPress address is set by an admin and may be on localhost or a private network, so that client does not use `fetchPublicUrl`. It accepts only http and https, rejects credentials in the address, does not follow redirects, and downloads media only from the connected site. See the [WordPress connector notes](server/src/connectors/wordpress/README.md).

### Front end

- Colours, sizes and spacing come from the custom properties in `web/src/styles/tokens.css`. Use CSS Modules and logical properties (`margin-inline`), because sites can be right-to-left.
- The content security policy allows same-origin scripts, styles and fonts only: no inline `<style>` or `<script>`, and no `style` prop.
- Interface strings go in `web/src/i18n/messages.ts` and are used through `t(key, vars)`.
- A page is a folder in `web/src/pages/` with a default export, a route in `web/src/app/router.tsx` and, if needed, an entry in `web/src/app/nav.ts`.

## Documentation

Write short sentences. Say what something does and, for design limits, what it does not do. Record what was verified and how, label synthetic data as synthetic, and never claim testing that did not happen. Update the README and the pages in `docs/` when behaviour changes.

## Pull requests

Keep a change focused. Describe what changed and why, and say which checks you ran. By contributing you agree that your work is released under this repository's licence, and that Julian Feder may also license it on other terms, including commercially.
