#!/bin/sh
# Restores a backup made by scripts/backup.sh. This REPLACES the current database and media.
#
#   scripts/restore.sh <backup.tar> --yes
#
# The backup is restored into a temporary database and a temporary media volume first. The
# current data is replaced only after both restored cleanly. If anything fails, the current
# data stays in place and the script says so.
#
# Stored API keys and connection secrets are encrypted with APP_SECRET. The APP_SECRET in your
# .env must be the same as when the backup was made, or those secrets cannot be read.
set -eu
# Everything written here is private, also the unpacked parts while the script runs.
umask 077

# --help prints the header above and exits before anything else runs (no docker, no files).
for arg in "$@"; do
  case "$arg" in
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  esac
done

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

die() { echo "restore: $*" >&2; exit 1; }
FILE=""
YES=0
for arg in "$@"; do
  case "$arg" in
    --yes) YES=1 ;;
    -*) die "unknown option $arg" ;;
    *) [ -z "$FILE" ] || die "give one backup file."; FILE=$arg ;;
  esac
done
[ -n "$FILE" ] || die "usage: scripts/restore.sh <backup.tar> --yes"
[ -f "$FILE" ] || die "file not found: $FILE"
FILE=$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")
command -v docker >/dev/null 2>&1 || die "docker is not installed or not on PATH."
if command -v sha256sum >/dev/null 2>&1; then
  sha() { sha256sum "$1" | cut -d' ' -f1; }
else
  sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
fi
field() { sed -n "s/.*\"$1\": *\"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}\$/\1/p" "$2" | head -n 1; }

# Refuses an archive that holds anything but regular files and directories (no links, devices,
# pipes), an absolute path or a ".." component. Reads the listing only; nothing is extracted.
check_tar() {
  _archive=$1
  _label=$2
  _types=$(tar -tvf "$_archive" 2>/dev/null) || die "$_label cannot be read as a tar archive."
  _bad=$(printf '%s\n' "$_types" | cut -c1 | grep -v '^[-d]$' | head -n 1 || true)
  [ -z "$_bad" ] || die "$_label contains an entry that is not a regular file or directory (type '$_bad'). Refusing to restore it."
  _names=$(tar -tf "$_archive" 2>/dev/null) || die "$_label cannot be read as a tar archive."
  if printf '%s\n' "$_names" | grep -q '^/'; then
    die "$_label contains an absolute path. Refusing to restore it."
  fi
  if printf '%s\n' "$_names" | grep -Eq '(^|/)\.\.(/|$)'; then
    die "$_label contains a '..' path. Refusing to restore it."
  fi
}

