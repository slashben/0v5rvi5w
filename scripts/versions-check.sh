#!/usr/bin/env bash
# Runs the test suite, including the tests that drive a real tmux, in a throwaway container that has
# one Ubuntu release's own tmux and one Node release. This is how the stated minimum versions are checked.
# Needs Docker and network access (apt fetches tmux). Touches nothing on the host: the repo is mounted
# read-only and copied inside the container.
#
#   scripts/versions-check.sh [ubuntu tag, default 22.04] [node image tag, default 20]
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
ubuntu="${1:-22.04}"
node="${2:-20}"
image="0v5rvi5w-versions:ubuntu$ubuntu-node$node"
[ -d "$root/node_modules" ] || { echo "No node_modules in $root. Run \`npm ci\` first." >&2; exit 1; }

docker build -q -t "$image" - >/dev/null <<DOCKERFILE
FROM node:$node AS node
FROM ubuntu:$ubuntu
COPY --from=node /usr/local /usr/local
RUN apt-get update -qq \\
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends tmux git procps curl ca-certificates >/dev/null \\
 && rm -rf /var/lib/apt/lists/* \\
 && useradd -m tester
USER tester
DOCKERFILE

docker run --rm -i -v "$root:/src:ro" "$image" bash -s <<'IN_CONTAINER'
set -euo pipefail
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

tmux_v=$(tmux -V)
node_v=$(node --version)
echo "$(. /etc/os-release && echo "$PRETTY_NAME"), $tmux_v, node $node_v"

mkdir ~/work
tar -C /src --exclude=./.git --exclude=./.worktrees --exclude=./scripts/desktop-vm/.vagrant --exclude=./build --exclude='./*.tgz' -cf - . | tar -C ~/work -xf -
cd ~/work
export TERM=xterm LANG=C.UTF-8   # a desktop session has a UTF-8 locale; a bare container has none

# The real-tmux tests skip themselves when there is no tmux: make sure they ran here.
npx vitest run --reporter=verbose packages/service/src/tmux.test.ts packages/service/src/wrap.test.ts > ~/tmux.log 2>&1 \
  || { tail -60 ~/tmux.log; fail "the tmux tests failed on $tmux_v"; }
ran=$(grep -c '✓.*real tmux' ~/tmux.log || true)
skipped=$(grep -c '↓.*real tmux' ~/tmux.log || true)
[ "$ran" -ge 5 ] && [ "$skipped" -eq 0 ] || { grep 'real tmux' ~/tmux.log || true; fail "real tmux tests: $ran ran, $skipped skipped"; }
ok "$ran tests drove the real $tmux_v (prompt, interrupt, copy mode, pane listing, the wrapper's session)"

npx vitest run > ~/suite.log 2>&1 || { tail -80 ~/suite.log; fail "the test suite failed on node $node_v"; }
ok "the whole suite passes: $(grep -E '^ +Tests ' ~/suite.log | sed 's/^ *//')"

echo "versions check passed: $tmux_v, node $node_v"
IN_CONTAINER
