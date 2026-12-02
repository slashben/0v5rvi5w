# 0v5rvi5w

0v5rvi5w ("Overview") is a local dashboard for Claude Code. It shows every running
session in three columns (Waiting, Working, Idle), a transcript panel for the one you
select, and a button that jumps to the terminal hosting it. From that panel you can also
answer a session's permission requests and questions, send it a prompt, or interrupt it
(see [Control from the panel](#control-from-the-panel)). It listens on loopback only.

![0v5rvi5w dashboard](docs/images/dashboard.png)

## Requirements

- Linux with GNOME on Wayland. macOS is partly supported, see [macOS](#macos)
- The "Window Calls" GNOME Shell extension (`window-calls@domandoman.xyz`), used to raise windows
- VS Code, for jumping into integrated terminals
- Node and npm
- Optional: `tmux`, for sending prompts to sessions outside VS Code
- Optional: `git`, for the branch, changed files and diffs in the Workspaces tab

## Install

```
npm install
npm run build
npm run package -w packages/vscode-ext
node packages/service/dist/cli.js install --dry-run   # preview
node packages/service/dist/cli.js install
```

Install changes, on this machine:

- Writes the hook scripts `~/.local/share/0v5rvi5w/hook.sh` and `ask.sh` (with the port filled in).
- Adds a hook entry for 10 events (SessionStart, SessionEnd, UserPromptSubmit, PreToolUse,
  PostToolUse, PostToolUseFailure, PermissionRequest, Notification, Stop, StopFailure) to
  `settings.json` in each configured Claude config dir (`PermissionRequest` uses `ask.sh`, which
  waits for your answer; the other nine use `hook.sh`). The first time, it saves
  `settings.json.0v5rvi5w-bak` next to it. Other hooks are left alone. Safe to run twice.
- Installs the VS Code extension `0v5rvi5w.0v5rvi5w` from the `.vsix` (`code --install-extension`).
- Writes the systemd user unit `~/.config/systemd/user/0v5rvi5w.service`, then enables and
  restarts it. The unit runs `node packages/service/dist/cli.js serve`, so keep the repo in place.
- Records the path of `tmux` in the unit (`OVERVIEW_TMUX`) and says whether it was found.
- Warns if the Window Calls extension is not active.

Uninstall: `node packages/service/dist/cli.js uninstall` (also takes `--dry-run`). It stops and
removes the unit, uninstalls the VS Code extension and removes our hook entries. The
`.0v5rvi5w-bak` backups are kept, and the hook script stays as a no-op stub so sessions that
still have the hook loaded are unaffected.

### macOS

macOS support is in progress (issue #16). The board, transcripts, `install`, `uninstall` and `doctor` are built for it; answering
requests and sending prompts from the panel use the same code as on Linux. Jump, "New session",
"Resume…" and the folder picker work with Terminal.app and VS Code:

- **Jump** to a session in Terminal.app selects its tab and brings its window to the front. For a
  session in a VS Code terminal, the terminal is shown and that VS Code window comes to the front
  (a window with an unsaved multi-folder workspace, or without the extension connected: VS Code comes
  to the front, you pick the window). For another terminal app, such as Ghostty, the app comes to
  the front and you pick the window; a terminal whose shells do not run under its app is answered
  with "terminal not recognized".
- **"New session" and "Resume…"** open a new Terminal.app window, whatever terminal you normally use.
  The window runs your login shell, so `claude` and `tmux` are found as in a window you open yourself.
  When the session ends the window stays open, unless your Terminal profile closes it. A profile
  with its own start command, or a shell start-up file that asks a question, can keep the session from
  starting.
- **Permission.** The first jump to Terminal or the first "New session" makes macOS ask whether "node"
  may control Terminal; allow it. If you refuse, both report where to change it: System Settings →
  Privacy & Security → Automation. A `serve` started by hand is listed there under the terminal app it
  was started from, and after a Node upgrade macOS may ask again. While the question is open, the
  panel waits up to 10 seconds and then asks you to try again.
- Seen-on-focus works for VS Code terminals only, as on Linux.

`install` and `uninstall` are the same commands. On macOS they differ from the list above in this way:

- The service is a launchd agent, `~/Library/LaunchAgents/io.github.slashben.0v5rvi5w.plist`, which
  starts at login and restarts after a crash. Running `install` again restarts it. There is no
  systemd unit and no Window Calls check.
- The service's output goes to `~/Library/Logs/0v5rvi5w.log`. The file is not rotated.
- launchd gives an agent a short PATH, so the agent gets a fixed one:
  `~/.local/bin`, `/opt/homebrew/bin`, `/opt/homebrew/sbin`, `/usr/local/bin`, `/opt/local/bin` and
  the system folders. `tmux`, `claude` and `git` are found there; a program in another folder is not.
  The `tmux` and `claude` found at install are also recorded for the service, as on Linux.
- If `code` is not on your PATH, the copy inside `Visual Studio Code.app` (in `/Applications` or
  `~/Applications`) is used to install the extension.
- Get tmux with `brew install tmux`.

Stop a `serve` you started by hand before running `install`: the agent cannot start while the port is
taken.

## Using it

Open http://127.0.0.1:4777.

- **Waiting** has two kinds. Blocked: the session asked for a permission or asked you a question
  and cannot continue. Finished: the turn ended and you have not seen it yet. Blocked boxes sort first.
- **Working**: a turn is running; the box shows the current action and how long it has run.
- **Idle**: finished and seen, or never given a prompt.

A finished session counts as seen when you click its `↗` and the jump succeeds; when its panel is
open and the page is visible and the browser window focused (including when its turn ends
meanwhile); or when its terminal tab is active in a focused VS Code window for about two seconds.
GNOME Terminal sessions cannot be observed, so they need a click on the board. A blocked session
leaves Waiting only when the session moves on.

While you work in the panel (click in it, or focus or type in its fields) it widens to about two
thirds of the screen. It returns to its normal width when you click the board or a box, or press
Escape when no field has text in it. When a column gets narrow, its boxes hide the folder and model.

While the session works, a spinner line at the bottom of the transcript shows what it is doing and for
how long. It appears as soon as you send a prompt from the panel, and goes away when the turn ends, the
session asks for something, or you interrupt it.

A box shows `⧗ 2` when the session has background work running: agents, commands or monitors it started
in the background. The tooltip lists them, and the panel lists them above the prompt box with how long
each has run and what each agent is doing. When a turn ends while background agents still run, the
session stays in Working with "Waiting on 2 background agents", because it will wake up by itself when
they finish; nothing is expected from you. Background commands and monitors only count in the badge and
never hold the session, since a dev server never finishes. Limits: a background command that is killed
from outside the session keeps its badge until the session ends; an agent with no sign of life for 30
minutes is taken as gone; workflows are not tracked; and background work started before the dashboard
service (re)started is not shown.

"Quit session" in a session's panel ends it by typing `/quit` into its terminal, after you confirm.
A running turn is interrupted first. It is offered for sessions the dashboard can type into, and not
while a request is waiting for your answer. A VS Code terminal tab stays open after its session ends.

"Remote Control" in a session's panel connects it to claude.ai by typing `/remote-control` into its
terminal; a moment later the button becomes the "Open on claude.ai" link. It works while a turn is
running. If Claude Code asks something first (the one-time confirmation, or a login), the panel says
it did not connect and you finish in the terminal. Disconnect in the terminal, with `/remote-control` again.

The "Workspaces" tab lists each folder that has a running session: its sessions, its git branch and
changed files (when it is a git repository), and its files as a tree. A file opens read-only, with
syntax highlighting; a Markdown file is rendered; a changed file can be shown as its diff against
`HEAD`. Files that git ignores are hidden in the tree until "show all" is on. A folder leaves the tab
when its last session ends.

File references in a session's chat are links into that tab: the file name on a Read, Edit or Write
line, and paths Claude writes in backticks (`src/a.ts:42` opens the file at line 42). Only files inside
the session's own folder open; a path elsewhere is shown struck through. The browser's Back button
returns to the chat. Clicking the folder path in the panel, or a workspace label on the grouped board,
opens that workspace.

Limits: files over 1 MB and binary files are not shown, files over 200 KB are shown without colours,
and an open file is re-read only when it is opened or on "Refresh". File contents are served only to
the dashboard's own page on loopback, only for folders with a running session, and never from a
`.git` folder; ignored files such as `.env` can be opened.

A small "limited" mark (a dotted circle) means the session has sent no hook events yet (for example
it started before install), so its state comes from the registry alone and a permission prompt may
be missed. Restart the session for full tracking.

"group by workspace" (top right, remembered in the browser) wraps boxes in a frame per folder,
per column. Each workspace folder always has its own stripe color. The tab title shows the Waiting count.

"New session" (top right) starts a session without leaving the board: choose the Claude config folder,
the workspace folder ("Browse…" opens the desktop's folder dialog), the model, and optionally a name and
extra `claude` arguments. It opens a new GNOME Terminal window that runs the wrapper through your
interactive shell, so the session has the same environment as one you typed, and its own tmux session.
It needs `gnome-terminal`, and `zenity` for "Browse…".

"Resume…" brings back a closed session: choose the workspace (newest activity first; each workspace in the
Workspaces tab has its own "Resume…"), then one of its closed sessions, shown by its `/rename` name or
Claude's title, last activity, config folder and last prompt. It opens in a new terminal window the same
way, under the session's own config folder, with the session's own model unless you pick another. Running
sessions and sessions whose folder no longer exists are not listed.

Jump selects the terminal tab in VS Code and raises its window. For GNOME Terminal it raises the
window only, not the tab. Background sessions have no terminal; use `claude attach <name>`.

## Control from the panel

Besides watching, you can act on a session from its panel. Answering works for every session
started after install, in any terminal; sending a prompt or an interrupt needs tmux or VS Code
(see the table below).

- **Answer** a blocked session: Allow / Deny for a permission request (Deny can carry a message,
  and "Always allow" appears when Claude Code suggests a rule), or pick the option(s) or type your
  own answer for a question. The terminal keeps its own dialog and whichever answer comes first
  wins. The dashboard only answers what you click; nothing is approved automatically, and if the
  service is stopped the prompt behaves as it does without the dashboard.
- **Send a prompt**: type into the panel's prompt box (also slash commands such as `/status`).
- **Interrupt**: sends Esc, like pressing it in the terminal.

Prompts wait until the session is no longer waiting on a request, including while a command you
approved from the panel is still starting; Interrupt is available once you have answered from the panel.

Prompts and interrupts are typed into the session's terminal, so they need a route to it:

| Route | When | Needs |
|---|---|---|
| tmux | the session runs in a tmux pane | `tmux` on the machine |
| VS Code | the session runs in a VS Code integrated terminal | the 0v5rvi5w extension (reinstall it after upgrading) |
| none | anything else, and background sessions | the panel shows no prompt box; use jump |

For a session inside tmux, jump and seen-on-focus follow the terminal of the attached tmux client;
a detached tmux session cannot be jumped to (attach it first).

The wrapper starts Claude Code in its own tmux session and attaches to it, so the session always
has a tmux route:

```
node /path/to/0v5rvi5w/packages/service/dist/cli.js claude [args]
```

Install does not put a `0v5rvi5w` command on your PATH; run `npm link -w packages/service` in the
repo if you want one, and then `0v5rvi5w claude [args]` works too.

It runs `claude` directly, without tmux, when stdin or stdout is not
a terminal, when the arguments contain `-p`/`--print`, `-v`/`--version`, `-h`/`--help` or
`--bg`/`--background`, or when the first argument is a Claude Code subcommand (`mcp`, `agents`,
`doctor`, …). The session gets your shell's full environment and working directory (so the right
`CLAUDE_CONFIG_DIR`). Its options (mouse on, status bar off, 50 000 lines of history) apply to that tmux
session only. The tmux session ends when Claude exits; if Claude fails at once (a bad flag, an unknown
`--resume` id) its message and exit status stay on screen until you press Enter. If you want plain
`claude` to do this, add an alias yourself; it is your choice and the installer never creates it:

```
alias claude='node /path/to/0v5rvi5w/packages/service/dist/cli.js claude'
```

Limits: plan approval (`ExitPlanMode`) is answered in the terminal, and so are questions in bypass
mode (untested); the panel shows no buttons for them, only jump. If you deny in the terminal, the
box can stay in Waiting until the next prompt or stop.

To upgrade, rebuild, repackage the extension and re-run `install`.

## Configuration

Optional file `~/.config/0v5rvi5w/config.json` (honors `XDG_CONFIG_HOME`):

- `configDirs`: Claude config directories to read. Default `["~/.claude", "~/.claude-personal"]`.
- `port`: default `4777`.
- `defaultWorkspace`: the folder the "New session" form starts with. The first entry of `configDirs` is
  the form's default config folder. No default.

Invalid values fall back to the defaults. Re-run `install` after changing the port (the hook script
embeds it), and set the VS Code setting `0v5rvi5w.port` to match.

## Where state lives

`~/.local/state/0v5rvi5w/` (honors `XDG_STATE_HOME`):

- `seen.json`: per session, when you last saw a finished turn. Survives restarts.
- `spool.jsonl`: hook events the hook script saved while the service was down; replayed on start (capped at 1 MiB).
- `events.jsonl`: log of the hook events the service received, for debugging.

## How it works

Claude Code hooks call `hook.sh`, which posts the event to the service and exits at once; if the
service is down, it appends to the spool. `PermissionRequest` calls `ask.sh` instead, which posts
the request and waits until you answer in the panel or the terminal; it always exits 0 and prints
a decision only when you answered in the panel. The service turns events into per-session state with a
pure function (`packages/core/src/state.ts`) and streams the board to the page (server-sent events).

Each running session also writes `<config dir>/sessions/<pid>.json`. That registry says which
sessions exist, their names and pids, and is a safety net: it corrects missed hooks (for example
an Esc interrupt sends no Stop) and gives state to sessions without hooks. It is an internal Claude
Code format and may change between versions. Whether a session's process is still alive, and which terminal
it runs in, is read from `/proc` on Linux and from a `ps` snapshot, taken every second, on macOS. Transcript text comes from
`<config dir>/projects/*/<sessionId>.jsonl`. For jump, the VS Code extension reports each window's
terminals and selects one on request, then Window Calls raises the window over D-Bus (matched by title).
On macOS, jump uses `osascript` to select the Terminal tab with the session's tty and `open -a` for other
apps. "New session" writes what to start to a one-use file in `~/.local/state/0v5rvi5w/launch/` and has
Terminal type only `exec '<node>' '<cli.js>' open-session <id>`, so no value from the page is ever part of a
command line.

## Development

- `packages/core`: pure state logic, tool descriptions, transcript parsing
- `packages/service`: the server, CLI, installer, registry, jump, tmux and VS Code typing, `assets/hook.sh` and `assets/ask.sh`
- `packages/web`: the board page (Preact, built with Vite)
- `packages/vscode-ext`: the VS Code extension (connects to the service over WebSocket)

Tests: `npx vitest run`. Build: `npm run build`. Design: `docs/superpowers/specs/`.

## Troubleshooting

- Service: `systemctl --user status 0v5rvi5w`, `journalctl --user -u 0v5rvi5w`. "port ... already in use"
  means another instance is running.
- Service on macOS: `launchctl print gui/$(id -u)/io.github.slashben.0v5rvi5w` shows whether the agent is
  loaded and its last exit status; its output is in `~/Library/Logs/0v5rvi5w.log`.
- "VS Code extension not connected": the session runs under VS Code but its window has not
  registered. Check the extension is installed and enabled, reload the window, and check the port setting.
- "window not found": no window title matched the workspace folder. Titles must contain the folder
  name; two windows with the same folder name give "ambiguous window". Check Window Calls is enabled
  (`gnome-extensions info window-calls@domandoman.xyz`).
- A session stuck with the limited mark: it has never sent a hook event. Restart the session.