DB_ID=$(docker compose ps --status running -q db 2>/dev/null || true)
[ -n "$DB_ID" ] || die "the db container is not running. Start it with: docker compose up -d db"
PROJECT=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$DB_ID")
MEDIA_VOLUME=$(docker volume ls -q \
  --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.volume=media" | head -n 1)
[ -n "$MEDIA_VOLUME" ] || die "could not find the media volume of project $PROJECT."
DB_IMAGE=$(docker inspect -f '{{.Config.Image}}' "$DB_ID")

# 1. Look inside the archive before extracting anything.
check_tar "$FILE" "the backup file"
_expected=$(tar -tf "$FILE" | sed 's#^\./##' | sort | tr '\n' ' ')
[ "$_expected" = "db.dump manifest.json media.tar " ] \
  || die "the backup file does not hold exactly manifest.json, db.dump and media.tar. It was not made by scripts/backup.sh."

WORK="$(dirname "$FILE")/.restore-$$"
TMP_DB="scp_restore_$$"
OLD_DB="scp_previous_$$"
TMP_VOLUME="${PROJECT}_media_restore_$$"
mkdir -p "$WORK"

# State for the clean-up and the roll-back below.
STAGE=prepare          # prepare, stopped, db_swapped, media_swapping, swapped, done
KEEP_WORK=0
cleanup() {
  _code=$?
  trap - EXIT INT TERM
  if [ "$STAGE" = "swapped" ]; then
    echo "restore: the restored data stays in place. Nothing was put back." >&2
  elif [ "$STAGE" != "done" ] && [ "$STAGE" != "prepare" ]; then
    echo "restore: failed. Putting the previous data back..." >&2
    case "$STAGE" in
      media_swapping)
        docker run --rm -v "$MEDIA_VOLUME:/media" -v "$WORK:/work:ro" "$DB_IMAGE" \
          sh -c 'find /media -mindepth 1 -delete && tar -C /media -xf /work/old-media.tar' \
          >/dev/null 2>&1 || {
            KEEP_WORK=1
            echo "restore: could not put the previous media back. A copy is in $WORK/old-media.tar" >&2
          }
        ;;
    esac
    case "$STAGE" in
      db_swapped|media_swapping)
        docker compose exec -T db psql -U scp -d postgres -q \
          -c "alter database scp rename to scp_failed_restore_$$" \
          -c "alter database $OLD_DB rename to scp" >/dev/null 2>&1 \
          || echo "restore: could not rename the previous database back. It is still in the db container as $OLD_DB" >&2
        ;;
    esac
    docker compose up -d app worker >/dev/null 2>&1 || true
    echo "restore: the previous data was left in place." >&2
  elif [ "$STAGE" = "prepare" ] && [ "$_code" -ne 0 ]; then
    echo "restore: failed before anything was replaced. The current data was not changed." >&2
  fi
  docker compose exec -T db psql -U scp -d postgres -q \
    -c "drop database if exists $TMP_DB with (force)" >/dev/null 2>&1 || true
  docker volume rm -f "$TMP_VOLUME" >/dev/null 2>&1 || true
  # The safety copy of the media stays when a roll-back could not finish.
  [ "$KEEP_WORK" -eq 1 ] || rm -rf "$WORK"
  exit "$_code"
}
trap cleanup EXIT INT TERM

tar -C "$WORK" -xf "$FILE" manifest.json db.dump media.tar 2>/dev/null \
  || die "this is not a backup made by scripts/backup.sh."
check_tar "$WORK/media.tar" "media.tar inside the backup"

[ "$(field format "$WORK/manifest.json")" = "1" ] || die "unknown backup format."
[ "$(sha "$WORK/db.dump")" = "$(field db_sha256 "$WORK/manifest.json")" ] \
  || die "checksum mismatch in db.dump. The backup is damaged."
[ "$(sha "$WORK/media.tar")" = "$(field media_sha256 "$WORK/manifest.json")" ] \
  || die "checksum mismatch in media.tar. The backup is damaged."
echo "Checksums match."

# The migration count must be a whole number, or the version check below proves nothing.
BACKUP_MIG=$(field migration_count "$WORK/manifest.json")
case "$BACKUP_MIG" in
  ''|*[!0-9]*) die "the backup manifest has no valid migration_count (got '$BACKUP_MIG'). Refusing to restore it." ;;
esac
APP_MIG=$(docker compose run --rm --no-deps -T app node -e \
  "console.log(JSON.parse(require('fs').readFileSync('drizzle/meta/_journal.json','utf8')).entries.length)" \
  2>/dev/null | tail -n 1 | tr -d '\r')
case "$APP_MIG" in
  ''|*[!0-9]*) die "could not read the migration state of the running app image." ;;
esac
if [ "$BACKUP_MIG" -gt "$APP_MIG" ]; then
  die "the backup has $BACKUP_MIG migrations but this app has $APP_MIG. Update the app first, then restore."
fi

