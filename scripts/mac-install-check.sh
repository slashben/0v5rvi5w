#!/usr/bin/env bash
# Installs the tarball on a macOS CI runner the way the README says, runs `0v5rvi5w install` for
# real (hooks and the launchd agent), checks the service and `doctor`, then uninstalls.
# It changes the home folder of the user who runs it, so it runs only where CI=true.
#
#   scripts/mac-install-check.sh <tarball>
set -euo pipefail

fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

[ "$(uname)" = Darwin ] || fail "this check is for macOS"
[ "${CI:-}" = true ] || fail "refusing to run outside CI: it installs into the real home folder"
tarball=${1:?usage: mac-install-check.sh <tarball>}
[ -f "$tarball" ] || fail "no $tarball"

work=$(mktemp -d)
prefix="$work/prefix"
export PATH="$prefix/bin:$PATH"
label=io.github.slashben.0v5rvi5w
plist="$HOME/Library/LaunchAgents/$label.plist"
target="gui/$(id -u)/$label"
mkdir -p ~/.claude                      # a Claude Code config dir for the hooks to go into

echo "macOS $(sw_vers -productVersion), node $(node --version), npm $(npm --version)"
npm install -g --prefix "$prefix" "$tarball" > "$work/npm.log" 2>&1 || { cat "$work/npm.log"; fail "npm install -g"; }
version=$(0v5rvi5w --version)
ok "installed with a user prefix; 0v5rvi5w --version prints $version"

0v5rvi5w install --dry-run > "$work/dry.log" 2>&1 || { cat "$work/dry.log"; fail "install --dry-run exited non-zero"; }
[ ! -e "$plist" ] || fail "install --dry-run wrote the agent file"
ok "install --dry-run writes no agent file"

0v5rvi5w install > "$work/install.log" 2>&1 || { cat "$work/install.log"; fail "0v5rvi5w install exited non-zero"; }
sed 's/^/    /' "$work/install.log"
grep -q 'hook.sh' ~/.claude/settings.json || fail "no hooks in ~/.claude/settings.json"
[ -x ~/.local/share/0v5rvi5w/hook.sh ] && [ -x ~/.local/share/0v5rvi5w/ask.sh ] || fail "hook scripts missing"
grep -q "$prefix/lib/node_modules/0v5rvi5w/dist/cli.js" "$plist" || { cat "$plist"; fail "the agent does not point at the installed cli.js"; }
ok "install wrote the hooks, the hook scripts and an agent pointing at the installed package"

# The agent, not a `serve` started here, must answer: that is what a user gets after install.
for _ in $(seq 75); do curl -sf -o /dev/null http://127.0.0.1:4777/ && break; sleep 0.2; done
page=$(curl -sf http://127.0.0.1:4777/) || {
  launchctl print "$target" 2>&1 | head -40 || true
  cat ~/Library/Logs/0v5rvi5w.log 2>/dev/null || true
  fail "the launchd agent does not answer on port 4777"
}
asset=$(printf '%s' "$page" | grep -o '/assets/[^"]*\.js' | head -1) || true
[ -n "$asset" ] || fail "the page references no script"
ok "the launchd agent serves the page"

0v5rvi5w doctor > "$work/doctor.log" 2>&1 || true
sed 's/^/    /' "$work/doctor.log"
grep -q '^ok    service is running on port 4777' "$work/doctor.log" || fail "doctor does not see the running service"
grep -q '^ok    hooks in ~/.claude' "$work/doctor.log" || fail "doctor does not see the installed hooks"
if grep '^FAIL' "$work/doctor.log"; then fail "doctor reports a failure on a working install"; fi
ok "doctor reports the service and the hooks, and no failure"

0v5rvi5w uninstall > "$work/uninstall.log" 2>&1 || { cat "$work/uninstall.log"; fail "0v5rvi5w uninstall exited non-zero"; }
sed 's/^/    /' "$work/uninstall.log"
[ ! -e "$plist" ] || fail "the agent file is still there after uninstall"
# bootout returns before the agent is gone.
for _ in $(seq 25); do launchctl print "$target" >/dev/null 2>&1 || break; sleep 0.2; done
if launchctl print "$target" >/dev/null 2>&1; then fail "the agent is still loaded after uninstall"; fi
for _ in $(seq 25); do curl -sf -o /dev/null http://127.0.0.1:4777/ || break; sleep 0.2; done
if curl -sf -o /dev/null http://127.0.0.1:4777/; then fail "the service still answers after uninstall"; fi
npm uninstall -g --prefix "$prefix" 0v5rvi5w >/dev/null 2>&1 || fail "npm uninstall -g"
ok "after uninstall: no agent file, no loaded agent, nothing on port 4777"

echo "macOS install check passed on $(sw_vers -productVersion)"
