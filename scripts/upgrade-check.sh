#!/usr/bin/env bash
# Checks the move from a repo-based install to the tarball install, in a throwaway container:
# installs from the repo checkout first (the unit then points into the checkout), then installs the
# tarball and runs `0v5rvi5w install` again. The unit must now point at the installed package, the
# hooks must be there once, and the first backup of the settings must be untouched.
# Needs Docker, network access (npm fetches `ws`), a built repo and the tarball. Touches nothing on
# the host: the repo is mounted read-only. systemd is not there, so the restart itself is not checked.
#
#   npm run pack && scripts/upgrade-check.sh [node image tag, default 20]
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
version=$(node -p "require('$root/package.json').version")
tarball="$root/0v5rvi5w-$version.tgz"
image="node:${1:-20}"
[ -f "$tarball" ] || { echo "No $tarball. Run \`npm run pack\` first." >&2; exit 1; }
[ -f "$root/packages/service/dist/cli.js" ] || { echo "The repo is not built. Run \`npm run pack\` first." >&2; exit 1; }

docker run --rm -i --user node -e VERSION="$version" \
  -v "$root:/src:ro" -v "$tarball:/pkg/0v5rvi5w-$version.tgz:ro" "$image" bash -s <<'IN_CONTAINER'
set -euo pipefail
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

echo "node $(node --version), npm $(npm --version), user $(whoami)"
mkdir -p ~/.claude
export PATH="$HOME/.local/bin:$PATH"
log=$(mktemp -d)
printf '{\n  "includeCoAuthoredBy": false\n}\n' > ~/.claude/settings.json
cp ~/.claude/settings.json "$log/seed.json"
unit=~/.config/systemd/user/0v5rvi5w.service

node /src/packages/service/dist/cli.js install > "$log/repo-install.log" 2>&1 || { cat "$log/repo-install.log"; fail "the repo-based install exited non-zero"; }
grep -q '^ExecStart=.*"/src/packages/service/dist/cli.js" serve' "$unit" || { cat "$unit"; fail "the repo-based unit does not point into the checkout"; }
hooks=$(grep -c 'hook.sh' ~/.claude/settings.json || true)
[ "$hooks" -ge 1 ] || fail "the repo-based install wrote no hooks"
ok "repo-based install: the unit points into the checkout, $hooks hook lines in settings.json"

npm install -g --prefix ~/.local "/pkg/0v5rvi5w-$VERSION.tgz" >/dev/null 2>&1 || fail "npm install -g"
0v5rvi5w install > "$log/install.log" 2>&1 || { cat "$log/install.log"; fail "0v5rvi5w install exited non-zero"; }
grep -q "^ExecStart=.*\"$HOME/.local/lib/node_modules/0v5rvi5w/dist/cli.js\" serve" "$unit" || { cat "$unit"; fail "the unit does not point at the installed package"; }
grep -q '/src' "$unit" && { cat "$unit"; fail "the unit still mentions the checkout"; }
ok "after the tarball install the unit points at the installed package only"

[ "$(grep -c 'hook.sh' ~/.claude/settings.json)" = "$hooks" ] || { cat ~/.claude/settings.json; fail "the hooks were added a second time"; }
cmp -s ~/.claude/settings.json.0v5rvi5w-bak "$log/seed.json" || fail "the settings backup is no longer the original file"
for script in hook.sh ask.sh; do
  [ -x ~/.local/share/0v5rvi5w/$script ] && grep -q 4777 ~/.local/share/0v5rvi5w/$script || fail "$script is missing, not executable or has no port"
done
ok "the hooks are there once, the first backup is untouched, the hook scripts are in place"

0v5rvi5w serve > "$log/serve.log" 2>&1 &
for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:4777/ && break; sleep 0.2; done
0v5rvi5w doctor > "$log/doctor.log" 2>&1 || true   # warns here: this image has no tmux and no desktop
grep -q '^ok    service is running on port 4777' "$log/doctor.log" || { cat "$log/doctor.log" "$log/serve.log"; fail "doctor does not see the running service"; }
grep -q '^ok    hooks in ~/.claude' "$log/doctor.log" || { cat "$log/doctor.log"; fail "doctor does not accept the hooks"; }
grep -q '^ok    hook scripts in ' "$log/doctor.log" || { cat "$log/doctor.log"; fail "doctor does not accept the hook scripts"; }
grep -q '^ok    0v5rvi5w command at ' "$log/doctor.log" || { cat "$log/doctor.log"; fail "doctor does not find the command on the PATH"; }
grep '^FAIL' "$log/doctor.log" && fail "doctor reports a failure after the upgrade"
ok "doctor accepts the service, the hooks, the hook scripts and the command"

echo "upgrade check passed on $(node --version)"
IN_CONTAINER
