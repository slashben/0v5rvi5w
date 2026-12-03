#!/usr/bin/env bash
# The `sudo npm install -g` way of installing: root installs the tarball into the system's global
# folder, then an ordinary user runs `0v5rvi5w install`, the service, `doctor` and `0v5rvi5w uninstall`.
# Checks that the user's setup points at the root-owned package and that nothing in it is written by
# the user's steps. Needs Docker and network access. Touches nothing on the host.
#
#   npm run pack && scripts/sudo-install-check.sh [node image tag, default 20]
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
version=$(node -p "require('$root/package.json').version")
tarball="$root/0v5rvi5w-$version.tgz"
image="node:${1:-20}"
[ -f "$tarball" ] || { echo "No $tarball. Run \`npm run pack\` first." >&2; exit 1; }

docker run --rm -i --user root -e VERSION="$version" \
  -v "$tarball:/pkg/0v5rvi5w-$version.tgz:ro" "$image" bash -s <<'IN_CONTAINER'
set -euo pipefail
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

echo "node $(node --version), npm $(npm --version), installing as $(whoami)"
npm install -g "/pkg/0v5rvi5w-$VERSION.tgz" >/dev/null 2>&1 || fail "npm install -g as root"
pkg="$(npm root -g)/0v5rvi5w"
[ -f "$pkg/dist/cli.js" ] || fail "no package at $pkg"
[ "$(stat -c %U "$pkg/dist/cli.js")" = root ] || fail "the installed package is not owned by root"
snapshot() { find "$pkg" -printf '%p %U %m %T@ %s\n' | sort; }
snapshot > /tmp/pkg.before
ok "root installed the package at $pkg"

cat > /tmp/user.sh <<'AS_USER'
set -euo pipefail
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
cd ~
log=$(mktemp -d)
mkdir -p ~/.claude
printf '{\n  "includeCoAuthoredBy": false\n}\n' > ~/.claude/settings.json
cp ~/.claude/settings.json "$log/seed.json"

[ "$(0v5rvi5w --version)" = "$VERSION" ] || fail "--version is not $VERSION for $(whoami)"
ok "$(whoami) finds the command on the default PATH: $(command -v 0v5rvi5w)"

0v5rvi5w install --dry-run > "$log/dry.log" 2>&1 || { cat "$log/dry.log"; fail "install --dry-run exited non-zero"; }
cmp -s ~/.claude/settings.json "$log/seed.json" || fail "install --dry-run changed settings.json"
[ ! -e ~/.local/share/0v5rvi5w ] || fail "install --dry-run wrote the hook scripts"

0v5rvi5w install > "$log/install.log" 2>&1 || { cat "$log/install.log"; fail "0v5rvi5w install exited non-zero"; }
sed 's/^/    /' "$log/install.log"
grep -q 'hook.sh' ~/.claude/settings.json || fail "no hooks in ~/.claude/settings.json"
[ -x ~/.local/share/0v5rvi5w/hook.sh ] && [ -x ~/.local/share/0v5rvi5w/ask.sh ] || fail "hook scripts missing"
unit=~/.config/systemd/user/0v5rvi5w.service
grep -q "$PKG/dist/cli.js\" serve" "$unit" || { cat "$unit"; fail "unit does not point at the root-installed cli.js"; }
ok "install wrote the hooks, the hook scripts and a unit pointing at $PKG"

0v5rvi5w serve > "$log/serve.log" 2>&1 &
serve_pid=$!
for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:4777/ && break; sleep 0.2; done
curl -sf -o /dev/null http://127.0.0.1:4777/ || { cat "$log/serve.log"; fail "the service does not answer on port 4777"; }
0v5rvi5w doctor > "$log/doctor.log" 2>&1 || true   # warns here: this image has no tmux and no desktop
sed 's/^/    /' "$log/doctor.log"
grep -q '^ok    service is running on port 4777' "$log/doctor.log" || fail "doctor does not see the running service"
grep -q '^ok    0v5rvi5w command at ' "$log/doctor.log" || fail "doctor does not find the command on the PATH"
grep '^FAIL' "$log/doctor.log" && fail "doctor reports a failure on a working install"
kill "$serve_pid"; wait "$serve_pid" 2>/dev/null || true
ok "the service runs from the root-owned package and doctor reports no failure"

0v5rvi5w uninstall > "$log/uninstall.log" 2>&1 || { cat "$log/uninstall.log"; fail "0v5rvi5w uninstall exited non-zero"; }
[ ! -e "$unit" ] || fail "uninstall left the unit"
ok "uninstall as $(whoami) removed the unit"
AS_USER
chmod 644 /tmp/user.sh
runuser -u node -- env VERSION="$VERSION" PKG="$pkg" HOME=/home/node bash /tmp/user.sh

snapshot > /tmp/pkg.after
diff /tmp/pkg.before /tmp/pkg.after || fail "the user's steps changed the root-owned package"
ok "nothing in the root-owned package changed"

npm uninstall -g 0v5rvi5w >/dev/null 2>&1 || fail "npm uninstall -g as root"
hash -r
! command -v 0v5rvi5w >/dev/null || fail "the command is still on the PATH after npm uninstall -g"
ok "root removed the package"
echo "sudo-install check passed"
IN_CONTAINER
