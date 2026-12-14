#!/usr/bin/env bash
# One-command deploy on the VPS (deploy/SETUP.md "Updates", DECISIONS.md #91).
#
#   scripts/deploy.sh            # pull main, build, snapshot, restart, health check
#   scripts/deploy.sh --rebuild  # the same, even when the running app is already current
#   scripts/deploy.sh --check    # only the health check of what is running now
#
# From the PC (PowerShell or any terminal):
#   ssh -t anahem@tracker /srv/tracker/scripts/deploy.sh
#
# What it does, stopping at the first problem with a message that says what failed:
#   1. refuses to run twice at once, off the main branch, or with local edits to tracked files;
#   2. git pull --ff-only from GitHub, then runs the new copy of this script;
#   3. builds the image while the old app keeps serving (install and build happen in Docker);
#   4. when the code changed, saves a checked snapshot of the database in
#      data/backups/pre-deploy-<old commit>.db (the last 3 are kept);
#   5. restarts the app (migrations run on start) and waits until it is healthy and
#      reports the new commit;
#   6. prints a Deployments row for PROGRESS.md and appends everything to logs/deploy.log.
# Safe to rerun: with nothing new and a healthy app on the current commit it changes nothing.
#
# Everything runs inside main(), so a git pull that changes this file can't confuse the
# running copy.

main() {
  set -Eeuo pipefail
  # shellcheck source=lib.sh
  source "$(dirname "$0")/lib.sh"

  local mode=deploy old=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --rebuild) mode=rebuild ;;
      --check) mode=check ;;
      --pulled) old="$2"; shift ;; # internal: set by the copy that ran git pull
      -h | --help) sed -n '2,24p' "$0"; return 0 ;;
      *) echo "Unknown option: $1 (try --help)" >&2; return 2 ;;
    esac
    shift
  done

  local port
  port="$(env_get PORT)"
  port="${port:-8080}"

  if [ "$mode" = check ]; then
    health_check "$(git rev-parse --short HEAD)" 10
    return
  fi

  if [ -z "${DEPLOY_STARTED:-}" ]; then
    export DEPLOY_STARTED=1
    mkdir -p "$ROOT/logs"
    # Keep a copy of the output: the SSH session may drop.
    exec > >(tee -a "$ROOT/logs/deploy.log") 2>&1
    exec 9>"$ROOT/logs/.deploy.lock"
    flock -n 9 || die "another deploy is running (logs/deploy.log)"
    log "=== deploy started by $(id -un) on $(hostname) ==="
    trap 'die "line $LINENO: $BASH_COMMAND"' ERR
    preflight
    old="$(git rev-parse --short HEAD)"
    log "pull from GitHub (now at $old)"
    git fetch --quiet origin main || die "git fetch failed (network or deploy key?)"
    git merge --ff-only --quiet FETCH_HEAD ||
      die "main on the server has commits GitHub doesn't; never commit on the server"
    # Run the copy we just pulled, so its newest steps apply.
    local args=(--pulled "$old")
    [ "$mode" = rebuild ] && args+=(--rebuild)
    exec "$ROOT/scripts/deploy.sh" "${args[@]}"
  fi

  trap 'die "line $LINENO: $BASH_COMMAND"' ERR
  local new running
  new="$(git rev-parse --short HEAD)"
  # Compare with what is actually running, not with the old checkout: after a failed
  # deploy the code is already pulled but the old app may still be serving.
  running="$(running_commit)"
  if [ -n "$running" ] && git cat-file -e "$running^{commit}" 2>/dev/null; then
    old="$running"
  fi
  [ -n "$old" ] || old="$new"

  if [ "$running" = "$new" ] && [ "$mode" != rebuild ]; then
    log "already up to date: $new is running and healthy; nothing to do (--rebuild forces)"
    return 0
  fi

  if [ "$old" != "$new" ]; then
    log "running $old; new commits:"
    git log --oneline "$old..$new" | sed 's/^/    /'
  else
    log "rebuilding $new"
  fi

  log "build image (the running app keeps serving)"
  GIT_COMMIT="$new" docker compose build app || die "image build failed; the old app is still running"

  if [ "$running" != "$new" ] && app_running; then
    log "snapshot database to data/backups/pre-deploy-$old.db"
    if ! docker compose exec -T app node dist/cli/backup.js "/data/backups/pre-deploy-$old.db"; then
      # A healthy app must give a snapshot; a broken one may not, and the deploy may be its fix.
      [ -z "$running" ] || die "pre-deploy snapshot failed; nothing restarted, the old app is still running"
      log "WARNING: no pre-deploy snapshot (the app was not healthy); the nightly backup is the fallback"
    fi
    docker compose exec -T app sh -c \
      'ls -1t /data/backups/pre-deploy-*.db 2>/dev/null | tail -n +4 | xargs -r rm -f'
  fi

  log "restart app (migrations run on start)"
  GIT_COMMIT="$new" docker compose up -d app || die "docker compose up failed"

  health_check "$new" 90

  log "remove old images"
  docker image prune -f >/dev/null || log "image prune failed (not fatal)"

  local migrations
  migrations="$(git diff --name-only "$old" "$new" -- 'apps/server/drizzle/*.sql' |
    xargs -r -n1 basename | sed 's/\.sql$//' | paste -sd, - | sed 's/,/, /g')"
  log "deploy ok: $new"
  echo
  echo "Row for PROGRESS.md -> Deployments (add the changes in words):"
  echo "| $(TZ=Asia/Kolkata date '+%F %H:%M IST') | \`$new\` | $(git log --no-merges --format=%s -1 "$new") | ${migrations:-none} | healthy |"
}

