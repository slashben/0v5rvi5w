#!/usr/bin/env bash
# Installs the tarball in a throwaway container that has Node and nothing else of ours (no repo),
# runs `0v5rvi5w install` for real, starts the service and fetches the page.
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

npm install -g --prefix ~/.local "/pkg/0v5rvi5w-$VERSION.tgz" >/dev/null 2>&1 || fail "npm install -g"
[ "$(0v5rvi5w --version)" = "$VERSION" ] || fail "--version is not $VERSION"
ok "installed with a user prefix; 0v5rvi5w --version prints $VERSION"

0v5rvi5w install > ~/install.log 2>&1 || { cat ~/install.log; fail "0v5rvi5w install exited non-zero"; }
sed 's/^/    /' ~/install.log
grep -q 'hook.sh' ~/.claude/settings.json || fail "no hooks in ~/.claude/settings.json"
[ -x ~/.local/share/0v5rvi5w/hook.sh ] && [ -x ~/.local/share/0v5rvi5w/ask.sh ] || fail "hook scripts missing"
unit=~/.config/systemd/user/0v5rvi5w.service
grep -q "$HOME/.local/lib/node_modules/0v5rvi5w/dist/cli.js\" serve" "$unit" || { cat "$unit"; fail "unit does not point at the installed cli.js"; }
ok "install wrote the hooks, the hook scripts and a unit pointing at the installed package"

0v5rvi5w serve > ~/serve.log 2>&1 &
for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:4777/ && break; sleep 0.2; done
page=$(curl -sf http://127.0.0.1:4777/) || { cat ~/serve.log; fail "the service does not answer on port 4777"; }
asset=$(printf '%s' "$page" | grep -o '/assets/[^"]*\.js' | head -1)
[ -n "$asset" ] || fail "the page references no script"
bytes=$(curl -sf "http://127.0.0.1:4777$asset" | wc -c)
[ "$bytes" -gt 10000 ] || fail "the page script $asset is $bytes bytes"
ok "serve answers; the page and its script ($bytes bytes) come from the installed package"

events=$(curl -s -m 2 http://127.0.0.1:4777/api/events || true)
[ -n "$events" ] || fail "the event stream sent nothing"
ok "the event stream sends state"

0v5rvi5w doctor > ~/doctor.log 2>&1 || true   # warns here: this image has no tmux and no desktop
sed 's/^/    /' ~/doctor.log
grep -q '^ok    service is running on port 4777' ~/doctor.log || fail "doctor does not see the running service"
grep -q '^ok    hooks in ~/.claude' ~/doctor.log || fail "doctor does not see the installed hooks"
grep -q '^ok    hook scripts in ' ~/doctor.log || fail "doctor does not accept the installed hook scripts"
grep -q '^ok    0v5rvi5w command at ' ~/doctor.log || fail "doctor does not find the command on the PATH"
grep -q '^warn  tmux not found' ~/doctor.log || fail "doctor does not warn about the missing tmux"
ok "doctor reports the service, the hooks, the command and the missing tmux"

echo "container check passed on $(node --version)"
IN_CONTAINER
