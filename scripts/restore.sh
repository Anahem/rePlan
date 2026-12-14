#!/usr/bin/env bash
# Restore test (SPEC §10): fetches a backup into a temporary folder and checks it
# with PRAGMA integrity_check, without touching the live data. Run once after
# setup and then monthly.
#
#   scripts/restore.sh                         # latest daily backup on the remote
#   scripts/restore.sh tracker-2026-12-01.db.gz  # a named daily backup
#   scripts/restore.sh --file /path/to/tracker-2026-12-01.db.gz
#   scripts/restore.sh --list                  # what the remote holds
#
# Add --apply to replace the live database with the checked copy (disaster
# recovery): the app is stopped, the current file is kept as
# data/tracker.db.before-restore-<time>, and the app is started again.
#
# A failure sends a /fail ping to BACKUP_HEALTHCHECK_URL (else HEALTHCHECK_URL), so the
# monthly cron run alerts by email instead of only writing to logs/restore.log.
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

HC="$(env_get BACKUP_HEALTHCHECK_URL)"
[ -n "$HC" ] || HC="$(env_get HEALTHCHECK_URL)"
fail() {
  trap - ERR
  log "restore test FAILED: $*"
  ping_hc "$HC" /fail "restore test failed: $*"
  exit 1
}
trap 'fail "line $LINENO: $BASH_COMMAND"' ERR

REMOTE="$(env_get BACKUP_REMOTE)"
REMOTE="${REMOTE%/}"
case "$REMOTE" in *:) ;; '') ;; *) REMOTE="$REMOTE/" ;; esac

APPLY=0
FILE=""
NAME=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --file) FILE="$2"; shift ;;
    --list)
      [ -n "$REMOTE" ] || fail "BACKUP_REMOTE is not set in .env"
      echo "daily:";  rclone lsl "${REMOTE}db/daily"  | sort -k4
      echo "weekly:"; rclone lsl "${REMOTE}db/weekly" | sort -k4
      exit 0 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) NAME="$1" ;;
  esac
  shift
done

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# The check runs in the app image as uid 1000, which must be able to read and
# write next to the file (SQLite makes a -shm file for a WAL database).
chmod 777 "$WORK"

if [ -n "$FILE" ]; then
  cp "$FILE" "$WORK/backup.db.gz"
  NAME="$(basename "$FILE")"
else
  [ -n "$REMOTE" ] || fail "BACKUP_REMOTE is not set in .env"
  if [ -z "$NAME" ]; then
    NAME="$(rclone lsf "${REMOTE}db/daily" --files-only | sort | tail -n 1)"
    [ -n "$NAME" ] || fail "no daily backups on ${REMOTE}db/daily"
  fi
  log "fetch db/daily/$NAME"
  rclone copyto "${REMOTE}db/daily/$NAME" "$WORK/backup.db.gz"
fi

case "$NAME" in
  *.gz) gunzip -c "$WORK/backup.db.gz" >"$WORK/tracker.db" ;;
  *) mv "$WORK/backup.db.gz" "$WORK/tracker.db" ;;
esac
chmod 666 "$WORK/tracker.db"

log "check $NAME"
docker run --rm --network none -v "$WORK:/restore" --entrypoint node "$IMAGE" \
  dist/cli/check-db.js /restore/tracker.db
log "restore test passed: $NAME"

if [ "$APPLY" = 1 ]; then
  STAMP="$(date +%Y%m%d-%H%M%S)"
  read -r -p "Replace the live database with $NAME? Type 'restore' to go on: " answer
  [ "$answer" = restore ] || { echo "Stopped; nothing changed."; exit 1; }
  log "stop app"
  docker compose stop app
  # File moves run as uid 1000 inside the image, which owns the data folder.
  docker run --rm --network none -v "$ROOT/data:/data" -v "$WORK:/restore" --entrypoint sh "$IMAGE" -c "
    set -e
    for f in tracker.db tracker.db-wal tracker.db-shm; do
      [ -e /data/\$f ] && mv /data/\$f /data/\$f.before-restore-$STAMP || true
    done
    cp /restore/tracker.db /data/tracker.db
  "
  log "start app"
  docker compose up -d app
  log "restored $NAME; the old file is data/tracker.db.before-restore-$STAMP"
fi
