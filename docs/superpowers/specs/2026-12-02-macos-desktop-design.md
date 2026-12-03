# Jump, "New session" and the folder picker on macOS (part of issue #16)

Status: draft for Ben's approval, after a builder's review. Ben chose Terminal.app, the ticket file, and the bring-to-front
fallback for other apps on 2026-12-02.

## Intent

On macOS the board shows sessions and can answer and prompt them, but three desktop features do nothing:
jump (raise the window showing a session), "New session" / "Resume…" (open a terminal running a session),
and the folder picker in the "New session" dialog. They are built on `busctl`, `gnome-terminal` and
`zenity`. This step gives each a macOS implementation. It covers items 8 to 10 of the macOS list.

## Goals

- Jump to a session in Terminal.app selects its tab and brings its window to the front.
- Jump to a session in a VS Code terminal shows that terminal and brings that VS Code window to the front.
- Jump to a session in any other app (Ghostty, iTerm2, …) brings that app to the front, without choosing
  a window.
- "New session" and "Resume…" open a new Terminal.app window running the session, in the user's normal
  login shell environment.
- The folder picker opens the macOS folder dialog.
- Linux behaviour and output do not change.

## Non-goals

- Choosing the window or tab in terminals other than Terminal.app. Launching in another terminal.
- Seen-on-focus for terminal apps (item 15).
- The Files and Folders privacy prompts for workspaces under `~/Documents` and similar (rest of item 11).
- Closing the Terminal window when the session ends. It stays, showing "[Process completed]", unless the
  user's Terminal profile closes it. *(My call: changing that means changing the user's profile.)*

## Anti-goals

- No request value (folder, name, model, extra arguments) is ever part of text that a shell or
  AppleScript interprets. This is the existing rule "argument arrays only", and it must hold for fish
  as well as bash and zsh.
- A missing permission must give an error that says where to allow it, never a silent failure or a hang
  longer than the existing 10 s launch limit.
- Nothing is typed into, or changed in, a window that is not ours: jump only selects and raises.

## Facts

- Checked on this Mac: the service's process table gives the base name (`comm`) and, when `ps` prints
  one, the full path (`exeOf`) of each process. Ghostty runs as
  `/Applications/Ghostty.app/Contents/MacOS/ghostty`.
- From Terminal's scripting dictionary (known, not re-read here: `sdef` needs Xcode): a `tab` has `tty`
  (for example `/dev/ttys003`) and `selected`; a `window` has `frontmost`; `do script` types a command
  line into a new window's shell, which is the user's login shell.
- Not yet checked, for the hand test: which name the permission prompt shows (expected "node"); whether
  `open -a <VS Code> <folder>` focuses the window that already has the folder; whether the folder dialog
  opens in front.

## Approaches considered

How "New session" passes its values, given that Terminal can only be told to type a command line:

- **A. Ticket file (chosen by Ben).** The service writes the values to a one-use file; Terminal types
  only a fixed command with a random id. No value reaches a shell.
- **B. Quote in AppleScript** (`quoted form of`). Short, but the quoting is for POSIX shells: under fish
  a backslash can end the quotes early.
- **C. A temporary `.command` file** holding quoted values. Needs no Automation permission for launch,
  but jump needs it anyway, and it still writes shell text from user values.

How windows are raised: Terminal by tty through AppleScript, which is exact. The alternative, matching
window titles through System Events as the Linux raiser does, needs the Accessibility permission and is
less exact, so it was dropped.

## Design

### Shape

The platform is passed as a value, as in the earlier macOS steps. `jump.ts` and `launch.ts` keep the
parts that are the same everywhere (finding the session, tmux checks, validating a launch request, the
one-at-a-time guards) and take the platform part as a dependency chosen in `cli.ts`. The Linux part is
today's code, moved without changing what it runs or says. Everything `osascript` and `open` run is an
argument array; AppleScript text is fixed and reads its values with `on run argv`.

### Jump

A session can have several chains of processes leading to a window that shows it (one per attached
tmux client; otherwise one). The steps are tried in this order across all chains, so a Terminal tab is
preferred over an app that can only be brought to the front:

1. **VS Code with the extension connected.** The extension shows the terminal, as today. Then the
   service runs `open -a <app bundle> <workspace path>`. The bundle is the outermost `.app` folder in
   the path of a process in the chain. The workspace path is new in the extension's state message, and
   the service keeps it with the window's other state: the saved `.code-workspace` file, or the folder
   of a single-folder window, local files only. An unsaved multi-folder workspace sends none, because
   opening one of its folders would open another window. The service uses the path only if it is
   absolute and exists. Without a usable path the app is brought to the front as in step 3.
   *(My call, from the review.)*
