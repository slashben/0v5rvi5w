# Honest doctor on other desktops, `--help`, and a lighter idle service

Issues: #37, #38, #39, #40. Support for other desktops is a separate request: #50.

## Why

A user on MATE (X11) reported four things. Two are `doctor` being wrong on a desktop the README says is
not supported: it reports `ok` for a `gnome-terminal` that is a symlink to `mate-terminal`, and it advises
the user to run `doctor` "on the GNOME desktop". One is `--help` exiting with code 1. One is the cost of the
idle service: steady CPU with no browser tab open, and a high memory peak at startup.

## Goals

- `doctor` (and `install`, which prints the same checks) says plainly when the desktop is not supported.
- `0v5rvi5w --help` and `-h` behave as users expect.
- The idle service spawns fewer processes, with numbers before and after. (Less startup memory was a goal;
  the change for it was measured and dropped, see below.)

## Non-goals

- Making anything work on MATE, X11 or other desktops (#50).
- A configurable terminal emulator.
- `fs.watch` on the sessions folder, or any change to the 1 s session scan.

## Anti-goal

A supported machine (GNOME on Wayland, macOS) must see no change in `doctor` output or board behaviour,
except the new `ok` line for the desktop.

## Approaches for #39

1. **Targeted fixes (chosen).** Measure, fix the transcript tail reader and slow the tmux poll when no
   browser tab is connected, measure again. Small and low risk.
2. Targeted fixes plus `fs.watch` on the sessions folder. Rejected: a session that dies does not change its
   file, so a liveness poll stays anyway, and `fs.watch` behaves differently on macOS.
3. Memory only. Rejected: the tmux change is cheap.

For #37, Ben chose "honest doctor only" over supporting `mate-terminal`: Jump would still not work there,
so the board would be half-working.

## Design

### `--help` (#40)

`--help` and `-h` print the usage line to stdout and exit 0. An unknown command, or no command, keeps
today's behaviour: the same line on stderr, exit 1.

### Desktop check (#37, #38)

A new check `checkDesktop(probe)` with id `desktop`, Linux only, reads `XDG_CURRENT_DESKTOP` and
`XDG_SESSION_TYPE` from `probe.env`. `XDG_CURRENT_DESKTOP` is a colon-separated list (`ubuntu:GNOME`); GNOME
means one element equals `GNOME`, ignoring case.

| Case | Line | Other Linux desktop checks |
|---|---|---|
| GNOME and `wayland` | `ok`: GNOME on Wayland | as today |
| The desktop is set and is not GNOME, or the session type is set and is not `wayland` | `warn`: names what was found, says it is not supported and that Jump, "New session" and "Resume…" will not work; fix text points to issue #50 | `window-calls`, `gnome-terminal` and `zenity` are left out |
| Neither of the above: one or both variables unset, and nothing set speaks against GNOME on Wayland | `warn`: no desktop session here; fix: run `0v5rvi5w doctor` in a terminal on the desktop | `window-calls` is left out; `gnome-terminal` and `zenity` stay |

- The line comes right after `node` in `collectChecks`. The service's own list (`serviceChecks`, served at
  `/api/health`) is not changed: only `doctor` reads it, to compare the shell with the service, and the
  board does not show it. The comparison lines (`service-gnome-terminal`, `service-zenity`) already run
  only for checks that are present.
- `install` prints the same checks; it does not refuse to install on an unsupported desktop.
- On GNOME, `checkProgram('gnome-terminal')` also resolves symlinks. When the resolved file's name does not
  start with `gnome-terminal`, the line is a `warn`: it names the target and says "New session" and
  "Resume…" will not work. Resolving goes through the probe so tests can stand in for it.
- README: the troubleshooting text for `doctor` gets one sentence on the new line.

### Idle cost (#39)

Measure first, on a spare port (never 4777) with a throwaway home that holds a few large transcripts:
peak memory at startup and CPU time over five idle minutes with no tab. Repeat after the changes. The
numbers go in the pull request text and in a comment on #39.

- **Tail reader: measured and dropped.** The plan was to decode each newly read chunk once instead of
  re-joining everything. It was built and measured: startup peak 279 MB before and 296 MB after, and only
  about 9% less time per read. It was reverted; only a guard test (a multi-byte character and a line that
  span two read chunks) stays. Startup memory is therefore unchanged by this work.
- **tmux poll.** The pane map is refreshed every 2 s while it is watched, and every 10 s otherwise. It is
  watched while at least one browser tab is connected (an SSE client on `/api/events`), or while "seen on
  focus" could act: an editor window is focused and a session is finished and not yet seen. A tab that
  connects triggers a refresh at once.
- **`store.touch()`.** No change: it already publishes only when the views changed. This is said in the
  reply on #39.
- Known effect: while the map is not watched, the route shown for a new tmux session can be up to 10 s old.
  Nothing acts on it in that state.

## Delivery

One branch (`fix/desktop-help-idle`), merged with a merge commit. Changelog lines under `[Unreleased]`.
The issues stay open until the release.
