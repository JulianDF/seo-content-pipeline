#!/usr/bin/env bash
# One-command development server for interface work.
#
# Usage: scripts/dev-ui.sh [port] [--rtl] [--fresh] [--print-only]
#
# Creates the database scp_dev_<port> on the local test Postgres (127.0.0.1:54330), fills it with
# fixture data (server/scripts/dev-seed.ts), builds what is stale, and starts the server and the
# worker from the built output. It does not read .env and it sets no model provider keys.
# The login it prints is generated for this run and is only valid for this local database.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

PORT=4000
RTL=0
FRESH=0
PRINT_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --rtl) RTL=1 ;;
    --fresh) FRESH=1 ;;
    --print-only) PRINT_ONLY=1 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --*) echo "Unknown option: $arg" >&2; exit 2 ;;
    *)
      if [[ "$arg" =~ ^[0-9]+$ ]] && [ "$arg" -ge 1024 ] && [ "$arg" -le 65535 ]; then
        PORT="$arg"
      else
        echo "Port must be a number from 1024 to 65535: $arg" >&2; exit 2
      fi
      ;;
  esac
done

DB_NAME="scp_dev_${PORT}"
ADMIN_URL="postgres://scp:scp@127.0.0.1:54330/postgres"
DATABASE_URL="postgres://scp:scp@127.0.0.1:54330/${DB_NAME}"
rand() { node -e "process.stdout.write(require('node:crypto').randomBytes($1).toString('$2'))"; }
APP_SECRET="$(rand 32 hex)"
ADMIN_PASSWORD="$(rand 12 base64url)"
EDITOR_PASSWORD="$(rand 9 base64url)"
MEDIA_DIR="$(mktemp -d "${TMPDIR:-/tmp}/scp-dev-media-XXXXXX")"
APP_BASE_URL="http://localhost:${PORT}"

if [ "$PRINT_ONLY" = 1 ]; then
  rmdir "$MEDIA_DIR"
  cat <<EOF
Environment this script would use (generated for this run, no .env is read):
  DATABASE_URL=${DATABASE_URL}
  APP_SECRET=${APP_SECRET}
  ADMIN_USERNAME=admin
  ADMIN_PASSWORD=${ADMIN_PASSWORD}
  SEED_EDITOR_PASSWORD=${EDITOR_PASSWORD}
  APP_PORT=${PORT}
  APP_BASE_URL=${APP_BASE_URL}
  NODE_ENV=development
  MEDIA_DIR=${MEDIA_DIR}
  (no ANTHROPIC_API_KEY, OPENAI_API_KEY or GOOGLE_API_KEY)
Database: ${DB_NAME}$([ "$FRESH" = 1 ] && echo " (dropped and recreated)")$([ "$RTL" = 1 ] && echo ", right-to-left sample data")
EOF
  exit 0
fi

# Refuse a port that is already in use.
if (exec 3<>"/dev/tcp/127.0.0.1/${PORT}") 2>/dev/null; then
  echo "Port ${PORT} is already in use. Pick another port: scripts/dev-ui.sh <port>" >&2
  exit 1
fi

# A clean environment: only what the app needs, nothing inherited from the shell or .env.
run_env() {
  env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" \
    DATABASE_URL="$DATABASE_URL" APP_SECRET="$APP_SECRET" \
    ADMIN_USERNAME=admin ADMIN_PASSWORD="$ADMIN_PASSWORD" SEED_EDITOR_PASSWORD="$EDITOR_PASSWORD" \
    APP_PORT="$PORT" APP_BASE_URL="$APP_BASE_URL" NODE_ENV=development \
    MEDIA_DIR="$MEDIA_DIR" LOG_LEVEL=warn WORKER_POLL_MS=1000 "$@"
}

# Create (or with --fresh recreate) the database. Needs the test Postgres (CONTRIBUTING.md, Setup).
ADMIN_URL="$ADMIN_URL" DB_NAME="$DB_NAME" FRESH="$FRESH" node --input-type=module -e '
import pg from "pg";
const c = new pg.Client({ connectionString: process.env.ADMIN_URL });
try { await c.connect(); } catch (e) {
  console.error("Cannot reach the test Postgres on 127.0.0.1:54330. Start it first (see CONTRIBUTING.md, Setup).");
  process.exit(1);
}
const name = process.env.DB_NAME;
if (process.env.FRESH === "1") await c.query(`drop database if exists "${name}" with (force)`);
const { rowCount } = await c.query("select 1 from pg_database where datname = $1", [name]);
if (!rowCount) await c.query(`create database "${name}"`);
await c.end();
'

# Build when any source is newer than its output.
stale() { [ ! -e "$1" ] || [ -n "$(find shared/src server/src web/src web/index.html -type f -newer "$1" -print -quit 2>/dev/null)" ]; }
if stale server/dist/main.js || stale web/dist/index.html || stale shared/dist/index.js; then
  echo "Building shared, web and server..."
  npm run build --silent
fi

SEED_ARGS=()
[ "$RTL" = 1 ] && SEED_ARGS+=(--rtl)
echo "Seeding ${DB_NAME}..."
run_env npx tsx server/scripts/dev-seed.ts ${SEED_ARGS[@]+"${SEED_ARGS[@]}"}

PIDS=()
cleanup() {
  trap - EXIT INT TERM
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$MEDIA_DIR"
  echo "Stopped. The database ${DB_NAME} was kept; use --fresh to start over."
}
trap cleanup EXIT INT TERM

run_env node server/dist/worker.js &
PIDS+=($!)
run_env node server/dist/main.js &
SERVER_PID=$!
PIDS+=("$SERVER_PID")

for _ in $(seq 1 60); do
  if curl -fsS "${APP_BASE_URL}/api/health" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then echo "The server stopped during start-up." >&2; exit 1; fi
  sleep 0.5
done

cat <<EOF

Interface dev server is running: ${APP_BASE_URL}
Database ${DB_NAME}; fixture data about invented home coffee brewing$([ "$RTL" = 1 ] && echo ", site language Hebrew (right-to-left)").
These logins were generated for this run. They are throwaway and only work on this local database.

  admin   username: admin    password: ${ADMIN_PASSWORD}
  editor  username: editor   password: ${EDITOR_PASSWORD}

No model provider keys are set, so nothing here makes paid model calls (model-backed buttons will say so).
Press Ctrl+C to stop.
EOF

wait "$SERVER_PID"
