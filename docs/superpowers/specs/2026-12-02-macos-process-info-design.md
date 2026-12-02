# Process information on macOS (part of issue #16)

## Intent

The service learns about processes by reading `/proc`: whether a session's process is alive and when it
started, its parent chain, its name and its terminal. macOS has no `/proc`, so every lookup fails there:
the session scan drops every session and the board is empty. This is the first step of macOS support
(#16): with it, `0v5rvi5w serve` started by hand on macOS shows the running sessions, and the tmux and
VS Code routes can be tried. Everything else in #16 (install, jump, launching terminals) builds on it.

## Goals

- On macOS the service gets the same five facts about a process as on Linux: alive and start time, parent
  chain, name, controlling terminal, and (where possible) executable path.
- The session scan accepts the registry files Claude Code writes on macOS (`"pidDomain": "darwin"`,
  `procStart` as a date string).
- The platform is chosen once, at startup. Callers do not know which one is in use.
- The 3 tests that fail on macOS today for this reason pass, and the full suite passes on macOS on top
  of `fix/macos-baseline`.

## Non-goals

- Recognising macOS terminal apps or VS Code for jump (`jump.ts` still looks for `gnome-terminal` and
  `code`): item 8 of the macOS list.
- The service's PATH under launchd, the installer, the terminal launcher: items 5 to 9.
- The exact executable of a running session on macOS (see "Executable path").
- Windows or other platforms. Any platform that is not macOS gets the Linux implementation, as today.

## Anti-goals

- Any change in what the service does on Linux. The Linux functions keep their code and their tests.
- The service blocked for a noticeable time each second by process lookups.
- A new dependency or a compiled helper.
- A session shown under the wrong process because a pid was reused.

## What was checked

On macOS 15.7 (Apple Silicon), Claude Code 2.1.334, two live sessions:

- The registry's `procStart` is a date string in UTC, for example `Wed Dec  2 06:27:35 2026`.
  `TZ=UTC LC_ALL=C ps -o lstart= -p <pid>` prints exactly that (plus trailing spaces). Without `TZ=UTC`
  `ps` prints local time.
- `ps -axo pid=,ppid=,stat=,tty=,lstart=,comm=` for all 566 processes took about 30 ms and 77 kB. The
  same columns for one pid took about 1.6 ms.
- `comm` is the last column and can hold a full path with spaces
  (`/Applications/Visual Studio Code.app/Contents/MacOS/Code`). A login shell shows as `-/bin/zsh`. The
  session processes show as `claude`.
- `tty` is `ttys001` for a terminal and `??` for none. `stat` starts with `T` for a stopped process.

Not checked: tmux on macOS (not installed on the machine). tmux reports a pane's terminal as a device
path, so the terminal is expected as `/dev/ttys001`.

## Approaches

1. **One `ps` per lookup.** Always fresh and the least code. Each lookup costs about 1.6 ms during which
   the service is blocked; a parent chain is five or more lookups, per session, several times a second.
2. **One snapshot of all processes per refresh; lookups read from it (chosen by Ben).** One `ps` run in
   the background each second. Lookups stay instant and synchronous, so calling code keeps its shape.
   Facts can be up to a second old.
3. **A native helper using the macOS process API.** Fast and fresh, but a compiled binary per CPU type
   and a build step. Ruled out: no new dependencies.

Approach 2 was picked because it does not block the service and leaves the callers alone.

## Design

### One interface, two implementations

A new module defines the interface and picks the implementation:

```ts
interface ProcInfo {
  /** Start time as the registry writes it on this platform; undefined when the process is not live. */
  startOf(pid: number): string | undefined;
  /** Parent chain, nearest first; stops at pid 1 or a missing process. */
  ancestors(pid: number): number[];
  /** Short process name (no directory). */
  comm(pid: number): string | undefined;
  /** Controlling terminal as a device path. */
  ttyOf(pid: number): string | undefined;
  /** Executable path, when the platform can tell. */
  exeOf(pid: number): string | undefined;
  /** Brings the facts up to date. Linux: nothing to do. macOS: takes a new snapshot. */
  refresh(): Promise<void>;
}
```

- **Linux:** the existing functions in `proctree.ts` and `registry.ts` (`procStartOf`), unchanged, plus
  `exeOf` holding the `readlink /proc/<pid>/exe` that is in `commands.ts` today. `refresh` does nothing.
- **macOS:** a new class that holds the snapshot (below).
- `cli.ts` creates one `ProcInfo` from `process.platform` (`darwin` → macOS, anything else → Linux) and
  passes its functions to everything that needs them: the registry scan, `Control`, `makeJump`,
  `sessionFocused`, the quitter's `alive`, the HTTP server (`ancestors`, `comm`) and `claudePathFor`.
  The default arguments that reach for the Linux functions directly (`scanRegistry`'s `procStart`,
  `applyHook`'s `realAncestors` / `realComm`) stay for tests, but `serve` no longer relies on them.

### The macOS snapshot

- Command: `/bin/ps -axo pid=,ppid=,stat=,tty=,lstart=,comm=` with `TZ=UTC` and `LC_ALL=C` added to the
  environment, run with an argument array, asynchronously, with a timeout (my call: 5 s) and an output
  limit well above the observed size (my call: 8 MB).
- Parsing, per line: pid, ppid, stat and tty are the first four whitespace-separated fields; `lstart` is
  the next five (weekday, month, day, time, year); `comm` is the rest of the line, spaces included. A
  line that does not fit is skipped.
- From each row:
  - `startOf`: the five `lstart` fields joined the way the registry writes them. A process whose `stat`
    starts with `T` and whose tty is `??` gives undefined: the rule `liveProcStart` has on Linux
    (stopped and without a terminal, it can never come back).
  - `comm`: the part after the last `/`, and without a leading `-` (login shells). So `claude`, `Code`,
    `zsh`. The hook-to-session match in `http.ts` (`=== 'claude'`) then works as it is.
  - `ttyOf`: `/dev/` + tty; undefined for `??`.
  - `ancestors`: walks `ppid` through the table with the same stops as on Linux (pid 1, a missing
    process, a loop, 64 levels).
- **Comparing start times.** `scanRegistry` compares the registry's `procStart` with the live value as
  exact strings. Both sides are compared after trimming and collapsing runs of spaces to one, so a
  difference in padding (`Dec  2` or `Dec 2`) cannot hide every session. For Linux's digit strings this
  changes nothing. The same comparison is used by the quitter's `alive`. (My call.)

### Freshness

- `serve` awaits the first `refresh()` before the first store refresh, so the board is right from the
  first page load.
- The one-second tick starts a `refresh()` and runs the rest of the tick (store refresh, spool, seen,
  asks, and the tmux pane refresh on every second tick that runs) when it finishes. The tick is an
  inline function in `serve()` today; it moves into its own module so it can be tested, as `asktick.ts` was. If a refresh is still running when the next tick comes, that tick is skipped.
  On Linux `refresh()` resolves at once, so the tick behaves as today.
- **A pid that is not in the snapshot** may be a process started since: typically the shell that runs a
  hook of a session less than a second old. For `ancestors`, `comm` and `ttyOf`, a miss triggers one
  direct `ps -o … -p <pid>` (synchronous, same columns and environment, short timeout; my call: 1 s) and
  the row is added to the table. A pid that is still missing is remembered as missing until the next
  snapshot, so a dead pid costs one lookup, not one per call.
- **Hooks.** Every hook event carries the hook script's parent pid, and `applyHook` walks up from it to
  the nearest `claude`. If Claude Code starts the hook script directly, that parent is the session itself
  and is in the snapshot. If it goes through a shell that stays around, the parent is new for every
  event, and each event costs one direct lookup (about 1.6 ms); its parent, the session, is then found in
  the snapshot. Which of the two happens on macOS was not measured; the cost of the worse case is
  accepted, since hook events come a few per second at most.
- `startOf` never does that direct lookup. It is called for every registry file every second, including
  files left behind by dead sessions; a new session simply appears with the next snapshot, at most a
  second late.
- **Consequence, accepted:** a process that has just exited is seen as alive until the next snapshot (up
  to about a second). Pid reuse is still caught, because the start time is compared.
- **When `ps` fails** (timeout, error, unparsable output): the previous snapshot stays in use and the
  failure is logged once per run of failures, not every second. Sessions do not vanish from the board
  because of one bad `ps` run. A snapshot older than 10 seconds is no longer trusted: lookups then answer
  "unknown" and the board is empty, as it also is when no snapshot was ever taken. An empty board is
  preferred to one that keeps showing ended sessions, and to a quit that reports "still running" for a
  process that is gone. (My call.)

### Executable path

`claudePathFor` (`commands.ts`) uses the running session's own binary so the slash-command list matches
its version. On Linux that stays. On macOS `exeOf` returns `comm` when it is an absolute path that exists,
otherwise undefined, and `claudePathFor` falls back to `claude` on PATH as it does today when the link
cannot be read. For the sessions observed, `comm` was the bare name `claude`, so in practice macOS uses
the PATH fallback. Known limit: with several Claude Code versions installed the list may come from a
different version than the session's. `OVERVIEW_CLAUDE` still overrides both.

### Tests

- Parser and table tests against captured `ps` output with generic names: a path with spaces, a login
  shell, `??`, a stopped process without a terminal, a malformed line, a parent loop.
- The miss path with a fake runner: one direct lookup, then none until the next snapshot; `startOf`
  never triggers one.
- The failure path: a failing runner keeps the previous table, and stops trusting it after 10 seconds.
- `scanRegistry` with a darwin-style registry entry, including the padding difference.
- The tick: skipped while a refresh is running.
- Real-system tests are per platform: the three existing `/proc` tests run on Linux only; a matching set
  runs on macOS only (this process has a start time in the `lstart` form, a non-empty parent chain and a
  name). No test starts sessions, terminals or tmux.

## Left to the builder

- Module and class names, and whether the Linux functions move or are wrapped where they are.
- How the runner is injected for tests.
- The exact log wording.

## Calls made by Claude, for Ben to check

- Space-collapsing comparison of start times, on both platforms.
- `startOf` reads only the snapshot; only `ancestors`, `comm` and `ttyOf` look a missing pid up directly.
- A failed `ps` keeps the previous snapshot for up to 10 seconds; after that the board is empty.
- One direct lookup per hook event is acceptable if hooks turn out to run under a shell that stays around.
- Timeouts of 5 s (snapshot) and 1 s (single lookup); 8 MB output limit.
- macOS uses the PATH fallback for the slash-command lookup's `claude`; no attempt to find the exact binary.
- The whole tick waits for the snapshot (and is skipped if the previous one is still running), instead of
  refreshing the snapshot on a separate timer.
- Any platform other than macOS gets the Linux implementation.
- This branch (`feat/macos-process-info`) is based on `fix/macos-baseline`, so the suite can be fully
  green on macOS; it should merge after that branch.
