#!/usr/bin/env bash
# Uptime and disk check (SPEC §10). Run by cron every 5 minutes
# (deploy/crontab.example). It checks /api/health on the host's loopback and the
# disk holding data/, then pings HEALTHCHECK_URL: a plain ping when all is well,
# a /fail ping (which alerts at once) when the app is down or the disk is over 80%.
# A missed ping (server off, cron broken) alerts after the check's grace time.
set -Euo pipefail
source "$(dirname "$0")/lib.sh"

HC="$(env_get HEALTHCHECK_URL)"
PORT="$(env_get PORT)"
PORT="${PORT:-8080}"
DISK_LIMIT=80

problems=()
if ! health="$(curl -fsS -m 10 "http://127.0.0.1:${PORT}/api/health")"; then
  problems+=("app not answering on 127.0.0.1:${PORT}")
elif ! grep -q '"status":"ok"' <<<"$health"; then
  problems+=("health says: $health")
fi

disk="$(df -P "$ROOT/data" | awk 'NR == 2 { sub("%", "", $5); print $5 }')"
if [ -n "$disk" ] && [ "$disk" -ge "$DISK_LIMIT" ]; then
  problems+=("disk ${disk}% full (limit ${DISK_LIMIT}%)")
fi

if [ ${#problems[@]} -gt 0 ]; then
  msg="$(printf '%s; ' "${problems[@]}")"
  log "PROBLEM: $msg"
  ping_hc "$HC" /fail "$msg"
  exit 1
fi
ping_hc "$HC" "" "ok, disk ${disk}%"
