# `install`, `uninstall` and `doctor` on macOS (part of issue #16)

Status: Ben chose PATH approach B on 2026-12-02.

## Intent

On macOS today `0v5rvi5w serve` works when started by hand, but `install` writes a systemd unit and calls
`systemctl`, which do not exist there. So there is no service that starts at login, and without a clean
install nobody gets the hooks, which the panel needs to answer requests. This step makes `install`,
`uninstall` and `doctor` do the right thing on macOS. It covers items 5 to 7 of the macOS list.

## Goals

- `0v5rvi5w install` on macOS: writes the hook scripts, adds the hooks to `settings.json`, installs the
  VS Code extension, and starts the service as a launchd agent that also starts at each login.
- `0v5rvi5w uninstall` on macOS undoes that.
- `0v5rvi5w doctor` on macOS reports only what applies to macOS, with macOS fixes.
- The service started by launchd finds `tmux`, `claude` and `git` in the usual macOS places.
- Linux behaviour and output do not change.

## Non-goals

- Jump, "New session", "Resume…" and the folder picker on macOS (items 8 to 10).
- Privacy prompts (item 11). The agent runs `node`, so macOS may ask whether "node" may read Documents or
  Desktop when a workspace there is opened in the panel. Not handled here.
- Moving files to `~/Library/Application Support`. Hook scripts, config and state keep their current
  paths (`~/.local/share/0v5rvi5w`, `~/.config/0v5rvi5w`, `~/.local/state/0v5rvi5w`). *(My call: one set
  of paths in the code, docs and hook entries; these folders are normal for command-line tools on macOS.)*
- Log rotation.

## Anti-goals

- The rules for the installer still hold: existing `settings.json` hooks are kept, the file is backed up,
  and running `install` twice gives the same result.
- `install` must not fail because an optional program is missing.
- `doctor` must not say "ok" for something the running service cannot use.
- No shell: `launchctl` and `code` get argument arrays.

## Facts checked on this Mac (macOS 15, Apple silicon)

- A launchd agent starts with `PATH=/usr/bin:/bin:/usr/sbin:/sbin`. `launchctl getenv PATH` is empty.
- `node` and `tmux` are in `/opt/homebrew/bin`, `claude` is in `~/.local/bin`, `git` and `curl` are in
  `/usr/bin`. None of the first three is on the agent's default PATH.
- `code` is not on the shell PATH. It exists at
  `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`.
- On macOS the service cannot read a session's executable from the process table (`ps` shows `claude`),
  so the slash-command lookup falls back to `claude` on the service's PATH.

## Approaches considered

How the service finds programs under launchd:

- **A. Copy the shell's PATH into the agent at install.** Complete on the day of install. It goes stale
  (a new nvm version, a removed folder), and Ben rejected the same idea for the systemd unit in #20.
- **B. A fixed PATH of the usual macOS folders (chosen by Ben).** The agent gets
  `~/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/opt/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`.
  This covers Homebrew on both chip types, MacPorts and the standard `claude` location, and never goes
  stale. tmux is also recorded in `OVERVIEW_TMUX`, exactly as on Linux. A program in an unusual folder
  (for example `claude` installed with npm under nvm) is not found; `doctor` reports that.
- **C. No PATH; record each program's absolute path, as for tmux.** Most exact, but needs one variable per
  program, and each new program the service starts needs another.

How the code is split: one small "service manager" interface with a systemd and a launchd implementation,
picked by platform, the same shape as `createProcInfo`. The alternative, `if (darwin)` branches inside
`install()`, was dropped because install and uninstall would each carry two interleaved command sequences.

## Design

### Service manager

```ts
interface ServiceManager {
  /** The file install writes, for the action line. */
  file: string;
  /** Action line text, e.g. "write <file>, then systemctl --user daemon-reload, enable and restart 0v5rvi5w". */
  describeInstall: string;
  /** Writes the definition and (re)starts the service. Failures of the manager's commands become warnings. */
  install(spec: { node: string; cliJs: string; tmux?: string }): Promise<void>;
  /** Stops the service and removes the definition. */
  uninstall(): Promise<void>;
  /** For the doctor line when the service is down. */
  statusHint: string;
}
```

`createServiceManager(platform, { home, exec, uid, emit, dry })` returns the launchd one for `darwin` and
the systemd one otherwise. The systemd one is today's code, moved without changing what it writes or runs.
`InstallOpts` gains `platform` (default `process.platform`) and `uid` (default `os.userInfo().uid`) so
tests choose. Exact names are the builder's call.

### The launchd agent