2. **Terminal.app** (a process named `Terminal` in the chain). The script gets the ttys of the chain's
   processes, nearest first: the session itself, or the tmux client when the session runs in tmux,
   then its parents (a session under `script` has its own tty, and the tab's is one level up). A fixed
   script selects the first tab whose tty is in that list, un-minimises its window, makes it frontmost
   and activates Terminal. No such tab gives "window not found".
3. **Any other app** (a process in the chain whose path is inside a `.app` bundle): `open -a <bundle>`.
   The result is success. *(My call: no extra text in the panel; the app coming to the front is the
   feedback.)* This also covers VS Code when the extension is not connected or is an older
   version: the app comes to the front and the result is success, where Linux says "VS Code extension
   not connected". *(My call.)*
4. Otherwise "terminal not recognized", as today.

A detached tmux session and a background session answer as today.

### "New session" and "Resume…"

Request validation is unchanged. On macOS the plan is then carried out like this:

1. The service writes a ticket: `~/.local/state/0v5rvi5w/launch/<id>.json`, mode 0600 in a 0700
   folder, where `<id>` is 32 random hex digits. The folder is fixed from the home folder and ignores
   `XDG_STATE_HOME`, because the service under launchd and the shell in the new window can have
   different environments and must agree on it. *(My call, from the review.)* It holds the folder, the config folder (or "use the default"), and
   the `claude` arguments.
2. It runs the fixed launch script with one argument, the line
   `exec '<node>' '<cli.js>' open-session <id>`. The script tells Terminal to activate and `do script`
   that line; when Terminal is not running it uses the window Terminal opens at start instead of
   opening a second one. `<node>` and `<cli.js>` are the service's own paths, not request values; if
   either contains a single quote, a backslash or a control character, the launch is refused with a
   reason that names the path. Everything else is literal inside single quotes in bash, zsh and fish.
   *(My call: refusing is simpler and safer than quoting rules that differ between shells.)*
3. `0v5rvi5w open-session <id>` (new subcommand) checks the id's form, reads and deletes the ticket,
   changes to the folder, sets or unsets `CLAUDE_CONFIG_DIR`, and continues exactly as
   `0v5rvi5w claude <arguments>` does. A missing ticket prints "this launch has expired" and exits 1.
4. The launch is confirmed when the ticket is gone. The script and the wait are limited to 10 s
   each, as on Linux (changed 2026-12-03; at first they shared one limit, so a slow answer to the
   permission prompt left the shell no time to start). *(My call. On Linux the
   signal is a new tmux session; that would report failure on every Mac without tmux, and tmux is
   never preinstalled on macOS. The ticket being read proves the command ran, not that `claude`
   started: if `claude` is missing, the panel reports success and the new window shows the error.)*
   On timeout the
   service deletes the ticket, so a late start cannot happen, and reports "The terminal was opened,
   but the session did not start."
5. Tickets older than one minute are deleted when the service starts and before each launch.

Because Terminal runs the line in the user's login shell, `claude` and `tmux` are found as in a
hand-opened window; the `-ic` shell wrapper used on Linux is not needed.

Limits, accepted: the line is typed into whatever the Terminal profile starts, so a profile with its own
"Run command", or a shell start-up file that asks a question, can swallow it (the launch then times
out); the line, which holds only the id, lands in the shell history; and if the user allows the
permission prompt after the 10 s, the window still opens and prints "this launch has expired".

### Folder picker

A fixed script runs `choose folder` with the prompt "Choose workspace folder" and the start folder as
its argument, and prints the POSIX path. The script activates itself first so the dialog opens in
front; if the hand test shows it still opens behind the browser, that is accepted rather than adding a
permission prompt. *(My call.)* "User canceled" (error -128 in the error output; `osascript` exits 1
for every error, so the exit code alone does not tell) maps to cancelled. Closing the
dialog from the page kills `osascript`, which closes the dialog, as with `zenity` today.

### Permission and errors

- The first jump to Terminal or first launch makes macOS ask whether the service's program may control
  Terminal. `install` on macOS prints one line announcing this.
- Denied (error -1743) gives: "macOS did not allow this; allow Terminal for "node" in System Settings →
  Privacy & Security → Automation". The name in the text is whatever the hand test shows under
  launchd. A `serve` started by hand is listed under the terminal app it was started from, and a new
  `node` binary (an upgrade) can make macOS ask again; the README says both.
- `osascript` calls for jump and launch are limited to 10 s. While the permission prompt is open the
  call waits, so a timeout says: "Terminal did not answer; if macOS is asking for permission, allow it
  and try again".
- The folder picker has no time limit, as today, and needs no permission.

### `doctor`

The `desktop` warning ("not available on macOS yet") is removed. Nothing replaces it: Terminal.app and
`osascript` are part of macOS, and the Automation permission cannot be read without causing the prompt.

### Docs

README: what jump does per app on macOS, the permission prompt, and that the window stays open after
the session ends. The workspace notes are updated after merge.

## Testing

- Unit tests with stub runners and temp folders: the jump order (VS Code, Terminal, other app, none),
  the tty used with and without tmux, the bundle taken from nested `.app` paths, refusal of an unusable
  workspace path, ticket contents and modes, the typed line, refusal of an unsafe install path,
  `open-session` (bad id, missing ticket, ticket deleted before the session starts, config folder set
  and unset), confirmation and timeout, old-ticket cleanup, picker result, cancel and abort, and the
  permission and timeout messages.
- Existing jump and launch tests are pinned to Linux and keep passing unchanged.
- No test runs `osascript`, `open` or Terminal.
- By hand, with Ben's go-ahead, on this Mac with the service reinstalled from the branch (and Terminal
  both running and not running for the launch): jump to a
  Terminal.app session with and without tmux, to a VS Code session with two VS Code windows open, and
  to a Ghostty session; "New session" with a name containing quotes, spaces and a backslash; "Resume…";
  the folder picker with pick, cancel and closing the dialog from the page; the permission prompt and
  one denial.

## Left to the builder

File and function names, how the Linux code is moved, the exact AppleScript, and whether the scripts
are passed with `-e` or shipped as files in `assets/`.