die() {
  trap - ERR
  log "DEPLOY FAILED: $*"
  exit 1
}

preflight() {
  [ -f "$ROOT/.env" ] || die ".env is missing in $ROOT (deploy/SETUP.md step 7)"
  command -v docker >/dev/null || die "docker is not installed"
  docker info >/dev/null 2>&1 || die "can't reach Docker: is $(id -un) in the docker group?"
  # A ~/.docker left owned by root (by an earlier 'sudo docker ...') makes the image build
  # fail with "permission denied" (2026-12-14). Catch it before pulling.
  local dcfg="${DOCKER_CONFIG:-$HOME/.docker}"
  if [ -e "$dcfg" ] && [ -n "$(find "$dcfg" ! -user "$(id -u)" -print -quit 2>/dev/null)" ]; then
    die "$dcfg has files not owned by $(id -un) (left by 'sudo docker'?), so the build would fail.
    Fix once with: sudo chown -R $(id -un):$(id -gn) $dcfg   then run the deploy again"
  fi
  local branch
  branch="$(git symbolic-ref --quiet --short HEAD || echo '(detached)')"
  [ "$branch" = main ] || die "the server is on '$branch', not main: run 'git checkout main' first"
  if ! git diff --quiet || ! git diff --cached --quiet; then
    git status --short --untracked-files=no
    die "files tracked by git were edited on the server (above). Changes go through GitHub;
    to drop them: git stash (keeps a copy) or git checkout -- <file>"
  fi
}

app_running() {
  [ -n "$(docker compose ps --status running -q app 2>/dev/null)" ]
}

# running_commit: the commit the healthy app reports, or nothing.
running_commit() {
  local body
  body="$(curl -fsS -m 5 "http://127.0.0.1:${port}/api/health" 2>/dev/null)" || return 0
  grep -q '"status":"ok"' <<<"$body" || return 0
  sed -n 's/.*"version":"[^"+]*+\([0-9a-f]*\)".*/\1/p' <<<"$body"
}

# running_version_is COMMIT: the app answers healthy and reports COMMIT.
running_version_is() {
  local body
  body="$(curl -fsS -m 5 "http://127.0.0.1:${port}/api/health" 2>/dev/null)" || return 1
  grep -q '"status":"ok"' <<<"$body" && grep -q "\"version\":\"[^\"]*+$1\"" <<<"$body"
}

# health_check COMMIT TRIES: waits (2 s a try) for the container to be healthy and for
# /api/health to report COMMIT. On failure prints the app's last log lines.
health_check() {
  local want="$1" tries="$2" id state health body
  log "health check (expecting commit $want)"
  for ((i = 1; i <= tries; i++)); do
    id="$(docker compose ps -q app 2>/dev/null || true)"
    if [ -n "$id" ]; then
      state="$(docker inspect -f '{{.State.Status}}' "$id" 2>/dev/null || echo missing)"
      health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id" 2>/dev/null || true)"
      case "$state" in
        restarting | exited | dead) fail_health "container is $state" ;;
      esac
      [ "$health" = unhealthy ] && fail_health "Docker marks the container unhealthy"
      if [ "$health" = healthy ] && running_version_is "$want"; then
        body="$(curl -fsS -m 5 "http://127.0.0.1:${port}/api/health")"
        log "healthy: $body"
        return 0
      fi
    fi
    sleep 2
  done
  fail_health "not healthy on commit $want after $((tries * 2)) s (docker: ${state:-none}/${health:-none})"
}

fail_health() {
  echo "----- last 60 lines of the app log -----"
  docker compose logs --no-color --tail 60 app || true
  echo "----------------------------------------"
  echo "To go back to the code that ran before, see deploy/SETUP.md -> Updates -> If a deploy fails."
  die "$*"
}

main "$@"
exit $?
