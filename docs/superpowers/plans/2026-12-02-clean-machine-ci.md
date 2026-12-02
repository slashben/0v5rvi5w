# Clean-Machine Proof and CI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove the tarball install on a clean machine, once by hand in a desktop VM and on every push in CI, including what uninstall leaves behind and the upgrade from a repo-based install.

**Architecture:** Two small product changes (uninstall names the state folder it keeps; the Window Calls fix text becomes followable). The existing container script grows a dry-run, a seed and a leftovers comparison; a new script checks the upgrade. One GitHub Actions workflow runs all the scripts. A Vagrant-built Ubuntu desktop VM, which only ever receives the tarball, hosts the by-hand run.

**Tech Stack:** TypeScript + vitest (product changes), bash + Docker (checks), GitHub Actions, Vagrant + VirtualBox.

**Spec:** `docs/superpowers/specs/2026-12-02-clean-machine-ci-design.md`

## Global Constraints

- Work in the worktree `.worktrees/clean-machine-ci`, branch `feat/clean-machine-ci`. Other agents use the main checkout.
- Commit with plain `git commit` (the repo-local identity is configured). No Co-Authored-By, no AI attribution, no session link, in commits or in the pull request.
- Nothing may start, stop or restart the service on the host, install the real VS Code extension, or write under the host's real home, except Vagrant's box cache and the VirtualBox VM folder. Task 9 is the one exception and runs only on Ben's explicit word.
- The VM never sees the repo: no synced folder, only the tarball goes in.
- No automatic retries of tests in CI.
- Workflow: no secrets, `permissions: contents: read`.
- Minimums stay Node 18 and tmux 3.2.
- **Stops that need Ben's go-ahead:** pushing the branch and opening the pull request (Task 6); downloading the Vagrant box (Task 7); `vagrant destroy` (Task 8); opening any ticket (Task 8); the upgrade of his own install (Task 9).
- Before the push: scan tracked files and the outgoing commits for the work address and real workspace or session names, and read the matches before pushing, not after.
- If `npm run pack` is refused by the prepack guard in an agent shell, use `node scripts/pack.mjs`.
- Tests: `npx vitest run` (992 pass on `main`). Run `npm ci` in the worktree first.

## Review Focus

1. `XDG_STATE_HOME` is set: the uninstall line must name the configured state folder, not a hard-coded `~/.local/state` path. (Task 1 test)
2. The state folder does not exist (service never ran): uninstall prints no line about it. (Task 1 test)
3. A home path with a space: the printed delete command must still be safe to paste, so the path is quoted. (Task 1 test)
4. `install` run twice, or over a repo-based install: each hook appears once in `settings.json` and the backup is never overwritten. (Task 4 assertions)
5. The leftovers comparison must be able to fail: an unexpected file in the home directory fails the check and prints its path. (Task 3 step 4)

---

### Task 1: `uninstall` names the state folder it keeps

**Files:**
- Modify: `packages/service/src/install/install.ts` (function `uninstall`)
- Test: `packages/service/src/install/install.test.ts` (in `describe('uninstall')`)

**Interfaces:**
- Produces: when `config.stateDir` exists, the last action line of `uninstall` (real and dry run alike, no `would` prefix) is exactly
  `kept <stateDir> (workspace colours, seen marks, event log). To delete it: rm -r "<stateDir>"`
  where `<stateDir>` is `config.stateDir` as given. Tasks 3 and 8 grep for `^kept .*To delete it: rm -r "`.

- [ ] **Step 1: Write the failing tests**

```ts
it('names the state folder it keeps and how to delete it', async () => {
  mkdirSync(config.stateDir, { recursive: true });
  writeFileSync(join(config.stateDir, 'colors.json'), '{}');
  const actions = await uninstall(config, { home, exec });
  expect(actions.at(-1)).toBe(`kept ${config.stateDir} (workspace colours, seen marks, event log). To delete it: rm -r "${config.stateDir}"`);
  expect(existsSync(join(config.stateDir, 'colors.json'))).toBe(true);
});

it('names the configured state folder, wherever it is, with the path quoted', async () => {
  const elsewhere = join(root, 'my state', '0v5rvi5w');
  mkdirSync(elsewhere, { recursive: true });
  const actions = await uninstall({ ...config, stateDir: elsewhere }, { dryRun: true, home, exec });
  expect(actions.at(-1)).toBe(`kept ${elsewhere} (workspace colours, seen marks, event log). To delete it: rm -r "${elsewhere}"`);
});

it('says nothing about a state folder that does not exist', async () => {
  const actions = await uninstall(config, { home, exec });
  expect(actions.some(a => a.startsWith('kept '))).toBe(false);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run packages/service/src/install/install.test.ts`
