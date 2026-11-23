#!/usr/bin/env bash
# Nightly backup (SPEC §10). Run by cron at 03:30 server time (deploy/crontab.example):
#   1. a consistent SQLite snapshot made inside the container (SQLite backup API),
#      checked with PRAGMA integrity_check;
#   2. gzipped and copied to the encrypted rclone remote as db/daily/tracker-YYYY-MM-DD.db.gz,
#      and on Sundays also db/weekly/tracker-YYYY-Www.db.gz;
#   3. photos copied incrementally to photos/ on the same remote (only new files move);
#   4. old copies pruned: 14 daily and 8 weekly are kept;
#   5. a ping to the healthcheck when it worked, a /fail ping when it didn't.
#
# Needs: docker compose, rclone with an encrypted (crypt) remote, gzip, curl.
# Settings in .env: BACKUP_REMOTE (e.g. "tracker-crypt:"), BACKUP_HEALTHCHECK_URL
# (falls back to HEALTHCHECK_URL). Usage: scripts/backup.sh
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

REMOTE="$(env_get BACKUP_REMOTE)"
HC="$(env_get BACKUP_HEALTHCHECK_URL)"
[ -n "$HC" ] || HC="$(env_get HEALTHCHECK_URL)"
KEEP_DAILY=14
KEEP_WEEKLY=8

fail() {
  log "backup FAILED: $*"
  ping_hc "$HC" /fail "backup failed: $*"
  exit 1
}
trap 'fail "line $LINENO: $BASH_COMMAND"' ERR

[ -n "$REMOTE" ] || fail "BACKUP_REMOTE is not set in .env"
command -v rclone >/dev/null || fail "rclone is not installed"
REMOTE="${REMOTE%/}"
case "$REMOTE" in *:) ;; *) REMOTE="$REMOTE/" ;; esac

DAY="$(date +%F)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

log "snapshot"
# Written by the container (uid 1000) into the data volume, then read from the host.
docker compose exec -T app node dist/cli/backup.js /data/backups/tracker.db >"$WORK/check.json"
log "check: $(cat "$WORK/check.json")"
gzip -c data/backups/tracker.db >"$WORK/tracker-$DAY.db.gz"

log "upload to ${REMOTE}db/daily/"
rclone copyto "$WORK/tracker-$DAY.db.gz" "${REMOTE}db/daily/tracker-$DAY.db.gz"
if [ "$(date +%u)" = 7 ]; then
  WEEK="$(date +%G-W%V)"
  log "weekly copy $WEEK"
  rclone copyto "$WORK/tracker-$DAY.db.gz" "${REMOTE}db/weekly/tracker-$WEEK.db.gz"
fi

if [ -d data/photos ]; then
  log "photos (incremental)"
  # copy never deletes on the remote; photos are never deleted in the app either.
  rclone copy data/photos "${REMOTE}photos" --exclude 'tmp/**'
fi

prune() {
  local dir="$1" keep="$2"
  { rclone lsf "${REMOTE}db/$dir" --files-only 2>/dev/null || true; } | sort | head -n "-$keep" |
    while read -r f; do
      [ -n "$f" ] || continue
      log "prune db/$dir/$f"
      rclone deletefile "${REMOTE}db/$dir/$f"
    done
}
prune daily "$KEEP_DAILY"
prune weekly "$KEEP_WEEKLY"

SIZE="$(du -h "$WORK/tracker-$DAY.db.gz" | cut -f1)"
log "backup ok ($SIZE)"
ping_hc "$HC" "" "backup ok $DAY ($SIZE)"
