# Shared helpers for the host scripts (backup.sh, restore.sh, monitor.sh).
# Sourced, not run. Values come from the environment first, then from .env.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# env_get NAME: the value of NAME from the environment, else from .env (no quotes).
env_get() {
  local name="$1" value="${!1:-}"
  if [ -z "$value" ] && [ -f "$ROOT/.env" ]; then
    value="$(grep -E "^${name}=" "$ROOT/.env" | tail -n 1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//')"
  fi
  printf '%s' "$value"
}

log() { printf '%s %s\n' "$(date '+%F %T %Z')" "$*"; }

# ping URL SUFFIX MESSAGE: tells healthchecks.io (or similar) how a run went.
# SUFFIX is "" for success, "/fail" for failure, "/start" for a start signal.
ping_hc() {
  local url="$1" suffix="$2" msg="${3:-}"
  [ -n "$url" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null --data-raw "$msg" "${url}${suffix}" || log "ping to healthcheck failed"
}

# The app image, as compose names it (deploy/docker-compose.yml).
IMAGE="tracker:latest"
