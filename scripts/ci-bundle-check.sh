#!/usr/bin/env bash
# Runs the publish bundle (apps/cli/dist) the way an installed cronbot runs:
# `--help`, then `daemon` for a few seconds on a free port with throwaway
# state, checking /v1/health, the bundled web UI at /ui/ and a tick from the
# bundled tick worker. The worker and web paths are relative to the bundle's
# own files, so only running the bundle tests them. It runs from a copy of
# the package outside the repo, as npm installs it, so the daemon cannot fall
# back to the repo's apps/web build.
#
# Run it after: npm run build:publish --workspace apps/cli
# It never touches real state: HOME, the config and state dirs are temporary,
# notifications are off, and hc / herdr-app are the testkit stubs.
set -euo pipefail

cd "$(dirname "$0")/.."
if [ ! -f apps/cli/dist/main.js ]; then
  echo "no apps/cli/dist/main.js; run: npm run build:publish --workspace apps/cli" >&2
  exit 1
fi

tmp="$(mktemp -d)"
pid=""
cleanup() {
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $1" >&2
  echo "--- daemon output" >&2
  cat "$tmp/daemon.log" >&2 || true
  exit 1
}

# The package as installed: its files, with the repo's node_modules for its
# runtime dependencies (better-sqlite3 and the rest stay external to the bundle).
mkdir -p "$tmp/pkg"
cp -R apps/cli/dist apps/cli/package.json "$tmp/pkg/"
[ -d apps/cli/skills ] && cp -R apps/cli/skills "$tmp/pkg/"
ln -s "$PWD/node_modules" "$tmp/pkg/node_modules"
MAIN="$tmp/pkg/dist/main.js"

echo "--- cronbot --help"
node "$MAIN" --help >/dev/null
echo "ok"

port="$(node -e '
  const s = require("node:net").createServer();
  s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });
')"
mkdir -p "$tmp/home" "$tmp/config" "$tmp/state"
stubs="$PWD/packages/testkit/stubs"
printf '[serve]\nport = %s\n' "$port" >"$tmp/config/config.toml"

echo "--- cronbot daemon on 127.0.0.1:$port"
(
  export HOME="$tmp/home"
  export CRONBOT_CONFIG_DIR="$tmp/config"
  export CRONBOT_STATE_DIR="$tmp/state"
  export CRONBOT_NOTIFY=off
  export CRONBOT_HC_BIN="$stubs/hc" CRONBOT_HERDR_APP_BIN="$stubs/herdr-app"
  export STUB_LOG="$tmp/stub-calls.jsonl" STUB_HC_LIVE_FILE="$tmp/stub-live.json"
  # The bundled web UI (dist/web), not one named from outside.
  unset CRONBOT_WEB_DIR XDG_CONFIG_HOME XDG_STATE_HOME CRONBOT_RUN
  exec node "$MAIN" daemon
) >"$tmp/daemon.log" 2>&1 &
pid=$!

base="http://127.0.0.1:$port"
for _ in $(seq 1 100); do
  kill -0 "$pid" 2>/dev/null || fail "the daemon exited"
  if curl -fsS "$base/v1/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -fsS "$base/v1/health" >/dev/null 2>&1 || fail "no /v1/health within 20 s"
echo "ok: /v1/health"

curl -fsS "$base/ui/" | grep -q 'q-app' || fail "GET /ui/ is not the built web UI"
echo "ok: /ui/ serves the bundled web UI"

# The worker posts its first tick's end; the daemon logs it either way.
for _ in $(seq 1 100); do
  kill -0 "$pid" 2>/dev/null || fail "the daemon exited"
  if grep -Eq 'first tick finished|tick failed:' "$tmp/daemon.log"; then break; fi
  sleep 0.2
done
grep -Eq 'first tick finished|tick failed:' "$tmp/daemon.log" ||
  fail "the bundled tick worker did not finish a tick within 20 s"
echo "ok: the bundled tick worker ticked"

# /mcp in the bundle: the inlined SDK answers initialize and tools/list for the
# bearer token, and both tools are listed.
token="$(tr -d '\n' <"$tmp/state/serve.token")"
mcp_post() {
  curl -sS -o "$tmp/mcp.out" -w '%{http_code}' -X POST "$base/mcp" \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' -d "$1"
}
code="$(mcp_post '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"bundle-check","version":"0"}}}')"
[ "$code" = 200 ] || fail "POST /mcp initialize answered $code"
code="$(mcp_post '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')"
[ "$code" = 200 ] || fail "POST /mcp tools/list answered $code"
grep -q '"list_jobs"' "$tmp/mcp.out" && grep -q '"add_job"' "$tmp/mcp.out" ||
  fail "POST /mcp tools/list did not name list_jobs and add_job"
echo "ok: /mcp initialize and tools/list in the bundle"

kill "$pid"
wait "$pid" 2>/dev/null || true
pid=""
echo "bundle check passed"
