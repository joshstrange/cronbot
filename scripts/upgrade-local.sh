#!/usr/bin/env bash
# Installs a published cronbot version on this machine and restarts the daemon on it. For someone, or a pipeline, who
# runs cronbot from npm: run it after scripts/release.sh has pushed a tag (its last line, "release: vX.Y.Z", names it).
#
#   upgrade-local.sh <version> [--force]
#
#   <version>   The version to install, 0.1.4 or v0.1.4.
#   --force     Install over a dev build too (see below).
#
# What it does:
#   1. Waits, up to 30 minutes, until npm has cronbot@<version>. The Publish workflow runs CI on both OSes before it
#      publishes, so the version appears some minutes after the tag.
#   2. Leaves a dev build alone: if the installed launcher or service runs cronbot from somewhere that isn't an npm
#      install (a git checkout, which `node apps/cli/dist/main.js install` sets up), it changes nothing, says which
#      build is running, and exits 0. --force installs over it.
#   3. npm install -g cronbot@<version>, then `install --skill` from the new package's own dist/main.js (by absolute
#      path, whichever cronbot is first on PATH), which repoints the launcher and the service and restarts the daemon.
#   4. Checks the daemon came back: its /v1/health on the configured port answers ok and reports <version>.
#      Otherwise it fails, naming the version to go back to.
#   5. Ends with one line: "upgraded: X -> Y", "skipped: dev build at <path>", or "failed: ...".
#
# Node and npm: NODE and NPM from the environment, else the ones on PATH; it says which it used. A service account
# without nvm loaded needs them set, or on PATH.
# State and config: CRONBOT_STATE_DIR and CRONBOT_CONFIG_DIR, as for cronbot itself.
# Timing, for tests: UPGRADE_WAIT_SECONDS (1800), UPGRADE_POLL_SECONDS (15), UPGRADE_HEALTH_SECONDS (60).
set -euo pipefail

say() { printf '%s\n' "$*"; }
fail() {
	local line
	for line in "${@:2}"; do printf '  %s\n' "$line" >&2; done
	printf 'failed: %s\n' "$1"
	exit 1
}
usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; }

