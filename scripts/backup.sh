#!/bin/sh
# Backs up the database and the media volume into one .tar file.
# Run it on the host, from the folder that holds docker-compose.yml (or anywhere: it finds it).
#
#   scripts/backup.sh [target-folder]      default target: ./backups
#
# Needs the db container to be running. The app can keep running during a backup.
# The backup file holds your content and your encrypted API keys. Keep it private.
set -eu
# Everything written here is private, also the unpacked parts while the script runs.
umask 077

case "${1:-}" in
  -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  -*) echo "backup: unknown option: $1 (see scripts/backup.sh --help)" >&2; exit 2 ;;
esac
[ $# -le 1 ] || { echo "backup: give at most one target folder (see scripts/backup.sh --help)" >&2; exit 2; }

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
OUT=${1:-"$ROOT/backups"}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

die() { echo "backup: $*" >&2; exit 1; }
command -v docker >/dev/null 2>&1 || die "docker is not installed or not on PATH."
if command -v sha256sum >/dev/null 2>&1; then
  sha() { sha256sum "$1" | cut -d' ' -f1; }
else
  sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
fi
size() { wc -c < "$1" | tr -d ' '; }

DB_ID=$(docker compose ps --status running -q db 2>/dev/null || true)
[ -n "$DB_ID" ] || die "the db container is not running. Start it with: docker compose up -d db"
PROJECT=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$DB_ID")
MEDIA_VOLUME=$(docker volume ls -q \
  --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.volume=media" | head -n 1)
[ -n "$MEDIA_VOLUME" ] || die "could not find the media volume of project $PROJECT."
DB_IMAGE=$(docker inspect -f '{{.Config.Image}}' "$DB_ID")

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK="$OUT/.work-$STAMP-$$"
mkdir -p "$WORK"
trap 'rm -rf "$WORK"' EXIT INT TERM

echo "Dumping the database..."
docker compose exec -T db pg_dump -U scp -d scp -Fc > "$WORK/db.dump"
[ -s "$WORK/db.dump" ] || die "the database dump is empty."

echo "Archiving the media volume..."
docker run --rm -v "$MEDIA_VOLUME:/media:ro" -v "$WORK:/out" "$DB_IMAGE" \
  tar -C /media -cf /out/media.tar .

MIG=$(docker compose exec -T db psql -U scp -d scp -Atc \
  "select count(*) || '|' || coalesce(md5(string_agg(hash, ',' order by id)), '') from drizzle.__drizzle_migrations")
MIG_COUNT=${MIG%%|*}
MIG_HASH=${MIG#*|}
APP_VERSION=$(docker compose run --rm --no-deps -T app node -e \
  "import('./dist/version.js').then((m) => console.log(m.VERSION))" 2>/dev/null | tail -n 1 | tr -d '\r')
[ -n "$APP_VERSION" ] || APP_VERSION=unknown

cat > "$WORK/manifest.json" <<JSON
{
  "format": 1,
  "app_version": "$APP_VERSION",
  "migration_count": $MIG_COUNT,
  "migration_hash": "$MIG_HASH",
  "created_at": "$STAMP",
  "db_bytes": $(size "$WORK/db.dump"),
  "media_bytes": $(size "$WORK/media.tar"),
  "db_sha256": "$(sha "$WORK/db.dump")",
  "media_sha256": "$(sha "$WORK/media.tar")"
}
JSON

FILE="$OUT/scp-backup-$STAMP.tar"
(umask 077; tar -C "$WORK" -cf "$FILE" manifest.json db.dump media.tar)
chmod 600 "$FILE"
echo "Backup written: $FILE"
echo "It holds your content and encrypted API keys. Keep it private. Restoring needs the same APP_SECRET."
