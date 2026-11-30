# 0v5rvi5w

0v5rvi5w ("Overview") is a local dashboard for Claude Code. It shows every running
session in three columns (Waiting, Working, Idle), a transcript panel for the one you
select, and a button that jumps to the terminal hosting it. It listens on loopback only.

![0v5rvi5w dashboard](docs/images/dashboard.png)

## Requirements

- Linux with GNOME on Wayland
- The "Window Calls" GNOME Shell extension (`window-calls@domandoman.xyz`), used to raise windows
- VS Code, for jumping into integrated terminals
- Node and npm

## Install

```
npm install
npm run build
npm run package -w packages/vscode-ext
node packages/service/dist/cli.js install --dry-run   # preview
node packages/service/dist/cli.js install
```

Install changes, on this machine:

- Writes the hook script `~/.local/share/0v5rvi5w/hook.sh` (with the port filled in).
- Adds a hook entry for 10 events (SessionStart, SessionEnd, UserPromptSubmit, PreToolUse,
  PostToolUse, PostToolUseFailure, PermissionRequest, Notification, Stop, StopFailure) to
  `settings.json` in each configured Claude config dir. The first time, it saves
  `settings.json.0v5rvi5w-bak` next to it. Other hooks are left alone. Safe to run twice.
- Installs the VS Code extension `0v5rvi5w.0v5rvi5w` from the `.vsix` (`code --install-extension`).
- Writes the systemd user unit `~/.config/systemd/user/0v5rvi5w.service`, then enables and
  restarts it. The unit runs `node packages/service/dist/cli.js serve`, so keep the repo in place.
- Warns if the Window Calls extension is not active.

Uninstall: `node packages/service/dist/cli.js uninstall` (also takes `--dry-run`). It stops and
removes the unit, uninstalls the VS Code extension and removes our hook entries. The
`.0v5rvi5w-bak` backups are kept, and the hook script stays as a no-op stub so sessions that
still have the hook loaded are unaffected.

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

A small "limited" mark (a dotted circle) means the session has sent no hook events yet (for example
it started before install), so its state comes from the registry alone and a permission prompt may
be missed. Restart the session for full tracking.

"group by workspace" (top right, remembered in the browser) wraps boxes in a frame per folder,
per column. Each workspace folder always has its own stripe color. The tab title shows the Waiting count.

Jump selects the terminal tab in VS Code and raises its window. For GNOME Terminal it raises the
window only, not the tab. Background sessions have no terminal; use `claude attach <name>`.

## Configuration

Optional file `~/.config/0v5rvi5w/config.json` (honors `XDG_CONFIG_HOME`):

- `configDirs`: Claude config directories to read. Default `["~/.claude", "~/.claude-personal"]`.
- `port`: default `4777`.

Invalid values fall back to the defaults. Re-run `install` after changing the port (the hook script
embeds it), and set the VS Code setting `0v5rvi5w.port` to match.

## Where state lives

`~/.local/state/0v5rvi5w/` (honors `XDG_STATE_HOME`):

- `seen.json`: per session, when you last saw a finished turn. Survives restarts.
- `spool.jsonl`: hook events the hook script saved while the service was down; replayed on start (capped at 1 MiB).
- `events.jsonl`: log of the hook events the service received, for debugging.

## How it works

Claude Code hooks call `hook.sh`, which posts the event to the service and exits at once; if the
service is down, it appends to the spool. The service turns events into per-session state with a
pure function (`packages/core/src/state.ts`) and streams the board to the page (server-sent events).

Each running session also writes `<config dir>/sessions/<pid>.json`. That registry says which
sessions exist, their names and pids, and is a safety net: it corrects missed hooks (for example
an Esc interrupt sends no Stop) and gives state to sessions without hooks. It is an internal Claude
Code format and may change between versions. Transcript text comes from
`<config dir>/projects/*/<sessionId>.jsonl`. For jump, the VS Code extension reports each window's
terminals and selects one on request, then Window Calls raises the window over D-Bus (matched by title).

## Development

- `packages/core`: pure state logic, tool descriptions, transcript parsing
- `packages/service`: the server, CLI, installer, registry, jump, `assets/hook.sh`
- `packages/web`: the board page (Preact, built with Vite)
- `packages/vscode-ext`: the VS Code extension (connects to the service over WebSocket)

Tests: `npx vitest run`. Build: `npm run build`. Design: `docs/superpowers/specs/`.

## Troubleshooting

- Service: `systemctl --user status 0v5rvi5w`, `journalctl --user -u 0v5rvi5w`. "port ... already in use"
  means another instance is running.
- "VS Code extension not connected": the session runs under VS Code but its window has not
  registered. Check the extension is installed and enabled, reload the window, and check the port setting.
- "window not found": no window title matched the workspace folder. Titles must contain the folder
  name; two windows with the same folder name give "ambiguous window". Check Window Calls is enabled
  (`gnome-extensions info window-calls@domandoman.xyz`).
- A session stuck with the limited mark: it has never sent a hook event. Restart the session.