echo
echo "Backup:   $FILE"
echo "          made $(field created_at "$WORK/manifest.json"), app version $(field app_version "$WORK/manifest.json")"
echo "This will OVERWRITE:"
echo "  - the database 'scp' in the db container of project '$PROJECT'"
echo "  - the media volume '$MEDIA_VOLUME'"
echo "The app and worker will be stopped and then started again."
echo "The backup is restored into a temporary database and volume first; your current data is"
echo "replaced only if that works. Everyone must sign in again afterwards."
if [ "$YES" -ne 1 ]; then
  echo
  echo "Nothing was changed. Run again with --yes to restore."
  trap - EXIT INT TERM
  rm -rf "$WORK"
  exit 1
fi

# 2. Restore into temporary places. The current data is not touched yet.
echo "Restoring the database into a temporary database..."
docker compose exec -T db psql -U scp -d postgres -v ON_ERROR_STOP=1 -q \
  -c "drop database if exists $TMP_DB with (force)" -c "create database $TMP_DB"
docker compose exec -T db pg_restore -U scp -d "$TMP_DB" --no-owner --exit-on-error < "$WORK/db.dump" \
  || die "the database dump could not be restored."
# Sessions that ended since the backup (log out, password change) must not work again.
docker compose exec -T db psql -U scp -d "$TMP_DB" -v ON_ERROR_STOP=1 -q -c "truncate table sessions" \
  || die "the login sessions in the backup could not be removed."

echo "Restoring the media into a temporary volume..."
docker volume create "$TMP_VOLUME" >/dev/null
docker run --rm -v "$TMP_VOLUME:/media" -v "$WORK:/in:ro" "$DB_IMAGE" \
  tar -C /media -xf /in/media.tar \
  || die "the media archive could not be extracted."

# Keep a copy of the current media outside the volume so a failed swap can be undone.
docker run --rm -v "$MEDIA_VOLUME:/media:ro" -v "$WORK:/work" "$DB_IMAGE" \
  tar -C /media -cf /work/old-media.tar . \
  || die "could not make a safety copy of the current media."

# 3. Both restored cleanly. Swap.
echo "Stopping app and worker..."
STAGE=stopped
docker compose stop app worker

echo "Replacing the database..."
docker compose exec -T db psql -U scp -d postgres -v ON_ERROR_STOP=1 -q \
  -c "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('scp', '$TMP_DB') and pid <> pg_backend_pid()" >/dev/null
docker compose exec -T db psql -U scp -d postgres -v ON_ERROR_STOP=1 -q \
  -c "alter database scp rename to $OLD_DB"
STAGE=db_swapped
docker compose exec -T db psql -U scp -d postgres -v ON_ERROR_STOP=1 -q \
  -c "alter database $TMP_DB rename to scp"

echo "Replacing the media..."
STAGE=media_swapping
docker run --rm -v "$MEDIA_VOLUME:/media" -v "$TMP_VOLUME:/new:ro" "$DB_IMAGE" \
  sh -c 'find /media -mindepth 1 -delete && cp -a /new/. /media/'
# The restored data is in place from here on. A slow start of the app does not undo it.
STAGE=swapped

echo "Starting app and worker..."
docker compose up -d app worker
APP_ID=$(docker compose ps -aq app)
i=0
state=none
while [ "$i" -lt 60 ]; do
  state=$(docker inspect -f '{{.State.Health.Status}}' "$APP_ID" 2>/dev/null || echo none)
  [ "$state" = "healthy" ] && break
  i=$((i + 1))
  sleep 3
done
[ "$state" = "healthy" ] \
  || die "the restored data is in place, but the app did not become healthy. Check: docker compose logs app. The previous database is still in the db container as $OLD_DB."

# Done: the previous database is no longer needed.
STAGE=done
docker compose exec -T db psql -U scp -d postgres -q \
  -c "drop database if exists $OLD_DB with (force)" >/dev/null 2>&1 || true
echo "Restore complete. The app is healthy."
echo "Everyone must sign in again. Users and passwords are as they were in the backup: check"
echo "Settings, Users for accounts that were removed or disabled since then."
