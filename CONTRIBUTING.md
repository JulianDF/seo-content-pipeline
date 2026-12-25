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

The rules for code, modules, shared schemas, the front end and documentation are in [AGENTS.md](AGENTS.md). In short: strict TypeScript with no `any`, zod validation on every request, no secrets in logs or responses, and plain factual text in docs and interface strings.

## Documentation

Write short sentences. Say what something does and, for design limits, what it does not do. Record what was verified and how, label synthetic data as synthetic, and never claim testing that did not happen. Public docs describe what was verified; track open checks outside the repository. Update the README and the pages in `docs/` when behaviour changes.

## Pull requests

Keep a change focused. Describe what changed and why, and say which checks you ran. By contributing you agree that your work is released under this repository's licence, and that Julian Feder may also license it on other terms, including commercially.
