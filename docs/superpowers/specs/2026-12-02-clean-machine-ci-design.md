# Clean-machine proof and CI (issue #21)

## Intent

0v5rvi5w has only ever been installed on the machine it was written on, from
the repo. The first release (#23) hands a tarball to people whose machines
have never seen the repo. This work proves, once by hand and from then on
automatically, that such a machine ends up with a working dashboard, and that
upgrading and removing it behave as documented.

## Goals

1. A GitHub Actions workflow that, on every push to `main` and every pull
   request, builds, tests, packs and installs the tarball in clean containers.
2. Automated checks for the two file-level promises: what `uninstall` leaves
   behind, and what happens when a repo-based install is replaced by the
   tarball install.
3. One full install by hand in a clean Ubuntu desktop VM (GNOME on Wayland),
   driven as far as possible by scripts, with the results written down.
4. The upgrade of Ben's own repo-based install to the tarball install, as a
   separate step run only when Ben says so.

## Non-goals

- Publishing a release or a tag (#23). README text (#22); this work produces
  a list of findings for it.
- Automated tests that click through a desktop. The VM part is run by hand.
- Other distributions, macOS, X11-only desktops.
- Branch protection or any other GitHub account setting.

## Anti-goals

- Nothing here may start, stop or restart Ben's running service, install the
  real VS Code extension, or write under his real home, except the VM tooling
  (Vagrant's box cache and the VirtualBox VM folder) and, on his explicit
  word, the upgrade in goal 4.
- The VM must never see the repo. Only the tarball goes in.
- CI must not hide flaky tests behind automatic retries.

## Constraints

- Public repo: no secrets in the workflow, `permissions: contents: read`.
- Commits carry no AI attribution and no Co-Authored-By line.
- Before anything is pushed, tracked files are scanned for the work address
  and real workspace or session names (standing rule).
- Stated minimums stay Node 18 and tmux 3.2 (`packages/service/src/minimums.ts`).

## Approaches

For the by-hand proof:

- **A. Vagrant-built desktop VM, scripted up to the screen (chosen by Ben).**
  Repeatable, no risk to the host setup, and the steps that need a person are
  few. Risk: GNOME may fall back to X11 under VirtualBox graphics.
- **B. Same VM with faked sessions.** Hook events posted with curl instead of
  a real Claude session. Needs nobody, but proves little more than the
  container check already does. Rejected.
- **C. Ubuntu desktop ISO installed by hand.** Most faithful, about half an
  hour of installer clicks, not repeatable. Kept as the fallback for the
  Wayland steps only, if A lands on X11.

For where the clean install runs, Ben chose a VM over a second account on the
laptop (which would collide with his service on port 4777) and over his own
account (which proves the upgrade but not a clean machine).

For CI there is one sensible shape, described below; the scripts it runs
already exist and are run by hand today.

## Design

### 1. CI workflow

`.github/workflows/ci.yml`, triggers: `push` to `main`, `pull_request`,
`workflow_dispatch`. Runner `ubuntu-latest`. Three jobs:

| Job | Matrix | Steps |
|---|---|---|
| `build` | Node 20 | `npm ci`, `npm run build`, `npm test`, `npm run pack`, `npm run pack:check`, `scripts/upgrade-check.sh`, upload the tarball as an artifact |
| `container` (needs `build`) | Node image 18, 20, 22 | download the tarball, `scripts/container-check.sh <tag>` |
| `versions` | Ubuntu 22.04 + Node 18; Ubuntu 24.04 + Node 22 | `npm ci`, `scripts/versions-check.sh <ubuntu> <node>` |

My calls:

- Building and packing happen on Node 20 only. Node 18 is the minimum for
  *running* the product; the `versions` job runs the whole suite on it.
- Actions are referenced by major version tag (`actions/checkout@v4`,
  `actions/setup-node@v4` with npm caching, `actions/upload-artifact@v4`,
  `actions/download-artifact@v4`).
- No retries. Two tests are known to have failed once each under load
  (`Board > a workspace's Resume… opens the dialog on that workspace`, and one
  real-tmux test in a container run). If either fails in CI: find the cause
  and fix it in this work if it is small, otherwise open a ticket naming the
  test, and say so in the results.
- In the `versions` job the runner's Node 20 runs `npm ci`; the script copies
  that `node_modules` into the container. Runner and container are both
  linux-x64, so the installed binaries match.
- `matrix.fail-fast: false`, so one failing version does not hide the others.
- CI can only be shown working by pushing. This work therefore finishes
  through a pull request rather than a local merge; the push needs Ben's
  go-ahead at that point.

### 2. Container check additions (`scripts/container-check.sh`)

The script already installs the tarball in a bare Node container, runs the
real `0v5rvi5w install`, starts the service, fetches the page and runs
`doctor`. (The issue text says the real install cannot run in a container; it
can, only the systemd and desktop steps are warnings there.) Added:

- **Seed.** Before installing, write a small `~/.claude/settings.json` with
  one unrelated setting, so the backup path is exercised.
- **Dry run writes nothing.** Run `0v5rvi5w install --dry-run` first and
  assert the listing of the home directory is unchanged by it.
- **Leftovers.** After the existing steps: stop the service, run
  `0v5rvi5w uninstall`, then `npm uninstall -g --prefix ~/.local 0v5rvi5w`.
  Compare a listing of the home directory with one taken before
  `npm install -g` (ignoring npm's own cache and logs). The only differences
  allowed are:
  - `~/.claude/settings.json.0v5rvi5w-bak`, byte-identical to the seed
  - `~/.local/share/0v5rvi5w/hook.sh` and `ask.sh`, each the no-op stub
  - `~/.claude/settings.json`, equal as JSON to the seed (formatting may differ)

  - everything under `~/.local/state/0v5rvi5w/` (see below)

  **The state folder stays (Ben's decision).** The service keeps
  `colors.json`, `seen.json`, `events.jsonl` (plus one rotated copy) and the
  hooks' `spool.jsonl` in `~/.local/state/0v5rvi5w/`. `uninstall` does not
  delete it, so a reinstall gets its colours back and nothing is removed that
  the user did not ask to remove. New behaviour, test first: when that folder
  exists, `uninstall` (and its dry run) ends with a line naming the folder and
  the command that deletes it (`rm -r ~/.local/state/0v5rvi5w`). The check
  asserts that line is printed. The folder goes on the documented leftovers
  list for #22.

  Anything else fails the check and prints the path. The comparison is over
  files, not directories: directories left empty or holding only the files
  above (`~/.local/share/0v5rvi5w/`, `~/.config/systemd/user/`, npm's
  `~/.local/bin` and `~/.local/lib/node_modules`) are not differences. The
  script's own logs move out of the home directory.
- `0v5rvi5w` is no longer on the PATH afterwards.

### 3. Upgrade check (`scripts/upgrade-check.sh`, new)

Needs a built repo and the tarball, so it runs in the `build` job. In a
throwaway container, with the repo mounted read-only and the same seed:

1. `node /src/packages/service/dist/cli.js install` (the repo-based install).
   Assert the unit's `ExecStart` points into `/src`.
2. `npm install -g --prefix ~/.local <tarball>`, then `0v5rvi5w install`.
3. Assert: the unit's `ExecStart` now points at
   `~/.local/lib/node_modules/0v5rvi5w/dist/cli.js` and no line mentions
   `/src`; `settings.json` holds each hook once, not twice; the `.0v5rvi5w-bak`
   file is still byte-identical to the seed; the hook scripts are executable
   and carry the port; `0v5rvi5w doctor`, with the installed service started
   by hand, shows `ok` for service, hooks, hook scripts and command.

The systemd restart itself cannot run in a container; the VM covers it.

### 4. Desktop VM

`scripts/desktop-vm/Vagrantfile` and `scripts/desktop-vm/provision.sh`;
`.vagrant/` there is git-ignored.

- Box `bento/ubuntu-24.04` (VirtualBox provider), GUI window on, 4 CPUs,
  6 GB RAM, VBoxSVGA with 128 MB video memory.
- The default `/vagrant` synced folder is disabled. The tarball is copied in
  with `vagrant upload`.
- Provisioning installs, from Ubuntu's own archive unless noted: the minimal
  GNOME desktop, `tmux`, `curl`, `git`, `nodejs` and `npm` (Ubuntu 24.04
  ships Node 18, the stated minimum, which is what a typical user would
  have), VS Code (snap), Claude Code (the way Anthropic's install page
  currently recommends). It sets automatic login for the `vagrant` user and a
  user-level npm prefix (`~/.local`) on the PATH.
- Provisioning does **not** install the Window Calls GNOME extension or
  anything else 0v5rvi5w's own output is supposed to lead the user to.

**Rule for the run:** every step after provisioning follows only what the
product prints (`install` output, `doctor` fixes, the page). Any step that
needs outside knowledge is written down as a finding for the README (#22).

Scripted by the agent over `vagrant ssh`:

1. Record `XDG_SESSION_TYPE` of the logged-in session, tmux, Node and GNOME
   versions. If the session is not `wayland`, say so at once (fallback: C for
   the jump steps).
2. `npm install -g <tarball>`, `0v5rvi5w install`, `0v5rvi5w doctor`; keep the
   output. `systemctl --user is-active 0v5rvi5w` is `active`.
3. After Ben's steps: `vagrant reload`, then check the service came back by
   itself and the page answers.
4. `0v5rvi5w uninstall`, `npm uninstall -g 0v5rvi5w`, the same leftovers
   comparison as in the container, plus: the unit is gone, the service is not
   running, `code --list-extensions` no longer lists the extension.

By hand, by Ben, in the VM window (a checklist file
`scripts/desktop-vm/CHECKLIST.md` with one line per step and what to expect):

1. Sign Claude Code in.
2. Do what `doctor` says until it shows no FAIL and no warning for tmux,
   GNOME Terminal, VS Code or Window Calls (the things this checklist uses).
3. Open the page in the browser.
4. Terminal session: start a session from the page; it appears; ask for
   something that needs permission and answer the request on the page; send a
   prompt from the page; jump brings the terminal window to the front.
5. VS Code session: open a folder, run `claude` in the integrated terminal;
   it appears; answer a permission request on the page; jump focuses the
   VS Code window and terminal.
6. After the uninstall in step 4 above: a Claude session that was left
   running keeps working with no hook errors.

Ben's Claude sign-in lives inside the VM. At the end the agent asks before
`vagrant destroy`, which removes it along with the VM.

**Known before the run, fixed first.** The Window Calls fix text today is
`install and enable the GNOME extension window-calls@domandoman.xyz`: no
address, no app, no command, and nothing about the log-out GNOME on Wayland
needs before a newly installed extension can be enabled. A user cannot follow
it. It is rewritten (test first, in `checks.ts`) to name where to get the
extension and to say that a log-out and log-in may be needed, before the VM
run, and recorded in the findings. The run then tests the new text.

### 5. Upgrade on Ben's own account

Only on Ben's word, after the upgrade check passes in CI. Steps: install the
tarball globally with npm, `0v5rvi5w install`, `0v5rvi5w doctor`. Expected:
the unit points into the installed package, the service restarts on the new
build, open sessions keep reporting. Way back: `node
packages/service/dist/cli.js install` from the repo rewrites the repo-based
unit (that needs the `.vsix` still built in the checkout; `npm run pack`
leaves one). If Ben defers this, the issue's upgrade box is ticked on the strength
of the container check and the VM, and the results say the real account was
not upgraded.

### 6. Results and findings

A "Results" section is appended to this document: the CI run link, versions
seen in the VM, each checklist step with pass or what happened, the leftovers
list as documented, and the findings for #22. Bugs found on the way: small
ones are fixed in this work, test first; larger ones become tickets (opening a
ticket is a public action and is listed for Ben first).

## Done when

- The workflow is green on the pull request, all three jobs.
- The VM checklist is complete, or each failed step has a fix or a ticket.
- The leftovers list matches in the container and in the VM.
- The issue's five boxes are ticked or have a stated reason: (1) CI workflow
  with `npm ci`, build, tests, pack; (2) tarball installed in a clean
  container in the same workflow, with `install --dry-run` and `doctor`;
  (3) one full install by hand on a clean GNOME on Wayland machine;
  (4) upgrade path from a repo-based install to the tarball install;
  (5) `uninstall` then `npm uninstall -g` leaves nothing but the documented
  leftovers.

## Left to the builder

- Exact shell of the listing comparison and of the provisioning script.
- How VS Code and Claude Code are installed in the VM, within the lines above.
- Whether the container additions stay in one script or are split, as long as
  CI runs them all.
- VM sizing, if the values above prove too small or too large.

## Results (2026-12-02)

### CI

Pull request #25. The first run was green on all six jobs with no rerun:
`build`, `container` on Node 18, 20 and 22, `versions` on Ubuntu 22.04 +
Node 18 and Ubuntu 24.04 + Node 22.

### The desktop VM

Ubuntu 24.04.3, GNOME Shell 46 on **Wayland**, tmux 3.4, Ubuntu's own Node
18.19.1 (the stated minimum), VS Code from snap, Claude Code from its native
installer. The VM never saw the repo.

Bringing the VM up needed one change to the plan: installing the desktop
upgrades systemd, which takes the VM's network down until a restart. The
package install now runs detached from Vagrant's connection, and the bring-up
is `vagrant up`, wait, `vagrant reload --provision` (see
`scripts/desktop-vm/CHECKLIST.md`).

| Step | Outcome |
|---|---|
| S1 versions and session type | as above |
| S2 `npm install -g`, `install`, `doctor` | all exit 0; service active, extension installed, unit points into the installed package |
| H1 sign Claude Code in | passed |
| H2 follow `doctor` until clean | failed with the first two fix texts, passed with the third (finding 1) |
| H3 open the page | passed |
| H4 terminal session | a session under tmux and its jump passed; "New session" failed after a restart (finding 3), passed after the fix. Answering a request and sending a prompt from the page were not reported separately for the terminal session |
| H5 VS Code session | failed without a folder open (finding 2); with a folder, all of it passed |
| S3 restart, service returns by itself | passed, three times |
| S4, S5 uninstall and leftovers | passed; one extra leftover found (below) and one bug (finding 4) |
| H6 a session from before the uninstall keeps working | passed: no hook error |

### Findings, all fixed on this branch, test first

1. **The Window Calls fix could not be followed.** The extensions.gnome.org
   route needs a browser connector package and the Extension Manager route
   needs an app; a stock Ubuntu desktop has neither. A command asking GNOME's
   `org.gnome.Shell.Extensions` helper to install it works but prints a
   "NoReply" error on success (the helper exits before answering), and running
   it a second time leaves the extension in the ERROR state. `doctor` now
   prints a command that asks GNOME Shell itself, says to run it once, and has
   separate texts for "not installed", "not active" and "failed to start"
   (the last one: log out and back in).
2. **Jump on a VS Code window with no folder open said "window not found".**
   It now says the window has no folder open. Such a window still cannot be
   jumped to.
3. **After a restart, "New session" could not find `claude`.** systemd starts
   the service before the desktop session adds `~/.local/bin` to the PATH,
   and that is where Claude Code's installer puts it. It worked right after
   `install` only because `install` restarts the service from a shell.
   `install` now records where it found `claude` in the unit
   (`OVERVIEW_CLAUDE_FOUND`, used first while that file exists, then the
   PATH: the same rule as the recorded tmux of #20). A first fix recorded
   the installing shell's whole PATH; the final review showed that this
   carries a virtualenv or similar from the installing shell into every
   session the dashboard starts, so it was replaced. `doctor` has a `claude`
   line, and fails when the shell finds `claude` and the service does not;
   the fix it names is `0v5rvi5w install`.
4. **The settings backup was not always the user's file.** When the first
   install created `settings.json`, a later install backed up that file, with
   our hooks in it. `install` now backs up only a file that does not carry
   its hooks yet.
5. **A real-tmux test failed about once in ten container runs.** It restarted
   its tmux server on a socket the previous test's server was still leaving.
   Each test now has its own socket.

### What is left after `uninstall` and `npm uninstall -g`

- `~/.local/share/0v5rvi5w/hook.sh` and `ask.sh`, as no-op stubs
- `<config dir>/settings.json.0v5rvi5w-bak`, where a settings file without
  our hooks existed before the first install
- `~/.local/state/0v5rvi5w/` (workspace colours, seen marks, event log, the
  hooks' spool); `uninstall` names it and the command that deletes it
- `~/.vscode/extensions/0v5rvi5w.0v5rvi5w-<version>` while VS Code is
  running: VS Code lists the extension as uninstalled at once and removes the
  folder at its next start

Uninstalling does not close terminal windows or end Claude sessions.

### For the README (#22)

- Install: `npm install -g <tarball>`, then `0v5rvi5w install`, then
  `0v5rvi5w doctor` and follow its fixes. Window Calls is installed with the
  command `doctor` prints, confirmed in GNOME's own dialog.
- Upgrade: `npm install -g <new tarball>`, then `0v5rvi5w install` again.
- After changing where `claude` or `tmux` live, run `0v5rvi5w install`
  again: the service uses the paths recorded then.
- A VS Code window needs a folder open for the jump to find it.
- The list of leftovers above, and the two removal commands in order.

### Final review

One independent review of the whole branch. Its five important findings were
fixed, test first: the recorded PATH (above); a recorded path that cannot be
written into the unit is now reported instead of silently dropped; the backup
rule now asks whether the file has a hook of ours, so a file with an empty
`hooks` object is still backed up, and the messages promise a backup only
when there is one; `doctor` no longer says "not installed" about Window
Calls when it simply cannot reach GNOME (as over ssh); and the container and
upgrade checks now fail on any `FAIL` line from `doctor`.

### Not done, or still open

- Ben's own repo-based install has not been upgraded. The upgrade path is
  covered by `scripts/upgrade-check.sh` in CI and by four tarball-over-tarball
  upgrades in the VM, not by a real repo-to-tarball upgrade on a desktop.
- Tests that failed once and passed on rerun, not explained: one
  `versions-check` run ended with "1 error" and its output was not kept;
  `ExtHub > window disappears on socket close` failed once in a full local
  run under load. Neither has failed in CI.
- A UTF-8 locale is still assumed and not checked (carried over from #20).
