#!/usr/bin/env bash
# Part of `make check`: build the production image and start the API and the worker
# from docker-compose.prod.yml with no network. Fails if either does not come up, or
# tries to fetch anything while starting or taking a job, or sends a current model
# less than its full output limit.
#
# Not covered: a program that ignores the proxy variables and carries on when its
# fetch fails (it still cannot get out, so it fails here only if it matters to the
# start); the image's own CMD and the dev compose commands (only the production
# commands are run); what a site build, preview or resume PDF fetches while it runs
# (web fonts); and the build itself, which needs the network.
#
# The build needs the network. Everything it starts is removed again, and the tag of
# the image it built (the layer cache stays).
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
export CHECK_DIR="$root/src-api/docker/check"
project="vitae-imagecheck-$$"
# A tag of its own, so that another checkout's check cannot swap the image under this one.
export CHECK_IMAGE="vitae-api:imagecheck-$$"
work="$(mktemp -d)"

# Throwaway values; the repository's .env is not read.
cat > "$work/env" <<'EOF'
POSTGRES_PASSWORD=imagecheck
JWT_SECRET=imagecheck-jwt-secret-not-used-anywhere-else
SECRET_KEY=imagecheck-secret-key-not-used-anywhere-else
SITE_URL=http://sites.invalid
ADMIN_URL=http://admin.invalid
EOF

compose() {
    docker compose --project-directory "$root" -p "$project" --env-file "$work/env" \
        -f "$root/docker-compose.prod.yml" -f "$CHECK_DIR/compose.override.yml" "$@"
}

cleanup() {
    status=$?
    if [ "$status" -ne 0 ]; then
        echo "--- image check failed; last container logs:"
        compose logs --no-color --tail=40 vitae-api vitae-worker sink 2>/dev/null || true
    fi
    compose down -v --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$CHECK_IMAGE" >/dev/null 2>&1 || true
    rm -rf "$work"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

echo "image check: building"
if ! docker build --load -f "$root/src-api/Dockerfile" -t "$CHECK_IMAGE" "$root" > "$work/build.log" 2>&1; then
    tail -n 40 "$work/build.log"
    exit 1
fi

echo "image check: starting with no network"
if ! compose up -d --wait --wait-timeout 120 sink vitae-api vitae-worker > "$work/up.log" 2>&1; then
    tail -n 20 "$work/up.log"
    echo "the API or the worker did not start"
    exit 1
fi
echo "ok: the API answers healthy"

compose logs --no-color vitae-api > "$work/api.log"
grep -q "Database migrations applied successfully" "$work/api.log" \
    || { echo "the migration at start did not run"; exit 1; }
echo "ok: the migration at start ran"

compose exec -T -e PYTHONPATH=/app vitae-api uv run python /check/inside.py

# The Makefile's operator commands go through `uv run` too.
compose exec -T vitae-api uv run alembic current >/dev/null

compose logs --no-color sink > "$work/sink.log"
if grep -q "REQUEST" "$work/sink.log"; then
    echo "something tried to reach out:"
    grep "REQUEST" "$work/sink.log" | sort | uniq -c
    exit 1
fi
echo "ok: nothing tried to reach out"

# The silence above means something only if the proxy does record a request.
compose exec -T vitae-api python -c '
import urllib.request
try:
    urllib.request.urlopen("http://canary.invalid/", timeout=10)
except Exception:
    pass'
compose logs --no-color sink > "$work/sink.log"
grep -q "REQUEST GET http://canary.invalid/" "$work/sink.log" \
    || { echo "the logging proxy recorded nothing, so this check proves nothing"; exit 1; }
echo "image check passed"
