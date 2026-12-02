#!/usr/bin/env bash
# Installs the tarball in a throwaway container that has Node and nothing else of ours (no repo),
# runs `0v5rvi5w install` for real, starts the service, fetches the page and runs `doctor`. Then it
# uninstalls and checks that nothing is left in the home directory beyond the documented leftovers.
# Needs Docker and network access (npm fetches `ws`). Touches nothing on the host.
#
#   npm run pack && scripts/container-check.sh [node image tag, default 20]
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
version=$(node -p "require('$root/package.json').version")
tarball="$root/0v5rvi5w-$version.tgz"
image="node:${1:-20}"
[ -f "$tarball" ] || { echo "No $tarball. Run \`npm run pack\` first." >&2; exit 1; }

docker run --rm -i --user node -e VERSION="$version" \
  -v "$tarball:/pkg/0v5rvi5w-$version.tgz:ro" "$image" bash -s <<'IN_CONTAINER'
set -euo pipefail
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

echo "node $(node --version), npm $(npm --version), user $(whoami)"
mkdir -p ~/.claude                      # a Claude Code config dir for the hooks to go into
export PATH="$HOME/.local/bin:$PATH"
log=$(mktemp -d)                        # our own logs stay out of the home directory, which is compared below

# A settings file that was there before us: install must back it up, uninstall must give it back.
printf '{\n  "includeCoAuthoredBy": false\n}\n' > ~/.claude/settings.json
cp ~/.claude/settings.json "$log/seed.json"
files() { find ~ -type f -not -path "$HOME/.npm/*" | sort; }
files > "$log/before"

npm install -g --prefix ~/.local "/pkg/0v5rvi5w-$VERSION.tgz" >/dev/null 2>&1 || fail "npm install -g"
[ "$(0v5rvi5w --version)" = "$VERSION" ] || fail "--version is not $VERSION"
ok "installed with a user prefix; 0v5rvi5w --version prints $VERSION"

0v5rvi5w install --dry-run > "$log/dry.log" 2>&1 || { cat "$log/dry.log"; fail "install --dry-run exited non-zero"; }
files | grep -v -e "^$HOME/.local/lib/" -e "^$HOME/.local/bin/" > "$log/after-dry" || true
diff "$log/before" "$log/after-dry" || fail "install --dry-run changed the home directory"
cmp -s ~/.claude/settings.json "$log/seed.json" || fail "install --dry-run changed settings.json"
ok "install --dry-run writes nothing"

0v5rvi5w install > "$log/install.log" 2>&1 || { cat "$log/install.log"; fail "0v5rvi5w install exited non-zero"; }
sed 's/^/    /' "$log/install.log"
grep -q 'hook.sh' ~/.claude/settings.json || fail "no hooks in ~/.claude/settings.json"
[ -x ~/.local/share/0v5rvi5w/hook.sh ] && [ -x ~/.local/share/0v5rvi5w/ask.sh ] || fail "hook scripts missing"
unit=~/.config/systemd/user/0v5rvi5w.service
grep -q "$HOME/.local/lib/node_modules/0v5rvi5w/dist/cli.js\" serve" "$unit" || { cat "$unit"; fail "unit does not point at the installed cli.js"; }
ok "install wrote the hooks, the hook scripts and a unit pointing at the installed package"

0v5rvi5w serve > "$log/serve.log" 2>&1 &
serve_pid=$!
for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:4777/ && break; sleep 0.2; done
page=$(curl -sf http://127.0.0.1:4777/) || { cat "$log/serve.log"; fail "the service does not answer on port 4777"; }
asset=$(printf '%s' "$page" | grep -o '/assets/[^"]*\.js' | head -1)
[ -n "$asset" ] || fail "the page references no script"
bytes=$(curl -sf "http://127.0.0.1:4777$asset" | wc -c)
[ "$bytes" -gt 10000 ] || fail "the page script $asset is $bytes bytes"
ok "serve answers; the page and its script ($bytes bytes) come from the installed package"

events=$(curl -s -m 2 http://127.0.0.1:4777/api/events || true)
[ -n "$events" ] || fail "the event stream sent nothing"
ok "the event stream sends state"

0v5rvi5w doctor > "$log/doctor.log" 2>&1 || true   # warns here: this image has no tmux and no desktop
sed 's/^/    /' "$log/doctor.log"
grep -q '^ok    service is running on port 4777' "$log/doctor.log" || fail "doctor does not see the running service"
grep -q '^ok    hooks in ~/.claude' "$log/doctor.log" || fail "doctor does not see the installed hooks"
grep -q '^ok    hook scripts in ' "$log/doctor.log" || fail "doctor does not accept the installed hook scripts"
grep -q '^ok    0v5rvi5w command at ' "$log/doctor.log" || fail "doctor does not find the command on the PATH"
grep -q '^warn  tmux not found' "$log/doctor.log" || fail "doctor does not warn about the missing tmux"
grep '^FAIL' "$log/doctor.log" && fail "doctor reports a failure on a working install"
ok "doctor reports the service, the hooks, the command and the missing tmux"

kill "$serve_pid"; wait "$serve_pid" 2>/dev/null || true
0v5rvi5w uninstall > "$log/uninstall.log" 2>&1 || { cat "$log/uninstall.log"; fail "0v5rvi5w uninstall exited non-zero"; }
sed 's/^/    /' "$log/uninstall.log"
npm uninstall -g --prefix ~/.local 0v5rvi5w >/dev/null 2>&1 || fail "npm uninstall -g"
grep -q '^kept .*/\.local/state/0v5rvi5w .*To delete it: rm -r "' "$log/uninstall.log" || fail "uninstall does not name the state folder it keeps"
hash -r   # bash remembers where it last found the command
command -v 0v5rvi5w >/dev/null && fail "0v5rvi5w is still on the PATH after npm uninstall"
cmp -s ~/.claude/settings.json.0v5rvi5w-bak "$log/seed.json" || fail "the settings backup is not the original file"
node -e '
  const { readFileSync } = require("node:fs"), assert = require("node:assert");
  assert.deepStrictEqual(JSON.parse(readFileSync(process.argv[1], "utf8")), JSON.parse(readFileSync(process.argv[2], "utf8")));
' ~/.claude/settings.json "$log/seed.json" || fail "settings.json is not back to what it was before install"
for script in hook.sh ask.sh; do
  [ "$(cat ~/.local/share/0v5rvi5w/$script)" = "$(printf '#!/bin/sh\nexit 0')" ] || fail "$script is not the no-op stub"
done
files > "$log/after"
gone=$(comm -23 "$log/before" "$log/after")
[ -z "$gone" ] || fail "files that were there before are gone: $gone"
extra=$(comm -13 "$log/before" "$log/after" | grep -v \
  -e "^$HOME/.claude/settings.json.0v5rvi5w-bak$" \
  -e "^$HOME/.local/share/0v5rvi5w/hook.sh$" -e "^$HOME/.local/share/0v5rvi5w/ask.sh$" \
  -e "^$HOME/.local/state/0v5rvi5w/" || true)
[ -z "$extra" ] || fail "left behind after uninstall: $extra"
ok "after uninstall: the settings are back, and only the backup, the two stubs and the state folder remain"

echo "container check passed on $(node --version)"
IN_CONTAINER
