#!/usr/bin/env bash
set -euo pipefail
umask 077

# Install these scripts in the private deployment directory. Use one Node 24 PATH
# for HTTP, builds and cron. Resolve APP_ROOT before deriving lock paths.
app=$(realpath -e -- "${1:?usage: release.sh APP_ROOT COMMAND [ARGS]}")
command=${2:?command required}
shift 2
home="${app}-deploy"
[[ -d "$home" && ! -L "$home" && $(stat -c '%u:%a' -- "$home") == "$(id -u):700" ]]
scripts=$(dirname -- "$(realpath -e -- "${BASH_SOURCE[0]}")")

case "$command" in
  job)
    task=${1:?job name required}
    case "$task" in
      stocks) npm_script=sync:stocks:scheduled ;;
      clients) npm_script=sync:clients:scheduled ;;
      outbox) npm_script=notifications:admin:scheduled ;;
      mailings) npm_script=mailings:scheduled ;;
      *) exit 2 ;;
    esac
    exec 8>"$home/jobs.lock"
    if ! flock -s -w 5 8 || [[ -e "$home/pending.json" ]]; then
      printf '%s release transition pending; deferred %s\n' "$(date -Is)" "$task"
      exit 75
    fi
    exec 9>"$home/job-$task.lock"
    if ! flock -n 9; then
      printf '%s previous run active; deferred %s\n' "$(date -Is)" "$task"
      exit 75
    fi
    release_dir=$(node "$scripts/release.mjs" "$app" cwd)
    cd "$release_dir"
    exec npm run "$npm_script"
    ;;
  check)
    # Read-only: verifies the serving release over HTTPS, takes no locks.
    exec node "$scripts/release.mjs" "$app" check "$@"
    ;;
  build|build-artifact|import-artifact|import-legacy-static|activate|rollback|recover)
    exec 7>"$home/deploy.lock"
    flock -n 7
    if [[ "$command" == build || "$command" == build-artifact ]]; then
      exec timeout --signal=TERM --kill-after=30s "${HAIRSHOP_BUILD_TIMEOUT:-25m}" \
        node "$scripts/release.mjs" "$app" "$command" "$@"
    fi
    if [[ "$command" == import-legacy-static || "$command" == import-artifact ]]; then
      exec node "$scripts/release.mjs" "$app" "$command" "$@"
    fi
    exec 8>"$home/jobs.lock"
    if ! flock -x -w "${HAIRSHOP_JOB_DRAIN_SECONDS:-60}" 8; then
      printf '%s background job still running; %s not started (HAIRSHOP_JOB_DRAIN_SECONDS)\n' "$(date -Is)" "$command" >&2
      exit 1
    fi
    exec node "$scripts/release.mjs" "$app" "$command" "$@"
    ;;
  *) exit 2 ;;
esac
