# Contributing

## Setup

You need Node 22 or later, and Docker for the Postgres that the tests use.

```
npm install
export POSTGRES_PASSWORD=scp
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db
```

The dev database listens on `127.0.0.1:54329`. Stop and remove it when you are done:

```
docker compose -f docker-compose.yml -f docker-compose.dev.yml down -v
```

## Checks to run before you open a pull request

```
npm run lint
npm run typecheck
npm run build
TEST_DATABASE_URL=postgres://scp:scp@127.0.0.1:54329/postgres npm test
```

`npm run format` fixes formatting with Biome. If you change `server/src/db/schema.ts`, run `npm run db:generate` and commit the new migration file. If you change colours in the web app, run `node web/scripts/contrast.mjs`.

Tests must not call real external services. Use the fake model adapters, injected transports and local mock servers.

## Conventions

The rules for code, modules, shared schemas, the front end and documentation are in [AGENTS.md](AGENTS.md). In short: strict TypeScript with no `any`, zod validation on every request, no secrets in logs or responses, and plain factual text in docs and interface strings.

## Documentation

Write short sentences. Say what something does and what it does not do. Do not claim that something was tested against a live service unless it was. Update the README and the pages in `docs/` when behaviour changes.

## Pull requests

Keep a change focused. Describe what changed and why, and say which checks you ran. By contributing you agree that your work is released under this repository's licence, and that Julian Feder may also license it on other terms, including commercially.