- Label: `io.github.slashben.0v5rvi5w`. *(My call: launchd labels are reverse-DNS by convention, and the
  repo is the only domain the project has.)*
- File: `~/Library/LaunchAgents/io.github.slashben.0v5rvi5w.plist`, mode 0644, written atomically.
- Contents:
  - `ProgramArguments`: the absolute `node` (found as today, symlinks kept), the absolute `cli.js`, `serve`.
  - `RunAtLoad`: true.
  - `KeepAlive`: `{ SuccessfulExit: false }`, the launchd form of `Restart=on-failure`. launchd waits
    10 s between restarts by default.
  - `EnvironmentVariables`: `PATH` (approach B, with the home folder written out) and `OVERVIEW_TMUX`
    when tmux was found.
  - `StandardOutPath` and `StandardErrorPath`: `~/Library/Logs/0v5rvi5w.log`. The service prints a line
    at start and on errors, so the file grows slowly; it is not rotated.
- Every value is XML-escaped (`&`, `<`, `>`), since a home folder or install path may contain them.

Install runs, with `<domain>` = `gui/<uid>`:

1. `launchctl bootout <domain>/<label>`: stops a loaded agent. Failing because none is loaded is normal
   and prints nothing.
2. Wait until `launchctl print <domain>/<label>` fails, at most 5 s. `bootout` returns before the agent
   is gone, and `bootstrap` fails while it is still there.
3. `launchctl enable <domain>/<label>`: clears a "disabled" mark left by an earlier manual disable.
4. `launchctl bootstrap <domain> <plist>`: loads and, because of `RunAtLoad`, starts it.

Running `install` again repeats this and so restarts the service with the new files, as
`systemctl restart` does on Linux. A failing step prints a `warning:` line and install goes on, as today.

Uninstall runs `launchctl bootout <domain>/<label>` and removes the plist. The log file is left.

### Finding `code`

`findCode(env, home, platform)`: the first `code` on PATH; on macOS, if there is none, the first that
exists of `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code` and the same under
`~/Applications`. `install`, `uninstall` and the `code` check all use it. When nothing is found, install
still tries plain `code` and warns, as today.

### Checks and `doctor` on macOS

| id | macOS |
|---|---|
| `node`, `hooks:<dir>`, `hook-scripts`, `command` | unchanged |
| `curl` | unchanged check; the fix text has no `apt` (curl is part of macOS) |
| `tmux` | fix is `brew install tmux` |
| `code` | uses `findCode`; fix is "install VS Code" |
| `window-calls`, `gnome-terminal`, `zenity` | not run |
| `claude` | unchanged (the check #21 added) |
| `desktop` (new, macOS only) | always `warn`: "jump, New session and the folder picker are not available on macOS yet". *(My call: without it doctor is all "ok" while three features do nothing. Items 8 to 10 replace it with real checks.)* |
| `service` | when down, the fix is `0v5rvi5w install, or see ~/Library/Logs/0v5rvi5w.log` |

The service's own view (`/api/health`) reports `tmux` and `claude` on macOS, and `doctor` compares both,
with the lines #21 introduced. `install` records where `claude` was found (`OVERVIEW_CLAUDE_FOUND`) in the
agent as it does in the systemd unit, so a `claude` outside the fixed PATH still works. *(Changed when the
branch was merged with #21, which landed on `main` meanwhile.)*
The comparison text "its PATH differs from this shell" stays correct.

The panel's "tmux is not installed" message names `brew install tmux` on macOS: the service sends the fix
text with the hint, and the panel no longer hard-codes `sudo apt install tmux`.

### Docs

README: install and uninstall on macOS, what does not work there yet, and troubleshooting (`launchctl
print gui/$(id -u)/io.github.slashben.0v5rvi5w`, the log file). A `serve` started by hand must be stopped
before `install`, or the agent cannot bind the port.

## Testing

- Unit tests with a stub `exec` and a temp home, as the installer tests do today: plist contents and
  escaping, the `launchctl` sequence, the wait after `bootout`, dry run writes and runs nothing, a second
  run gives the same files, uninstall, `findCode`, the macOS check list and fix texts.
- Existing installer tests are pinned to `platform: 'linux'` so they keep testing systemd on any machine.
- No test loads a real agent.
- By hand, with Ben's go-ahead: `install --dry-run`, then `install` on this Mac, `doctor`, log out and
  in, answer a permission request and a choice question from the panel (the open observation from the
  last round), then `uninstall`.

## Left to the builder

File and function names, how the systemd code is moved, and how the fix text reaches the panel.
