# Dependency checks: tmux lookup, install warnings and a doctor command

Issue: #20. Milestone: v0.1.0.

## Why

The dashboard depends on programs it does not ship: tmux, the Window Calls
GNOME extension, `code`, `gnome-terminal` and `zenity`. When one is missing,
a feature disappears quietly and a new user has no single place to see why.

tmux matters most. Without it, sessions in a plain terminal have no prompt
box and no interrupt, and the wrapper falls back to plain `claude`. Only
VS Code terminals keep full control. tmux stays a system dependency, so the
product has to say clearly when it is missing.

## Goals

- A tmux installed after `install` is picked up with no reinstall and no
  service restart.
- `install` ends with a clear list of what is missing and how to fix it.
- `0v5rvi5w doctor` prints one line per dependency and is the "check it
  works" step in the README and the first thing to ask for in a bug report.
- The panel says that tmux is not installed when that is why a session has
  no prompt box.
- The minimum tmux and Node versions are tested and stated.

## Non-goals

- Bundling tmux or installing anything for the user.
- Fixing problems automatically. `doctor` only reads and reports.
- macOS or other desktops (issue #16).
- README text (issue #22) and CI (issue #21). This work provides the
  scripts and the stated minimums that those tickets use.

## Anti-goals

- `doctor` must never say "ok" for something the running service cannot
  use. That is the confusion this ticket exists to end.
- `install` must not fail because an optional program is missing.
- `doctor` must not write files, restart the service or change settings.

## Constraints

- The service runs as a systemd user unit, whose PATH is shorter than the
  user's shell PATH. A check made in the shell can disagree with what the
  service sees.
- The unit keeps an absolute `node` and an absolute `cli.js`.
- Linux with GNOME only, as today.
- Existing tests stay green. New behaviour is test-driven.

## Approaches considered

How the service finds tmux:

1. **Look up on each use: the install-time path while it exists, then a
   PATH search (chosen by Ben).** A later tmux is picked up, a tmux outside
   the systemd PATH keeps working, and the service and the wrapper use the
   same tmux.
2. Search on each use only. Simplest, but tmux in an unusual place is
   reported missing.
3. Give the service the shell PATH at install. Also helps other programs,
   but freezes a PATH that goes stale.

Where the checks run:

1. **Shared checks, and the service reports its own view (chosen by Ben).**
   One checks module serves `install`, `doctor` and the service. The service
   exposes its results on a local endpoint. `doctor` runs the checks in the
   shell and flags every line where the service sees something different.
2. Shell-only `doctor`. Smallest, but it can say "tmux ok" while the prompt
   box is still missing.
3. `doctor` only asks the service. Has nothing to say when the service is
   down.

## Design

### tmux lookup

One function resolves tmux and is called at each use. Order:

1. `OVERVIEW_TMUX`, when set and the file still exists. `install` keeps
   writing this into the unit, as today, with the tmux it finds on the
   shell PATH. It is also how a person pins a tmux by hand.
2. Otherwise the first `tmux` on the process PATH.
3. Otherwise: not found.

Ben chose the recorded path first, so the service drives the same tmux the
wrapper starts sessions with: a tmux client and server of different
versions refuse to talk to each other. A tmux installed later is still
picked up, because step 1 is skipped when nothing was recorded or the file
is gone. To make the service switch to a different tmux while the recorded
one still exists, run `install` again.

Today `serve()` resolves the path once and hands a string to `TmuxPanes`,
`Control`, the typist and the launcher. These take a resolver instead (or
resolve at call time). When tmux is not found, pane listing returns nothing
and no session gets the tmux route, as today. The wrapper
(`0v5rvi5w claude`) already looks tmux up on each run and keeps doing so.

The lookup is a handful of `stat` calls. If that shows up as a cost in the
pane refresh loop, a short cache (a few seconds) is fine. *(Builder's
call.)*

An existing unit already carries `OVERVIEW_TMUX`, so it gets the new
behaviour as soon as the new code runs. No new variable is added.

### The checks module

One module in `packages/service/src` produces a list of results:

```ts
interface Check { id: string; status: 'ok' | 'warn' | 'fail'; text: string; fix?: string }
```

All outside access (PATH, running a program, reading files, HTTP) is
injected so the checks are unit-tested without the real machine.

| id | ok when | otherwise |
|---|---|---|
| `node` | Node is at least the minimum | fail |
| `tmux` | found, and at least the minimum version | warn. Missing: "sessions in a plain terminal get no prompt box", fix `sudo apt install tmux`. Too old: says the version and the minimum. |
| `window-calls` | `gnome-extensions info` says ACTIVE | warn: jumping to terminal windows will not work |
| `code` | on PATH | warn: the VS Code extension cannot be installed |
| `gnome-terminal` | on PATH | warn: "New session" and "Resume…" cannot open a terminal |
| `zenity` | on PATH | warn: "New session" cannot ask for a folder |
| `hooks:<dir>` | one line per config folder that exists; the settings file has the hooks pointing at the installed hook scripts | fail, fix `0v5rvi5w install`. A folder that does not exist gets no line. A settings file that is not valid JSON is a fail whose fix is "repair the file, then run `0v5rvi5w install`". *(My call.)* |
| `command` | `0v5rvi5w` resolves on PATH | warn, with the exact line to add, for example `export PATH="$HOME/.local/bin:$PATH"`. Skipped when running from the repo checkout. |
| `service` | the service answers on its port | fail, fix `systemctl --user status 0v5rvi5w` or `0v5rvi5w install` |

A tmux below the minimum is still used: the minimum is advice, the
resolver does not probe versions, and the panel message is only for tmux
not being found. *(My call.)*

Missing optional programs are warnings *(my call)*: a VS Code-only user is
fine without tmux, and none of them stop the dashboard from showing
sessions.

### The service's own view

The service exposes `GET /api/health` on loopback. It returns its version,
its Node version, and the results of the checks that depend on the
service's environment: `tmux`, `gnome-terminal` and `zenity`. They are
computed on request, so the answer is current.

### `0v5rvi5w doctor`

Runs every check in the shell, then asks the service for its view. For each
check the service also reports, when the shell says ok and the service does
not, `doctor` prints an extra fail line that quotes what the service sees.
The fix depends on the program *(my call)*:

- tmux not found by the service: run `0v5rvi5w install`, which records the
  path for the service.
- tmux found by both but at different paths: a warn line naming both
  paths; the fix is `0v5rvi5w install`, which records the shell's tmux.
- `gnome-terminal` or `zenity` not found by the service: there is no
  recorded path for these, so the line says the service's PATH does not
  include the folder and names it; the fix is to install the program
  system-wide. Giving them recorded paths too is out of scope.

A service that is running but has no `/api/health` (one from before this
change) is reported as a fail: restart it with `0v5rvi5w install`. It also prints
a fail line when the running service's version differs from the command's
version (a service that was not restarted after an upgrade).

```
ok    Node 20.11 (needs 18 or newer)
ok    tmux 3.4 at /usr/bin/tmux
FAIL  tmux: the service cannot find it (its PATH differs from this shell). Run: 0v5rvi5w install
ok    Window Calls extension is active
warn  zenity not found: "New session" cannot ask for a folder. Fix: sudo apt install zenity
ok    hooks in ~/.claude
ok    service is running on port 4777
```

Exit status is 1 when any line is a fail, otherwise 0 *(my call)*. Output
is plain text with no colour, so it pastes cleanly into a bug report. The
usage line gains `doctor`.

### `install`

After its actions, `install` prints the same check lines in place of
today's two ad hoc lines about tmux and Window Calls. It skips the
`service` and `hooks` checks in a dry run, since nothing was written. It
keeps writing `OVERVIEW_TMUX` into the unit when tmux is found. Its exit
status does not depend on the check lines at all, fail lines included
*(my call)*: it exits non-zero only for the errors it does today, so
`scripts/container-check.sh` (no systemd in the container) keeps passing.
Because the check runs right after the restart, the `service` check in
`install` retries for up to about five seconds before reporting a fail. The existing `tmuxPath` test option keeps
working (or is replaced by an equivalent injection).

### The panel

When a session is not a background session, has no control route, and the
service cannot find tmux, the place where the prompt box would be shows:

> tmux is not installed, so this session cannot be typed into from here.
> Install it (`sudo apt install tmux`) and start the session again.

"Start the session again" is there because installing tmux does not give
an already running session a route. How the panel learns this (a field on
the panel state or on each item) is the builder's call; it must come from
the service's live lookup, not from a value fixed at startup. Sessions with
no route for another reason look as they do today.

### Minimum versions

- A script in `scripts/` runs a real tmux smoke test inside an Ubuntu
  container, in the style of `scripts/container-check.sh`: start a session
  through the wrapper with a stand-in `claude`, send a prompt and an
  interrupt through the real tmux typist, and assert the text arrives. Run
  it on Ubuntu 22.04 (tmux 3.2a) and 24.04 (tmux 3.4).
- The stated tmux minimum is the oldest version that passes; 3.2a is the
  target. If 3.2a fails for a reason that is cheap to fix, fix it;
  otherwise state 3.4 and record why.
- Node: run the unit tests and `container-check.sh` on Node 18. If both
  pass, lower `engines.node` to `>=18` (Ubuntu 24.04 ships Node 18);
  otherwise keep `>=20`. The `node` check uses whichever is stated.
- Ubuntu 22.04 ships Node 12, which cannot run the command at all, so
  `doctor` cannot report it. The README (#22) covers that case.
- These container runs are manual for now; #21 puts them in CI.

**Results (2026-12-02).** `scripts/versions-check.sh` passed on Ubuntu 22.04
(tmux 3.2a) with Node 20, and on Ubuntu 24.04 (tmux 3.4) with Node 18 and
Node 20: 13 tests drive the real tmux, then the whole suite runs.
`scripts/container-check.sh` (packaged install, real `install`, `serve` and
`doctor`) passed on Node 18 and Node 20. The stated minimums are therefore
**tmux 3.2** and **Node 18**; `engines.node` is `>=18`.

Two things the runs showed:

- The hook scripts need `curl`, which this design did not list and stock
  Ubuntu desktop does not ship. `doctor` and `install` now check for it; a
  missing `curl` is a fail, because without it sessions update late and
  requests cannot be answered from the panel.
- tmux needs a UTF-8 locale. With none (a bare container), tmux 3.2a
  replaces the tab in the pane listing and the `·` in the window title with
  `_`, so no pane is matched. A desktop session has a UTF-8 locale; a
  service started some other way may not. This is not checked yet.

## Left to the builder

- Module and function names, and how the resolver is threaded through.
- How the `hooks` check reuses the existing settings code.
- How the bin folder for the PATH line is derived from the install layout.
- The shape of the panel field and the component that shows the message.
- Exact wording of lines not quoted above.

## Testing

- Unit tests for the resolver order, each check, the `doctor` comparison
  with the service view, the exit status, the `install` output, the
  endpoint, and the panel message.
- Nothing in the tests or scripts starts or restarts the real service,
  installs the real extension, or writes to the real home folder. Container
  scripts cover the real-machine parts.
