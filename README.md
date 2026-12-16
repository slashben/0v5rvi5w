# 0v5rvi5w

0v5rvi5w ("Overview") is a local dashboard for Claude Code. It shows every running
session in three columns (Waiting, Working, Idle), a transcript panel for the one you
select, and a button that jumps to the terminal hosting it. From that panel you can also
answer a session's permission requests and questions, send it a prompt (typed or dictated), or interrupt it
(see [Control from the panel](#control-from-the-panel)). It listens on loopback only.
It runs on Linux (GNOME on Wayland) and macOS.

![The board: a prompt is sent from the panel, the session works, asks for a permission and finishes](docs/images/demo.gif)

## What works

- **Linux with GNOME on Wayland.** Tested on Ubuntu 24.04 (GNOME 46) with Claude Code 2.1.334.
- **macOS.** Tested on macOS 15.7 with Claude Code 2.1.335. Jump, "New session" and "Resume…" work
  with Terminal.app and VS Code; other terminal apps are only brought to the front. See [macOS](#macos).
- **Claude Desktop sessions (macOS).** Code sessions started in the Claude Desktop app show on the
  board, and Jump opens them in the app. They get a "Message to session" box instead of a prompt box:
  the text arrives as a message from another session, and there is no interrupt, quit or Remote Control.
  Tested with Claude Code 2.1.335. See [Control from the panel](#control-from-the-panel).
- Other desktops and X11 are not supported.
- It reads Claude Code's session registry, an internal file format that may change between
  Claude Code versions.

## Requirements

On Linux (for macOS see [macOS](#macos)):

Required:

- Node 18 or newer, with npm
- `curl`, used by the hooks
- Claude Code

Recommended:

- tmux 3.2 or newer. Without it, a session in a plain terminal can still be watched, answered and
  jumped to, but it gets no prompt box: you cannot send it a prompt, interrupt it, quit it or turn on
  Remote Control from the panel. It usually gets the weaker "Message to session" box instead (see the
  routes table). Sessions in a VS Code terminal do not need tmux.

For jumping to a session's window:

- The [Window Calls](https://extensions.gnome.org/extension/4724/window-calls/) GNOME Shell
  extension (`window-calls@domandoman.xyz`). `0v5rvi5w doctor` prints the command that installs it
  (see [Check it works](#check-it-works)).
- VS Code with `code` on the PATH, for sessions in its integrated terminal.

For "New session" and "Resume…":

- `gnome-terminal`, and `zenity` for the "Browse…" button.

Optional:

- `git`, for the branch, changed files and diffs in the Workspaces tab.

## Install

```
npm install -g https://github.com/slashben/0v5rvi5w/releases/download/v0.4.0/0v5rvi5w-0.4.0.tgz
0v5rvi5w install --dry-run   # preview
0v5rvi5w install
```

If `npm install -g` fails with a permission error, the global npm folder belongs to root. Either
install into your home folder:

```
npm install -g --prefix ~/.local https://github.com/slashben/0v5rvi5w/releases/download/v0.4.0/0v5rvi5w-0.4.0.tgz
```

and make sure `~/.local/bin` is on your PATH, or run the first line with `sudo`. In both cases run
`0v5rvi5w install` as yourself, without `sudo`.

`0v5rvi5w install` changes, on this machine:

- Writes the hook scripts `~/.local/share/0v5rvi5w/hook.sh` and `ask.sh` (with the port filled in).
- Adds a hook entry for 10 events (SessionStart, SessionEnd, UserPromptSubmit, PreToolUse,
  PostToolUse, PostToolUseFailure, PermissionRequest, Notification, Stop, StopFailure) to
  `settings.json` in each configured Claude config dir that exists (`PermissionRequest` uses `ask.sh`, which
  waits for your answer; the other nine use `hook.sh`). If a `settings.json` without these hooks
  exists, it is first saved as `settings.json.0v5rvi5w-bak` next to it. Other hooks are left alone.
  Safe to run twice.
- Installs the VS Code extension `0v5rvi5w.0v5rvi5w` from the package (`code --install-extension`).
- Writes the systemd user unit `~/.config/systemd/user/0v5rvi5w.service`, then enables and
  restarts it. The unit runs the installed package.
- Records in the unit where `tmux` and `claude` are (`OVERVIEW_TMUX`, `OVERVIEW_CLAUDE_FOUND`). The
  service uses these paths first, so run `0v5rvi5w install` again after you move or reinstall either.
- Ends with a list of what is missing and how to fix it, in the same form as `0v5rvi5w doctor`.

### Check it works

```
0v5rvi5w doctor
```

Each line starts with `ok`, `warn` or `FAIL`, and most lines with a problem end with `Fix:` and what
to do. Follow the fixes and run it again until no `FAIL` is left and the remaining warnings are for
things you do not need. It only reads; it changes nothing.

On a new machine the Window Calls extension is usually missing. `doctor` prints this command for it:

```
gdbus call --session --timeout 120 --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Extensions.InstallRemoteExtension window-calls@domandoman.xyz
```

Run it once and choose Install in the dialog that GNOME shows. If `doctor` then says the extension is
not active, follow the fix it prints.

Then open http://127.0.0.1:4777. Sessions that were already running before the install show a
"limited" mark until you restart them.

## Upgrade

```
npm install -g <URL of the new tarball>
0v5rvi5w install
```

Use the same `--prefix` or `sudo` as for the first install. `0v5rvi5w install` restarts the service
and installs the new VS Code extension; reload open VS Code windows afterwards.

## Uninstall

```
0v5rvi5w uninstall
npm uninstall -g 0v5rvi5w
```

In that order, and with the same `--prefix` or `sudo` as for the install. `0v5rvi5w uninstall` (also
takes `--dry-run`) stops and removes the unit, uninstalls the VS Code extension and removes its hook
entries. It does not close terminal windows or end Claude sessions.

What is left afterwards:

- `~/.local/share/0v5rvi5w/hook.sh` and `ask.sh`, as stubs that do nothing, so sessions that still
  have the hook loaded are unaffected.
- `settings.json.0v5rvi5w-bak` in a Claude config dir, where a backup was made.
- `~/.local/state/0v5rvi5w/` (workspace colours, seen marks, the event log). `uninstall` prints the
  command that deletes it.
- `~/.vscode/extensions/0v5rvi5w.0v5rvi5w-<version>`, until VS Code is next started.

## macOS

Required: Node 18 or newer with npm, `curl` and Claude Code. Optional: tmux 3.2 or newer
(`brew install tmux`) and VS Code, with the same roles as on Linux. Nothing else is
needed: Terminal.app, `osascript` and `open` are part of macOS.

The board, transcripts, answering requests and sending prompts from the panel use the same code as on
Linux. Jump, "New session", "Resume…" and the folder picker work with Terminal.app and VS Code:

- **Jump** to a session in Terminal.app selects its tab and brings its window to the front. For a
  session in a VS Code terminal, the terminal is shown and that VS Code window comes to the front
  (a window with an unsaved multi-folder workspace, or without the extension connected: VS Code comes
  to the front, you pick the window). For another terminal app, such as Ghostty, the app comes to
  the front and you pick the window; a terminal whose shells do not run under its app is answered
  with "terminal not recognized". For a session started in the Claude Desktop app, the app comes to
  the front and is then asked to open that session; the app may ignore the request, and then you
  pick the session yourself.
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
- **Files in Documents, Desktop or Downloads.** When a session's workspace is under one of these
  folders, the Workspaces tab makes macOS ask once whether "node" may access files in that folder;
  allow it. To change the answer later: System Settings → Privacy & Security → Files and Folders.
- Seen-on-focus works for VS Code terminals only, as on Linux.

`install` and `uninstall` are the same commands. On macOS they differ from what [Install](#install) and [Uninstall](#uninstall) describe in this way:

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
- Config, state and hook scripts are in the same folders as on Linux (`~/.config/0v5rvi5w/`,
  `~/.local/state/0v5rvi5w/`, `~/.local/share/0v5rvi5w/`). Only the agent file and the log follow
  the macOS layout.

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
Sessions in GNOME Terminal or Terminal.app cannot be observed, so they need a click on the board. A blocked session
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

"Group by workspace" (on the Settings tab, remembered in the browser) wraps boxes in a frame per folder,
per column. Each workspace folder always has its own stripe color. The tab title shows the Waiting count.

"Theme" (on the Settings tab, remembered in the browser) chooses one of three themes: green (the
default), dark and light. In the transcript, your own messages have a left border and a tinted background.

"New session" (top right) starts a session without leaving the board: choose the Claude config folder,
the workspace folder ("Browse…" opens the desktop's folder dialog), the model, and optionally a name and
extra `claude` arguments. It opens a new GNOME Terminal window that runs the wrapper through your
interactive shell, so the session has the same environment as one you typed, and its own tmux session.
It needs `gnome-terminal`, and `zenity` for "Browse…". On macOS it opens a Terminal.app window and needs
neither; see [macOS](#macos).

"Resume…" brings back a closed session: choose the workspace (newest activity first; each workspace in the
Workspaces tab has its own "Resume…"), then one of its closed sessions, shown by its `/rename` name or
Claude's title, last activity, config folder and last prompt. It opens in a new terminal window the same
way, under the session's own config folder, with the session's own model unless you pick another. Running
sessions and sessions whose folder no longer exists are not listed.

After a restart, the board offers to bring back the sessions that were open. It remembers every open session
until you end it on purpose (Quit in the panel, `/exit` or Ctrl+D); a session that is killed, by a shutdown or
a closed terminal window, stays remembered. Whenever the board is empty and some of those sessions can be
resumed, "Restore last sessions?" lists them, all ticked. "Restore" resumes the ticked ones one after another,
each in its own terminal window as "Resume…" does; "Not now" forgets them. Sessions not seen running for 7
days are forgotten.

Jump selects the terminal tab in VS Code and raises its window. The VS Code window must have a
folder open, because the window is found by the folder name in its title. For GNOME Terminal it raises
the window only, not the tab. For macOS see [macOS](#macos). Background sessions have no terminal; use `claude attach <name>`.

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
- **Dictate a prompt**: click the microphone button in the prompt box, or hold Space for half a
  second, and speak; click again or release Space to stop. The browser recognises the speech on
  your machine, and the text is only sent when you press Enter or Send. This needs Chrome or Edge
  139 or later, and the first use may download the browser's speech pack for your language. In
  other browsers the button works once the optional Nemotron engine is added (see
  [Voice input](#voice-input)); without it the button is disabled there. Escape ends dictation at
  once and keeps the text written so far.
- **Interrupt**: sends Esc, like pressing it in the terminal.

Prompts wait until the session is no longer waiting on a request, including while a command you
approved from the panel is still starting; Interrupt is available once you have answered from the panel.

Prompts and interrupts are typed into the session's terminal, so they need a route to it:

| Route | When | Needs |
|---|---|---|
| tmux | the session runs in a tmux pane | `tmux` on the machine |
| VS Code | the session runs in a VS Code integrated terminal | the 0v5rvi5w extension, which `0v5rvi5w install` installs |
| message | no tmux or VS Code route, and the session has a messaging socket: Claude Desktop sessions, and plain-terminal sessions without tmux | nothing |
| none | anything else, and background sessions | the panel shows no prompt box; use jump |

The message route is not a prompt box. The panel shows "Message to session": the text reaches the
session over the local socket Claude Code sessions use to message each other, and the session's
Claude reads it as a message from another session (sent as `0v5rvi5w`), not as something you typed.
It normally acts on it, but it will not take it as approval for a pending request. Slash commands
are not run, and there is no interrupt, "Quit session" or "Remote Control" on this route. The same
waiting rule applies: no message while the session waits on a request. This socket is not a
documented interface (it was read from Claude Code 2.1.335); if a later version changes it, the box
goes away or a send reports that the session could not be reached or refused the message.

For a session inside tmux, jump and seen-on-focus follow the terminal of the attached tmux client;
a detached tmux session cannot be jumped to (attach it first).

The wrapper starts Claude Code in its own tmux session and attaches to it, so the session always
has a tmux route:

```
0v5rvi5w claude [args]
```

It runs `claude` directly, without tmux, when stdin or stdout is not
a terminal, when the arguments contain `-p`/`--print`, `-v`/`--version`, `-h`/`--help` or
`--bg`/`--background`, or when the first argument is a Claude Code subcommand (`mcp`, `agents`,
`doctor`, …). The session gets your shell's full environment and working directory (so the right
`CLAUDE_CONFIG_DIR`). Its options (mouse on, status bar off, 50 000 lines of history) apply to that tmux
session only. The tmux session ends when Claude exits; if Claude fails at once (a bad flag, an unknown
`--resume` id) its message and exit status stay on screen until you press Enter. If you want plain
`claude` to do this, add an alias yourself; it is your choice and the installer never creates it:

```
alias claude='0v5rvi5w claude'
```

Limits: plan approval (`ExitPlanMode`) is answered in the terminal, and so are questions in bypass
mode (untested); the panel shows no buttons for them, only jump. If you deny in the terminal, the
box can stay in Waiting until the next prompt or stop.

## Configuration

Optional file `~/.config/0v5rvi5w/config.json` (honors `XDG_CONFIG_HOME`):

- `configDirs`: Claude config directories to read. Default `["~/.claude", "~/.claude-personal"]`.
- `port`: default `4777`.
- `defaultWorkspace`: the folder the "New session" form starts with. The first entry of `configDirs` is
  the form's default config folder. No default.
- `voiceEngine`: the dictation engine, `"browser"` (default) or `"nemotron"`. See [Voice input](#voice-input).

Invalid values fall back to the defaults.

The Settings tab of the dashboard edits the first three entries and saves them to the file; its Voice section
saves `voiceEngine`. Other entries in the
file are kept. A save is refused when a folder you add does not exist, when a folder is listed twice, when the port is not a
whole number from 1 to 65535, or when the file is not a JSON object. A `config.json` that is a symbolic link is
written where it points.

- A changed default workspace applies at once.
- An added config folder is read at once, but its sessions show as "limited" until you run `0v5rvi5w install`,
  which adds the hooks to that folder.
- A removed config folder is no longer read. Its hooks stay in that folder's `settings.json`.
- A changed port is saved only. Run `0v5rvi5w install` to apply it (the hook script embeds the port, and
  install restarts the service), and set the VS Code setting `0v5rvi5w.port` to match.

The tab shows a note next to each entry that still needs `0v5rvi5w install`. If you edit the file by hand, restart
the service to apply the change; until then the tab says the file has changed.

## Voice input

Dictation has two engines. Both recognise speech on your machine; neither sends audio anywhere.

- **Browser (on-device)**, the default: the browser's own speech recognition. Nothing to install. Chrome or
  Edge 139 or later only, and the text has no punctuation.
- **Nemotron**, optional: NVIDIA's Nemotron streaming model, run by the dashboard's service. It writes
  punctuation and capitals, is better with technical terms, and does not depend on the browser's own
  speech recognition. English only. It has been run in Chrome on Linux x64 only so far; other browsers
  and macOS are untried.

The Voice section of the Settings tab chooses the engine and adds Nemotron. The choice is saved as
`voiceEngine` (`"browser"` or `"nemotron"`) in `config.json` and applies at once. If the chosen engine cannot
run in a browser (Nemotron not added, or a browser without on-device recognition), the page uses the other
one and the microphone button's tooltip says so.

**Add Nemotron** downloads, onto your machine only:

- the `sherpa-onnx-node` speech library (Apache-2.0) and its native files for your machine, from the npm
  registry;
- the model, from the [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) `asr-models` release. Model
  licensed by NVIDIA Corporation under the
  [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/).

That is a download of about 480 MB and about 700 MB on disk, in `~/.local/share/0v5rvi5w/voice/` (honors
`XDG_DATA_HOME`). Every file is checked against a checksum stored in this project before it is unpacked. Adding
needs `tar` (and, on Linux, `bzip2`) and 1.5 GB of free disk space, and it is offered on Linux and macOS, x64
and arm64. Neither the library nor the model is part of this project's package.

While you dictate with Nemotron, a separate decoder process holds about 1 GB of memory. It starts with the
first dictation (the model takes about two seconds to load; what you say meanwhile is not lost) and exits after
five minutes without one. One dictation runs at a time: a second tab is told that dictation is in use. On a
busy machine the last words can take a while after you stop; the box shows "Finishing…" until they arrive.

**Remove**, in the same section, deletes the folder. `0v5rvi5w uninstall` keeps it and prints the `rm -r`
command that deletes it.

## Where state lives

`~/.local/state/0v5rvi5w/` (honors `XDG_STATE_HOME`):

- `seen.json`: per session, when you last saw a finished turn. Survives restarts.
- `restore.json`: the sessions "Restore last sessions?" offers, with when each was last seen running.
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

## Troubleshooting

- Start with `0v5rvi5w doctor`: it checks every dependency, the hooks and the service, and prints a
  fix for each problem.
  On a Linux desktop other than GNOME on Wayland it says so in one line and leaves out the checks that
  only apply to GNOME.
- Service: `systemctl --user status 0v5rvi5w`, `journalctl --user -u 0v5rvi5w`. "port ... already in use"
  means another instance is running.
- Service on macOS: `launchctl print gui/$(id -u)/io.github.slashben.0v5rvi5w` shows whether the agent is
  loaded and its last exit status; its output is in `~/Library/Logs/0v5rvi5w.log`.
- "VS Code extension not connected": the session runs under VS Code but its window has not
  registered. Check the extension is installed and enabled, reload the window, and check the port setting.
- "window not found": no window title matched the workspace folder. Titles must contain the folder
  name; two windows with the same folder name give "ambiguous window". Check Window Calls is enabled
  (`gnome-extensions info window-calls@domandoman.xyz`).
- "this VS Code window has no folder open, so it cannot be found; open a folder in it": jump needs
  a folder name in the window title.
- "New session" cannot find `claude`, or `doctor` says the service cannot find it: run
  `0v5rvi5w install` again, so that it records where `claude` is now.
- A session stuck with the limited mark: it has never sent a hook event. Restart the session.

## Development

- `packages/core`: pure state logic, tool descriptions, transcript parsing
- `packages/service`: the server, CLI, installer, registry, jump, tmux and VS Code typing, `assets/hook.sh` and `assets/ask.sh`
- `packages/web`: the board page (Preact, built with Vite)
- `packages/vscode-ext`: the VS Code extension (connects to the service over WebSocket)

Build from a clone:

```
npm install
npm run build
npm run pack          # writes 0v5rvi5w-<version>.tgz, the file a release ships
npm install -g ./0v5rvi5w-<version>.tgz
0v5rvi5w install
```

- Tests: `npx vitest run`. Design documents: `docs/superpowers/specs/`.
- `npm run pack:check` checks what the tarball contains.
- `scripts/container-check.sh`, `scripts/upgrade-check.sh`, `scripts/versions-check.sh` and
  `scripts/sudo-install-check.sh` install the tarball in throwaway containers (they need Docker).
  `scripts/desktop-vm/` holds a desktop VM and a checklist for the parts that need a person.
- `scripts/mac-install-check.sh` does the same on a macOS CI runner. It installs into the real home
  folder, so it refuses to run outside CI.
- To release: set the same version in every `package.json`, add its entry to `CHANGELOG.md`, and push
  the tag `v<version>`. The Release workflow builds the tarball and the `.vsix` and attaches them to a
  draft release with that entry as its notes. Check the draft, then publish it.
- `npm run demo` records `docs/images/demo.gif` again. It starts a second service on port 4787 in a
  temporary home with stand-in sessions, and drives the page in headless Chrome. Run `npm run build`
  first. It needs Linux, Node 22.12 or newer, tmux, `curl`, `google-chrome` and `ffmpeg`, and does not
  touch an installed 0v5rvi5w.