Expected: the first two FAIL (last line is something else), the third passes already.

- [ ] **Step 3: Implement** at the end of `uninstall`, after the stub loop: one `emit` when `existsSync(config.stateDir)`.

- [ ] **Step 4: Run the file, then the suite**

Run: `npx vitest run`
Expected: all pass (995).

- [ ] **Step 5: Commit**

```bash
git add packages/service/src/install && git commit -m "feat: uninstall names the state folder it keeps (#21)"
```

### Task 2: A Window Calls fix a user can follow

**Files:**
- Modify: `packages/service/src/checks.ts` (`checkWindowCalls`)
- Test: `packages/service/src/checks.test.ts`, and any test in `doctor.test.ts` or `install.test.ts` that quotes the old fix text

**Interfaces:**
- Produces: the `fix` of the `window-calls` warning is exactly
  `install "Window Calls" from https://extensions.gnome.org/extension/4724/window-calls/ or with the Extension Manager app, and enable it. If it does not appear after installing, log out and back in`

- [ ] **Step 1: Verify the address.** Fetch `https://extensions.gnome.org/extension/4724/window-calls/` and confirm the page is the extension whose UUID is `window-calls@domandoman.xyz` (`WINDOW_CALLS` in `install/plan.ts`). If the number is wrong, find the right page, use it in the text above and ledger the ruling.

- [ ] **Step 2: Write the failing test** in the existing window-calls test: `expect(c.fix).toBe(<the text above>)`.

- [ ] **Step 3: Run to verify it fails**

Run: `npx vitest run packages/service/src/checks.test.ts`
Expected: FAIL, received the old `install and enable the GNOME extension window-calls@domandoman.xyz`.

- [ ] **Step 4: Change the text; update any other test that quotes the old one.**

- [ ] **Step 5: Run the suite**

Run: `npx vitest run`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add packages/service/src && git commit -m "fix: Window Calls fix text says where to get the extension (#21)"
```

### Task 3: Container check: seed, dry run, leftovers

**Files:**
- Modify: `scripts/container-check.sh`

**Interfaces:**
- Consumes: Task 1's `kept …` line.
- Produces: `scripts/container-check.sh [node tag]` exits 0 only if all of the below hold. Task 5 runs it with tags 18, 20, 22.

Inside the container script, in this order (existing steps keep their place between 3 and 4):

1. Seed: `printf '{\n  "includeCoAuthoredBy": false\n}\n' > ~/.claude/settings.json`; keep a copy at `/tmp/seed.json`. Move the script's own logs (`install.log`, `serve.log`, `doctor.log`) to `/tmp`.
2. Listing function: files only, under `~`, excluding `~/.npm/`, sorted. Take `before` after the seed and **before** `npm install -g`.
3. After `npm install -g`: `0v5rvi5w install --dry-run` exits 0, and the listing excluding `~/.local/lib/` and `~/.local/bin/` equals `before`.
4. After the existing doctor step: kill the `serve` process and wait for it; `0v5rvi5w uninstall > /tmp/uninstall.log`; `npm uninstall -g --prefix ~/.local 0v5rvi5w`. Then assert:
   - `/tmp/uninstall.log` has a line matching `^kept .*/\.local/state/0v5rvi5w .*To delete it: rm -r "`
   - `command -v 0v5rvi5w` fails
   - `cmp ~/.claude/settings.json.0v5rvi5w-bak /tmp/seed.json`
   - `~/.claude/settings.json` equals the seed as JSON (compare with `node -e`, deep-equal)
   - `hook.sh` and `ask.sh` in `~/.local/share/0v5rvi5w/` are each exactly `#!/bin/sh\nexit 0\n`
   - the files in the `after` listing that are not in `before` are only: the `.0v5rvi5w-bak` file, the two stubs, and paths under `~/.local/state/0v5rvi5w/`. Any other path: print it and fail. No file in `before` is missing from `after`.