VERSION="" FORCE=false
while (($#)); do
	case "$1" in
	--force) FORCE=true ;;
	-h | --help)
		usage
		exit 0
		;;
	-*) fail "unknown argument: $1" "Run scripts/upgrade-local.sh --help for the forms it takes." ;;
	*)
		[[ -z "$VERSION" ]] || fail "one version only (got $VERSION and $1)"
		VERSION=${1#v}
		;;
	esac
	shift
done
[[ -n "$VERSION" ]] || {
	usage
	exit 1
}
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || fail "not a version: $VERSION"

# Node and npm ---------------------------------------------------------------------------------------------------------
NODE=${NODE:-$(command -v node || true)}
NPM=${NPM:-$(command -v npm || true)}
[[ -n "$NODE" && -x "$NODE" ]] || fail "no node found" "Set NODE=/path/to/node, or put node on PATH."
[[ -n "$NPM" && -x "$NPM" ]] || fail "no npm found" "Set NPM=/path/to/npm, or put npm on PATH."
say "using node $NODE, npm $NPM"
# npm's own scripts run `node` from PATH: make it the one chosen.
PATH="$(dirname "$NODE"):$PATH"
export PATH

# Where cronbot keeps things: the same rules as packages/core/src/paths.ts ------------------------------------------
STATE_DIR=${CRONBOT_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/cronbot}
CONFIG_DIR=${CRONBOT_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/cronbot}
[[ "$STATE_DIR" == /* && "$CONFIG_DIR" == /* ]] || fail "the state and config directories must be absolute paths" "$STATE_DIR" "$CONFIG_DIR"

real() { "$NODE" -e 'try{console.log(require("fs").realpathSync(process.argv[1]))}catch{console.log(process.argv[1])}' "$1"; }
unescape() { sed -E 's/\\(.)/\1/g'; }
pkg_version() { "$NODE" -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version)}catch{}' "$1"; }

# The cronbot entry the launcher, the LaunchAgent and the systemd unit run (those that exist), one per line.
running_entries() {
	local f
	f=$STATE_DIR/bin/cronbot
	if [[ -f "$f" ]]; then
		sed -nE 's/^exec "(([^"\\]|\\.)*)" "(([^"\\]|\\.)*)".*/\3/p' "$f" | tail -n 1 | unescape
	fi
	f=$HOME/Library/LaunchAgents/com.cronbot.daemon.plist
	if [[ -f "$f" ]]; then
		awk '/<key>ProgramArguments<\/key>/ {on=1; next} on && /<\/array>/ {exit} on && /<string>/ {n++; if (n==2) print}' "$f" |
			sed -E 's|.*<string>(.*)</string>.*|\1|; s/&lt;/</g; s/&gt;/>/g; s/&quot;/"/g; s/&amp;/\&/g'
	fi
	f=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/cronbot.service
	if [[ -f "$f" ]]; then
		sed -nE 's/^ExecStart=("([^"\\]|\\.)*"|[^ ]+) ("([^"\\]|\\.)*"|[^ ]+).*/\3/p' "$f" | tail -n 1 |
			sed -E 's/^"(.*)"$/\1/' | unescape
	fi
}

# The version that is installed now, to name it if the upgrade has to be undone.
GLOBAL_ROOT=$("$NPM" root -g 2>/dev/null) || fail "npm root -g failed" "Is $NPM working?"
PREVIOUS=""
entries=$(running_entries)
if [[ -n "$entries" ]]; then
	entry=$(printf '%s\n' "$entries" | head -n 1)
	PREVIOUS=$(pkg_version "$(dirname "$entry")/../package.json")
fi
[[ -n "$PREVIOUS" ]] || PREVIOUS=$(pkg_version "$GLOBAL_ROOT/cronbot/package.json")

# 1. Wait for npm ----------------------------------------------------------------------------------------------------
wait_for_npm() {
	local deadline=$((SECONDS + ${UPGRADE_WAIT_SECONDS:-1800})) found
	while :; do
		found=$("$NPM" view "cronbot@$VERSION" version 2>/dev/null | tail -n 1 || true)
		[[ "$found" == "$VERSION" ]] && return 0
		((SECONDS < deadline)) || return 1
		say "waiting for npm to have cronbot@$VERSION..."
		sleep "${UPGRADE_POLL_SECONDS:-15}"
	done
}
wait_for_npm || fail "cronbot@$VERSION never appeared on npm" \
	"The Publish workflow publishes it after CI passes on both OSes: check its run on GitHub." \
	"Still on ${PREVIOUS:-no version}; nothing was changed."
say "npm has cronbot@$VERSION"

# 2. A dev build is left alone ---------------------------------------------------------------------------------------
if ! $FORCE && [[ -n "$entries" ]]; then
	while IFS= read -r entry; do
		resolved=$(real "$entry")
		if [[ "$resolved" != *"/node_modules/cronbot/"* ]]; then
			say "the running cronbot is a dev build ($resolved), not an npm install; leaving it alone."
			say "To switch to the npm release anyway: scripts/upgrade-local.sh $VERSION --force"
			say "skipped: dev build at $resolved"
			exit 0
		fi
	done <<<"$entries"
fi

# 3. Install ---------------------------------------------------------------------------------------------------------
"$NPM" install -g "cronbot@$VERSION" || fail "npm install -g cronbot@$VERSION failed" "Still on ${PREVIOUS:-no version}."
MAIN=$("$NPM" root -g)/cronbot/dist/main.js
[[ -f "$MAIN" ]] || fail "$MAIN isn't there after the install" "Still on ${PREVIOUS:-no version}, or broken: check with cronbot doctor."
INSTALLED=$(pkg_version "$(dirname "$MAIN")/../package.json")
[[ "$INSTALLED" == "$VERSION" ]] || fail "npm installed ${INSTALLED:-nothing} at $MAIN, not $VERSION"
undo_hint() {
	if [[ -n "$PREVIOUS" ]]; then
		say "To go back to $PREVIOUS: $NPM install -g cronbot@$PREVIOUS && $NODE \$($NPM root -g)/cronbot/dist/main.js install --skill" >&2
	fi
}
"$NODE" "$MAIN" install --skill || {
	undo_hint
	fail "cronbot install --skill failed" "The previous version was ${PREVIOUS:-unknown}."
}

# 4. Is the daemon back, on this version? -----------------------------------------------------------------------------
serve_value() { # serve_value port|hosts: the line's value from config.toml's [serve] table
	local f=$CONFIG_DIR/config.toml
	[[ -f "$f" ]] || return 0
	awk -v key="$1" '
		/^[[:space:]]*\[/ { insec = ($0 ~ /^[[:space:]]*\[serve\][[:space:]]*(#.*)?$/); next }
		insec && $0 ~ "^[[:space:]]*" key "[[:space:]]*=" { sub(/^[^=]*=[[:space:]]*/, ""); sub(/[[:space:]]*#.*$/, ""); print; exit }
	' "$f"
}
PORT=$(serve_value port)
PORT=${PORT:-7477}
HOST=$(serve_value hosts | grep -o '"[^"]*"' | head -n 1 | tr -d '"' || true)
case "$HOST" in "" | 0.0.0.0 | "::") HOST=127.0.0.1 ;; esac
[[ "$HOST" != *:* ]] || HOST="[$HOST]"
[[ "$PORT" =~ ^[0-9]+$ ]] || fail "the config's [serve] port isn't a number: $PORT"
URL=http://$HOST:$PORT/v1/health

health_version() { # prints the reported version when the daemon answers ok
	local body
	body=$(curl -fsS --max-time 5 "$URL" 2>/dev/null) || return 1
	printf '%s' "$body" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const h=JSON.parse(s);if(h.ok===true){console.log(h.version??"");}else process.exit(1)}catch{process.exit(1)}})'
}
deadline=$((SECONDS + ${UPGRADE_HEALTH_SECONDS:-60}))
reported=""
healthy=false
while :; do
	if reported=$(health_version); then
		healthy=true
		[[ "$reported" == "$VERSION" ]] && break
	fi
	((SECONDS < deadline)) || break
	sleep 2
done
if [[ "$reported" != "$VERSION" ]]; then
	undo_hint
	if $healthy; then
		fail "the daemon at $URL is up but reports ${reported:-no version}, not $VERSION" \
			"The previous version was ${PREVIOUS:-unknown}. Check the service and $STATE_DIR/cronbot.log."
	fi
	fail "the daemon didn't answer ok at $URL within ${UPGRADE_HEALTH_SECONDS:-60}s after installing $VERSION" \
		"The previous version was ${PREVIOUS:-unknown}. Check cronbot doctor and $STATE_DIR/cronbot.log."
fi

# 5. ------------------------------------------------------------------------------------------------------------------
say "upgraded: ${PREVIOUS:-none} -> $VERSION"
