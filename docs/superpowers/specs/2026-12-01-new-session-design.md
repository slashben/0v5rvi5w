# Start new sessions from the dashboard (issue #4)

## Intent

Today a session can only be started from a terminal: leave the dashboard, open a terminal, `cd` to the
folder, set `CLAUDE_CONFIG_DIR`, run the wrapper. The dashboard should do those steps: a "New session"
form opens a new GNOME Terminal window running the wrapper, so the session is the same as one typed by hand.

## Goals

- A "New session" button in the board header opens a form; "Start" opens a terminal window with the session.
- The started session is indistinguishable from a hand-started one: visible terminal, its own tmux session
  (so prompt, answer and interrupt work), jump, seen-on-focus.
- The session gets the environment of an interactive shell (PATH and everything else `~/.bashrc` sets).
- Every field has a default, so the common case is: open the form, press Start.
- Failures are reported in the form.

## Non-goals

- Headless sessions, or sessions without a terminal window.
- Terminals other than GNOME Terminal; a VS Code terminal. (Possible later behind a setting.)
- A settings screen. Settings are edited in `~/.config/0v5rvi5w/config.json`.
- A permission-mode field. Nothing is passed, so Claude Code's own settings decide. (Extra arguments can carry a flag.)
- Remembering the last-used form values. Defaults come from the settings.
- Resuming an old conversation from the form (extra arguments can carry `--resume`).

## Anti-goals

- Form input interpreted by a shell. Every value reaches the process as its own argv element.
- A way for another web page to start a process: the new POST routes sit behind the existing control check.
- A launch that fails silently (a window that flashes and closes with no message in the form).

## What was checked

- `claude --help` lists `--model <model>` and `-n, --name <name>`.
- The service runs as a systemd user unit. Its environment has the GNOME session variables (`DISPLAY`,
  `WAYLAND_DISPLAY`, `DBUS_SESSION_BUS_ADDRESS`), so it can open windows. Its `PATH` lacks the entries the
  shell adds (linuxbrew, asdf, npm-global). Those are added in `~/.bashrc` after the interactive-only guard,
  so a login shell (`bash -lc`) does not get them; an interactive shell does.
- `gnome-terminal` and `zenity` are installed in `/usr/bin`.
- The wrapper (`cli.js claude …`, `planWrap` in `packages/service/src/wrap.ts`) passes its whole environment and
  its arguments into the tmux pane, and runs claude directly (no tmux) for non-interactive arguments (`shouldWrap`).
- Control routes already require same origin, the `X-0v5rvi5w: 1` header and a JSON content type (`controlAllowed`).
- There is no `config.json` on this machine; `configDirs` falls back to `['~/.claude', '~/.claude-personal']`.
- A web page can open a folder picker but cannot read the folder's absolute path, so the picker is opened by the service.

## Approaches (how the session gets the shell's environment)

1. **Interactive shell that execs the wrapper (chosen).** The terminal runs `$SHELL -ic 'exec "$@"' _ …`: the
   shell reads `~/.bashrc` as a hand-opened terminal does, then replaces itself with the wrapper. Same
   environment as typing it, no dependence on what GNOME Terminal inherits, nothing interpolated into a
   command string. Cost: `~/.bashrc` runs on every launch.
2. **Open a normal terminal and type the command as keystrokes.** Literally "as typed", but it builds a
   command string from form input and has timing problems. Rejected.
3. **Environment kept in the dashboard's settings.** Explicit, but a second copy of the shell setup that goes stale. Rejected.

Ben chose approach 1, and the native GNOME folder dialog (through `zenity`) for "Browse…".

## Design

### Settings (`config.json`)

- `configDirs` (exists): the choices for the config folder. The first is the default.
- `defaultWorkspace` (new, optional string, `~` expanded): the form's initial workspace. Unset or not a
  string: the field starts empty.
- Settings are read at service start, as today. The README's settings section documents both.

### The form

```
New session
  Config folder   [ ~/.claude                 ▾ ]
  Workspace       [ ~/work/some-project         ] [Browse…]
  Model           [ opus                      ▾ ]
  Name            [                             ]   optional
  Extra arguments [                             ]   optional
                                     [Cancel] [Start]
```

- Opened by a "New session" button in the header. A modal dialog; Esc and Cancel close it.
- **Config folder:** a select of `configDirs`, shown with `~` for the home folder. Shown even with one entry.
- **Workspace:** a text field, initially `defaultWorkspace`. Suggestions (a `datalist`) are the working
  folders of the sessions the service currently knows, most recently active first, without duplicates. Required.
  "Browse…" opens the native folder dialog starting at the field's current value (or home) and puts the chosen path in the field.
- **Model:** a select: `opus` (initial), `fable`, `sonnet`, `haiku`, and "Claude Code's default" (passes no
  `--model`). The list is fixed in the service and sent to the form.
- **Name** and **Extra arguments:** optional text.
- **Start:** disabled while a launch is in progress, with "Starting…" shown until the service answers.
  On success the form closes; the box appears on the board when the session registers, as for any session.
  On a refusal or failure the service's reason is shown and the form stays open with its values.

