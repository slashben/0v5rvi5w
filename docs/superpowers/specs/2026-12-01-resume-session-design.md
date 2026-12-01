# Resume a closed session from the dashboard (issue #9)

## Intent

Once a session closes it leaves the board, and the only way back is a terminal: `cd` to the right folder, set
the right `CLAUDE_CONFIG_DIR`, run `claude --resume` and find the session. The dashboard should do that: pick a
closed session and it opens in a new terminal window, exactly as #4 starts a new one.

Ben usually remembers the **workspace** first, so the picker starts there.

## Goals

- A "Resume…" button next to "New session" opens a dialog: choose a workspace, then one of its closed sessions.
- The workspace view (#6) offers the same dialog with that workspace already chosen.
- The resumed session is indistinguishable from one resumed by hand: visible terminal, wrapper, tmux, jump,
  seen-on-focus. It keeps its session ID, so its box comes back with its whole history.
- The right config folder is used automatically: there is no config-folder field to get wrong.
- Rows are readable: the `/rename` name, else Claude's title, plus last activity and the last prompt.

## Non-goals

- Listing closed sessions inline in the workspace view (one-click resume). The dialog only.
- Forking (`--fork-session`), resuming with extra arguments, or renaming from the dialog.
- Searching transcript contents beyond the name, title and last prompt.
- Deleting or archiving old sessions.
- Sessions whose workspace folder no longer exists (left out; they cannot be resumed in place).

## Anti-goals

- The browser choosing the folder, config folder or arbitrary argv for a resume. The request names a session
  the service itself listed; everything else comes from the service's scan.
- A background watcher or index that costs work while nobody is resuming anything.
- Reading whole transcripts (some are tens of MB) to build the list.
- A launch that fails silently.

## What was checked (Claude Code 2.1.333, this machine)

- Transcripts live at `<configDir>/projects/<folder>/<sessionId>.jsonl`; subagent transcripts are in
  subfolders, not top-level `.jsonl` files. About 147 top-level transcripts across both config folders, 57 folders.
- The folder name is the launch folder with every non-alphanumeric character replaced by `-`. That is lossy
  (`/` `.` `-` all map to `-`), but the first `cwd` field in a transcript encodes to its folder name for all
  146 readable transcripts. One transcript (`~/.claude/projects/-workspace/…`) is not readable (permission denied).
- Title records are re-appended near the end of the file as the session runs, so the last 64 KB holds them:
  `{"type":"custom-title","customTitle":…}` (the `/rename` name; 62 of 147), `{"type":"ai-title","aiTitle":…}`
  (130 of 147), `{"type":"last-prompt","lastPrompt":…}` (146 of 147).
- Assistant entries carry `message.model` (e.g. `claude-opus-5-5`, `claude-fable-5-2`).
- `--resume <id>` keeps the session ID and appends to the same file: email-digest
  (`ae54ce12…`) has a transcript starting 2026-11-29 and a registry `startedAt` of 2026-12-01, same ID.
- `claude --help`: `-r, --resume [value]` takes a session ID; `--fork-session` would create a new ID (not used).
- Resume looks the transcript up under the folder Claude Code is started in, so it must start in the session's
  original folder (the transcript's first `cwd`).

## Approaches

### How to choose the session

1. **One list across all workspaces, newest first, with a filter box.** Fast with ~150 sessions, but Ben
   remembers the workspace first.
2. **Workspace first, then that workspace's sessions (chosen).** Matches how Ben thinks of a session and how
   `claude --resume` works from a folder. Improved over the issue's version: no config-folder step; each row
   carries its config folder, since a workspace can have sessions in both.

### How the service finds sessions

1. **Scan when the dialog opens, cached per file (chosen).** List each config folder's `projects/*/*.jsonl`,
   re-read a file only when its size or mtime changed. Always current, no background work, no state on disk.
2. **A background index with file watchers.** Ready before the click, but watches ~60 folders that running
   sessions write to every second. Rejected: constant work to save milliseconds.
3. **Ask Claude Code** (its `--resume` picker). No machine-readable output. Not viable.

Ben chose workspace first and scan-on-open.

## Design

### The scan (`packages/service/src/history.ts`, new)

For each configured config folder, for each `projects/<folder>/<file>.jsonl` (top level of each folder only):

- `<file>` must match the UUID pattern; it is the session ID. Others are skipped.
- `stat` the file. If `(size, mtimeMs)` equals the cached entry for that path, reuse it.
- Otherwise read the first 64 KB and the last 64 KB (one read if the file is smaller than 128 KB). Never more.
- From the head: the first `"cwd"` value. It must be absolute and encode (non-alphanumerics → `-`) to `<folder>`;
  otherwise the file is skipped.
- From the tail, parsing whole lines only (the first, partial line of the tail chunk is dropped), the last of each:
  `customTitle`, `aiTitle`, `lastPrompt`, and the last assistant `message.model` that matches `^claude-[a-z0-9.-]+$`
  (transcripts also hold non-model values such as `<synthetic>`; my call).
- A transcript with no `lastPrompt` (a session that never got a prompt) is skipped.
- Last activity is the file's mtime.
- Unreadable files and folders are skipped silently. The cache drops paths that no longer exist.

Each entry: `{ sessionId, configDir, cwd, name?, title?, lastPrompt, model?, lastActive }`.

The list sent to the page then removes:

- sessions that are running (their ID is a registry/board session ID);
- sessions whose `cwd` is not an existing directory.

Text fields are truncated for the page (name and title 200 characters, last prompt 300), and stripped of control characters.

### Routes

- `GET /api/resume/sessions` → `{ workspaces: { cwd, lastActive, sessions: ResumeRow[] }[], home }`,
  workspaces newest activity first, sessions newest first. `ResumeRow` = `{ sessionId, configDir, name?, title?,
  lastPrompt, model?, lastActive }`. Refused for non-local hosts as today.
- `POST /api/resume` with `{ sessionId, model }` → `{ ok: true }` or `{ ok: false, reason }`. Behind
  `controlAllowed`, like `/api/launch`.

### Validation and launch

- `sessionId` must be a string that a **fresh scan** (cache allowed) lists, not running, with an existing `cwd`.
  Otherwise: "session not found" / "session is already running" / "folder not found".
- `cwd` and `configDir` come from that scan entry, never from the request. `configDir` is necessarily one of `configDirs`.
- `model`: `''` means the session's own model; otherwise one of #4's aliases (`opus`, `fable`, `sonnet`, `haiku`).
  The session's own model is the scanned `model` ID passed as `--model=<id>` when it matches
  `^claude-[a-z0-9.-]+$`; if there is none, no `--model` is passed.
- The command is #4's (`planLaunch`'s argv shape, same interactive shell, same `CLAUDE_CONFIG_DIR` rule for
  `~/.claude`) with claude arguments `[--model=<m>] --resume <sessionId>`. No name, no extra arguments.
- Same success check as #4: a new `0v5-*` tmux session within 10 seconds, else the same failure message.
- One resume at a time (a second request while one is in flight is refused with "a resume is already starting"),
  so a double click cannot start the same session twice before the registry shows it running (my call).

### The dialog (`packages/web/src/ResumeSession.tsx`, new)

```
┌ Resume session ─────────────────────────────────────────┐
│ Workspace  [ ~/projects/0v5rvi5w                  ▾ ]  │
│                                                         │
│ ○ issue-14-fix          2h ago     ~/.claude-personal   │
│   "merge to main locally, push and close the ticket"    │
│ ○ SUB-10276 analysis    yesterday  ~/.claude            │
│   "I have merged the hub readme PR shouldn't we…"       │
│                                                         │
│ Model [ session's own ▾ ]              [Cancel] [Resume]│
└─────────────────────────────────────────────────────────┘
```

- Same modal behaviour as the New session form (Esc, Cancel, click outside, focus on open, failure shown inline,
  "Resuming…" while pending, closes on `ok`).
- **Workspace:** a text input with a `datalist` of the workspaces (shown with `~`), newest activity first;
  initially the newest workspace, or the one passed in from the workspace view. Typing filters; the session list
  shows the workspace whose path equals the input (after `~` expansion, trailing slashes removed on both sides, so
  the registry `cwd` from the workspace view matches the transcript `cwd`; my call). No match: "No closed sessions here."
- **Sessions:** radio rows, newest first; the first is selected. Line one: name, else title, else "(untitled)";
  relative last activity; the config folder with `~`. Line two: the last prompt, one line, ellipsized.
- **Model:** "session's own" (initial; shows the recorded model ID when there is one), then the aliases.
- **Resume** is disabled until a session is selected.

### Entry points

- Board header: "Resume…" next to "New session".
- Workspace view: a "Resume…" button in each workspace's section, opening the dialog with that workspace chosen.

## Tests

- Scan: UUID filter; head `cwd` with folder-encoding check (match, mismatch, missing); tail parsing takes the
  last of each record and ignores a partial first line; file under and over 128 KB; no `lastPrompt` → skipped;
  unreadable file skipped; cache reused when size and mtime are unchanged and refreshed when they change;
  deleted file dropped.
- List: running sessions removed; missing folder removed; grouping and ordering; truncation and control-character stripping.
- Resume validation: unknown ID, running ID, missing folder; `configDir`/`cwd` come from the scan even if the request carries others;
  model `''` with and without a recorded model; an alias; an unknown model refused; a recorded model that fails the pattern is not passed.
- Argv: `--resume <id>` and `--model=` placement; `~/.claude` unsets `CLAUDE_CONFIG_DIR`, another folder sets it.
- HTTP: `POST /api/resume` refused without control headers; success check reused (new `0v5-*` session → ok).
- Dialog: initial workspace (newest, or passed in); switching workspace changes the rows; row labels (name, title,
  untitled); model default; posts `{ sessionId, model }`; failure shown and dialog kept; ok closes.
- Board and workspace view: the buttons open the dialog, the workspace view's with its workspace.

## To verify by hand

- Resuming a closed session opens a terminal in its folder, the box comes back on the board with its history,
  and jump and seen-on-focus work.
- A session from `~/.claude` and one from `~/.claude-personal` each resume under their own account.

## Left to the builder

- Sharing code with `launch.ts` (for example extracting the argv builder and the success check so both routes use them).
- Cache structure and where the scan object lives (created in `cli.ts` beside the launcher).
- Relative-time formatting (reuse the board's helper if one fits) and the dialog's styling within the theme.