- [ ] **Step 1: Build the tarball**

Run: `npm ci && npm run pack` (or `node scripts/pack.mjs`)
Expected: `0v5rvi5w-0.1.0.tgz` at the worktree root.

- [ ] **Step 2: Add items 1 to 4 to the script.**

- [ ] **Step 3: Run it**

Run: `scripts/container-check.sh 20`
Expected: ends with `container check passed on v20…`, with new `ok:` lines for the dry run and for the leftovers. If the leftovers assertion names a path not listed above, that is a finding: apply the spec's rule (user data stays and is documented; caches and runtime files are removed by `uninstall`, test first), ledger the ruling.

- [ ] **Step 4: Show the comparison can fail.** Temporarily add `touch ~/stray` just before the uninstall, run again.
Expected: `FAILED:` naming `stray`. Remove the line, run again, expect pass.

- [ ] **Step 5: Run on the minimum**

Run: `scripts/container-check.sh 18`
Expected: passes.

- [ ] **Step 6: Commit**

```bash
git add scripts/container-check.sh && git commit -m "test: container check covers the dry run and what uninstall leaves (#21)"
```

### Task 4: Upgrade check

**Files:**
- Create: `scripts/upgrade-check.sh` (executable)

**Interfaces:**
- Produces: `scripts/upgrade-check.sh [node tag, default 20]`, exit 0 on success. Needs a built repo with the `.vsix` (which `npm run pack` leaves) and the tarball at the root. Task 5 runs it in the `build` job.

Same shape as `container-check.sh` (header comment, `fail`/`ok`, `docker run --rm -i --user node`), mounting the repo read-only at `/src` and the tarball at `/pkg/`. Inside:

1. `mkdir -p ~/.claude`, the same seed as Task 3, `export PATH="$HOME/.local/bin:$PATH"`.
2. `node /src/packages/service/dist/cli.js install`. Assert the unit `~/.config/systemd/user/0v5rvi5w.service` has `ExecStart` containing `/src/packages/service/dist/cli.js`. Record `n=$(grep -c 'hook.sh' ~/.claude/settings.json)`, assert `n` ≥ 1.
3. `npm install -g --prefix ~/.local /pkg/…tgz`, then `0v5rvi5w install`.
4. Assert:
   - the unit contains `$HOME/.local/lib/node_modules/0v5rvi5w/dist/cli.js" serve` and no `/src`
   - `grep -c 'hook.sh' ~/.claude/settings.json` still equals `n`
   - `cmp ~/.claude/settings.json.0v5rvi5w-bak /tmp/seed.json`
   - `hook.sh` and `ask.sh` are executable and contain `4777`
5. Start `0v5rvi5w serve` in the background, wait for the port as `container-check.sh` does, run `0v5rvi5w doctor`, assert the four `ok` lines (service, hooks, hook scripts, command) with the same greps as `container-check.sh`.

- [ ] **Step 1: Write the script.**

- [ ] **Step 2: Run it**

Run: `scripts/upgrade-check.sh`
Expected: ends with `upgrade check passed`. A failing assertion here is a product finding: fix test first if small, ledger it.