### Service routes

All are refused for non-local hosts as today. The two POST routes also require `controlAllowed`.

- `GET /api/launch/options` → `{ configDirs: string[], defaultWorkspace?: string, models: string[], defaultModel: 'opus', recent: string[], home: string }`.
- `POST /api/launch/browse` with `{ start?: string }` → `{ ok: true, path }`, `{ ok: false, cancelled: true }`
  or `{ ok: false, reason }`. Runs `zenity --file-selection --directory --title=… --filename=<start>/`.
  One dialog at a time (a second request is refused with a reason). If the request is closed, the dialog is killed.
  `zenity` missing → a reason; the path can still be typed.
- `POST /api/launch` with `{ configDir, cwd, model, name, extraArgs }` → `{ ok: true }` or `{ ok: false, reason }`.
  It answers only after the success check below.

### Validation (in the service, before anything is run)

- `configDir` must equal one of the configured `configDirs`.
- `cwd`: `~` expanded, must be absolute, exist and be a directory.
- `model`: one of the list, or empty for "Claude Code's default".
- `name`: a string of at most 200 characters with no control characters; empty means none.
- `extraArgs`: a string split into arguments on whitespace, with single quotes, double quotes and backslash
  escapes; an unclosed quote is refused. Limits: 4000 characters, no NUL.
- The final claude arguments must describe an interactive session: if `shouldWrap` would say no (`-p`,
  `--help`, a subcommand such as `mcp`), the launch is refused with "not an interactive session".

### The command

```
gnome-terminal --working-directory=<cwd> --
  <shell> -ic 'exec "$@"' _
  env [CLAUDE_CONFIG_DIR=<configDir> | -u CLAUDE_CONFIG_DIR]
  <node> <cli.js> claude [--model=<model>] [--name=<name>] [extra…]
```

- Spawned with an argv array, never through a shell. The only script text is the fixed `exec "$@"`.
- `<shell>` is `$SHELL` when it is bash or zsh, otherwise `/bin/bash`.
- `<node>` is the service's own `process.execPath`; `<cli.js>` is the service's own entry file.
- `--model=` and `--name=` use the `=` form so a value starting with `-` is not read as a flag.
- **Config folder `~/.claude`:** `CLAUDE_CONFIG_DIR` is *unset* rather than set, because that is Claude Code's
  default and setting the variable explicitly changes where Claude Code keeps its global config file.
  Any other folder is set through `env`.
- Failure to launch: `gnome-terminal` missing, a non-zero exit, or no exit within 10 seconds → `{ ok: false, reason }`.
- **Success check:** the wrapper creates a tmux session named `0v5-<pid>` as its first step. After the terminal
  client exits, the service polls tmux until a `0v5-*` session exists that was not there before the launch, and
  then answers `ok`. If none appears within 10 seconds it answers
  "The terminal was opened, but the session did not start." This does not wait for the registry file, because
  Claude Code can write it late (11 seconds after process start was seen on one live session; a trust dialog or
  a `--resume` picker comes first), and it does not compare working folders, because extra arguments such as
  `--worktree` change the folder. Two launches at the same moment can each take the other's session as their
  own; that only affects which failure message a broken one of them gets, and is accepted.
- Errors from claude itself stay in the window: the wrapper already keeps a failed claude's output on screen.

### Security notes

- Extra arguments mean the launch route accepts any Claude Code flag. It is behind the same check as the
  prompt route, which can already type anything into a session.
- Model IDs, names and paths are rendered as text only.
- `browse` reveals a chosen path to the page; it is the dashboard's own page (same-origin check).

## Tests

- Config: `defaultWorkspace` parsed, `~` expanded, wrong type ignored.
- Argument splitting: quotes, escapes, empty input, unclosed quote.
- Launch plan (a pure function from validated input to argv): default folder unsets `CLAUDE_CONFIG_DIR`;
  another folder sets it; default model passes no `--model`; a name starting with `-`; extra arguments appended as separate elements.
- Validation: unknown config folder, missing folder, a file instead of a folder, unknown model, non-interactive arguments.
- HTTP: both POST routes refuse a request without the control headers; a launch with an injected runner
  returns the runner's failure reason; `browse` maps a cancel and a missing `zenity`.
- Success check: a new `0v5-*` session ends the wait with `ok`; a session that existed before does not; the timeout message.
- Form: defaults from options; Start posts the values; a refusal shows the reason and keeps the values;
  `ok` closes the form.

## To verify by hand (cannot be unit-tested)

- A session started from the form has the interactive shell's PATH and shows a tmux control route on the board.
- Jump raises the new window; seen-on-focus works.
- The folder dialog comes to the front when opened from the service (GNOME may place it behind the browser).

## Left to the builder

- Module layout in the service (for example a `launch.ts` with the pure plan and validation, runners injected).
- The split between the form component and the board, and the dialog's styling within the existing theme.
- How the service lists tmux session names for the success check (the existing `TmuxPanes` or a direct `tmux list-sessions`).