- [ ] **Step 3: Show it can fail.** Temporarily skip the second `0v5rvi5w install` (step 3's second command), run.
Expected: `FAILED:` on the unit path. Restore, run, expect pass.

- [ ] **Step 4: Commit**

```bash
git add scripts/upgrade-check.sh && git commit -m "test: check the move from a repo install to the tarball install (#21)"
```

### Task 5: CI workflow

**Files:**
- Create: `.github/workflows/ci.yml`

- [ ] **Step 1: Write the workflow**

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: npm run build
      - run: npm test
      - run: npm run pack
      - run: npm run pack:check
      - run: scripts/upgrade-check.sh
      - uses: actions/upload-artifact@v4
        with:
          name: tarball
          path: 0v5rvi5w-*.tgz
          if-no-files-found: error

  container:
    needs: build
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        node: [18, 20, 22]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/download-artifact@v4
        with:
          name: tarball
      - run: scripts/container-check.sh ${{ matrix.node }}

  versions:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        include:
          - { ubuntu: "22.04", node: 18 }
          - { ubuntu: "24.04", node: 22 }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: scripts/versions-check.sh ${{ matrix.ubuntu }} ${{ matrix.node }}
```

- [ ] **Step 2: Check it locally as far as possible**

Run: `node -e "const y=require('node:fs').readFileSync('.github/workflows/ci.yml','utf8'); if(/\t/.test(y)) throw new Error('tab in yaml')"` and, in order, every `run:` line of the `build` job by hand in the worktree, then `scripts/versions-check.sh 22.04 18`.
Expected: each exits 0. (`pack:check` and the Docker scripts need network.)

- [ ] **Step 3: Confirm the scripts are executable in git**

Run: `git ls-files -s scripts/*.sh`
Expected: mode `100755` for all three.

- [ ] **Step 4: Commit**

```bash
git add .github && git commit -m "ci: build, test, pack and install the tarball in clean containers (#21)"
```

### Task 6: Pull request and a green run (STOP: needs Ben's go-ahead)

- [ ] **Step 1: Scan.** `git diff main...HEAD` and the tracked files for the work address and real workspace or session names. Read every match. Fix before going on.
- [ ] **Step 2: Ask Ben** for the go-ahead to push `feat/clean-machine-ci` and open a pull request against `main`. Say what the scan found.
- [ ] **Step 3: Push and open the pull request** with `gh pr create`. Title `Clean-machine proof and CI (#21)`. Body: what the workflow runs, what is still to come on this branch (the VM run and its results). No attribution lines.
- [ ] **Step 4: Watch the run** with `gh pr checks --watch`.
Expected: `build`, three `container` jobs and two `versions` jobs green. A red job: read its log (`gh run view --log-failed`), find the cause, fix on the branch, push. A test that fails once and passes on rerun is not "green": name it, find the cause; fix if small, otherwise list it for a ticket (Task 8).
- [ ] **Step 5: Ledger** the run's address for the results.

### Task 7: Desktop VM files

**Files:**
- Create: `scripts/desktop-vm/Vagrantfile`, `scripts/desktop-vm/provision.sh`, `scripts/desktop-vm/CHECKLIST.md`
- Modify: `.gitignore` (add `.vagrant`)

- [ ] **Step 1: Vagrantfile**

```ruby
# A clean Ubuntu desktop for the by-hand install check. It never sees the repo: copy the tarball in
# with `vagrant upload`. See CHECKLIST.md.
Vagrant.configure("2") do |config|
  config.vm.box = "bento/ubuntu-24.04"
  config.vm.hostname = "clean-desktop"
  config.vm.synced_folder ".", "/vagrant", disabled: true
  config.vm.provider "virtualbox" do |vb|
    vb.name = "0v5rvi5w-clean-desktop"
    vb.gui = true
    vb.cpus = 4
    vb.memory = 6144
    vb.customize ["modifyvm", :id, "--graphicscontroller", "vmsvga", "--vram", "128", "--clipboard-mode", "bidirectional"]
  end
  config.vm.provision "shell", path: "provision.sh"
end
```

- [ ] **Step 2: provision.sh** (runs as root; `set -euo pipefail`; idempotent):
  - `apt-get update`; install `ubuntu-desktop-minimal tmux curl git nodejs npm` non-interactively
  - `snap install code --classic`
  - GDM automatic login for `vagrant` in `/etc/gdm3/custom.conf` (`AutomaticLoginEnable=true`, `AutomaticLogin=vagrant`); do **not** set `WaylandEnable=false`
  - as `vagrant`: `npm config set prefix ~/.local`, `mkdir -p ~/.local/bin` (Ubuntu's `~/.profile` puts it on the PATH at login)
  - as `vagrant`: install Claude Code the way Anthropic's install page currently says (read the page first; do not rely on memory)
  - `systemctl set-default graphical.target`
  - Nothing else: no Window Calls, no Extension Manager, no 0v5rvi5w.

- [ ] **Step 3: CHECKLIST.md.** Two parts, one line per step with what to expect, from the spec's section 4: "Scripted, over `vagrant ssh`" (steps 1 to 4 there) and "By hand, in the VM window" (steps 1 to 6 there). First lines say: `vagrant up`, then `vagrant reload` once so the desktop starts with automatic login; `vagrant upload <tarball> /home/vagrant/`. State the rule: follow only what the product prints; anything that needs outside knowledge is a finding.

- [ ] **Step 4: Check the syntax without starting anything**

Run: `cd scripts/desktop-vm && vagrant validate && bash -n provision.sh`
Expected: `Vagrantfile validated successfully.` and no output from bash. (`vagrant validate` may want the box present; if it does, defer this check to Task 8 and ledger it.)

- [ ] **Step 5: Commit**

```bash
git add scripts/desktop-vm .gitignore && git commit -m "test: Vagrant desktop VM and checklist for the by-hand install check (#21)"
```

### Task 8: The VM run (STOPS: box download, Ben's steps, tickets, destroy)

- [ ] **Step 1: Ask Ben** for the go-ahead to download the box: `bento/ubuntu-24.04` from Vagrant's public box catalogue, state the size the catalogue shows. Tell him the VM window will open on his screen and that provisioning downloads desktop packages inside the VM.
- [ ] **Step 2:** `vagrant up`, then `vagrant reload`. Over `vagrant ssh` (set `XDG_RUNTIME_DIR=/run/user/$(id -u)` and `DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus` for `systemctl --user` and `gnome-extensions`): record `loginctl show-session` type of the graphical session, `tmux -V`, `node --version`, `gnome-shell --version`.
Expected: session type `wayland`. If it is `x11`, tell Ben at once: the jump steps would then need the spec's fallback (an ISO install by hand), his call.
- [ ] **Step 3:** `vagrant upload` the tarball built from the branch head. In the VM: `npm install -g ~/0v5rvi5w-0.1.0.tgz`, `0v5rvi5w install`, `0v5rvi5w doctor`; keep all output. `systemctl --user is-active 0v5rvi5w` prints `active`.
- [ ] **Step 4: Hand over to Ben** with the checklist's by-hand steps 1 to 5 and the doctor output. Wait for his report. Each step: pass, or what happened.
- [ ] **Step 5:** `vagrant reload`; the service is `active` again without anyone starting it, and `curl -sf http://127.0.0.1:4777/` answers inside the VM.
- [ ] **Step 6:** A before-and-after listing is not possible here (the home directory has been used by hand), so check leftovers directly: `0v5rvi5w uninstall`, `npm uninstall -g 0v5rvi5w`; then the unit file is gone, `systemctl --user is-active 0v5rvi5w` is not `active`, `code --list-extensions` has no `0v5rvi5w`, `find ~ -iname '*0v5rvi5w*' -not -path '*/.npm/*'` lists only: `~/.local/share/0v5rvi5w` with the two stubs, `settings.json.0v5rvi5w-bak` files (only where a `settings.json` existed before install), `~/.local/state/0v5rvi5w` and its files, and the uploaded tarball. Then Ben's by-hand step 6.
- [ ] **Step 7: Findings.** Small bugs: fix on the branch, test first, push, and rerun the affected VM step with a fresh tarball. Larger ones: list them for Ben with a proposed ticket title each; open only what he approves.
- [ ] **Step 8: Results.** Append a "Results" section to the spec: the CI run address, the versions from step 2, each checklist step with its outcome, the documented leftovers list, findings for the README (#22), tickets opened. Commit `docs: results of the clean-machine run (#21)` and push.
- [ ] **Step 9: Ask Ben** before `vagrant destroy -f` (it removes his Claude sign-in with the VM) and whether to remove the box from the cache as well.

### Task 9: Upgrade Ben's own install (ONLY on Ben's explicit word)

- [ ] **Step 1: Ask.** State exactly what will happen: `npm install -g` of the tarball with his own npm, `0v5rvi5w install` (rewrites the unit to the installed package, restarts his service, reinstalls the extension), `0v5rvi5w doctor`. State the way back: `node packages/service/dist/cli.js install` from the main checkout (needs its `.vsix` built).
- [ ] **Step 2: If yes,** run the three commands, show the doctor output, and confirm with him that open sessions still report. Add the outcome to the Results section.
- [ ] **Step 3: If deferred,** write in the Results that the real account was not upgraded and that the issue's upgrade box rests on the container check and the VM.

Then: superpowers:finishing-a-development-branch. The pull request is already open, so the choice put to Ben is merging it.
