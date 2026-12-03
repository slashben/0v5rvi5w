# macOS desktop features Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jump, "New session" / "Resume…" and the folder picker work on macOS (Terminal.app, VS Code, other apps brought to the front).

**Architecture:** Linux code paths stay as they are. New modules hold the macOS parts (`ticket.ts`, `macdesktop.ts`, `macjump.ts`); `launch.ts` gains two optional dependencies that replace the terminal and the dialog; `cli.ts` chooses by `process.platform`. `osascript` and `open` get argument arrays; AppleScript text is fixed and reads values from `argv`.

**Tech Stack:** TypeScript, Node `child_process.execFile`/`spawn`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-macos-desktop-design.md`

## Global Constraints

- No request value is part of text a shell or AppleScript interprets.
- Linux behaviour, output and existing tests do not change. Existing jump and launch tests are not edited except to add cases.
- No test runs `osascript`, `open`, Terminal, tmux or a real session; tests use temp folders and generic names (`/w/proj`, `workspace-alpha`).
- No new dependencies. Commits: `git commit -s`, conventional style with `(#16)`, no attribution lines.
- Test command while worktrees exist: `npx vitest run --exclude '.worktrees/**' <path>`.
- Programs are called by absolute path: `/usr/bin/osascript`, `/usr/bin/open`.

## Review Focus

1. A ticket id that is not 32 hex digits (`../x`, empty) must never reach the file system: `takeTicket` returns undefined. (Task 1)
2. A ticket with a wrong shape (args not strings, cwd relative) is refused and still deleted. (Task 1)
3. `osascript` exits 1 for every error: only `-128` in stderr is "cancelled", `-1743` is "not allowed", anything else is a failure. (Task 3)
4. An attached tmux client in Ghostty and another in Terminal: the Terminal tab wins whatever the client order. (Task 5)
5. A workspace path from the extension that is relative, missing or contains NUL is not passed to `open`. (Task 5)

---

### Task 1: Launch tickets

**Files:** Create `packages/service/src/ticket.ts`, `packages/service/src/ticket.test.ts`.

**Interfaces — Produces:**

```ts
export interface SessionSpec { cwd: string; configDir: string | null; args: string[] }  // null: unset CLAUDE_CONFIG_DIR
export const TICKET_MAX_AGE_MS = 60_000;
export function ticketDir(home: string): string;            // <home>/.local/state/0v5rvi5w/launch
export function writeTicket(dir: string, spec: SessionSpec): string;   // returns the id; dir 0700, file 0600, name <id>.json
export function ticketExists(dir: string, id: string): boolean;
export function dropTicket(dir: string, id: string): void;             // never throws
export function takeTicket(dir: string, id: string): SessionSpec | undefined;  // reads, deletes, validates
export function sweepTickets(dir: string, now: number, maxAgeMs?: number): void; // deletes older *.json; never throws
```

- [ ] Tests first: id is 32 hex digits and differs between calls; modes are 0700 and 0600; `takeTicket` returns the spec and the file is gone, a second take gives undefined; ids `../x`, `''`, 31 digits, upper-case hex give undefined without touching files; a file with `{cwd:'rel',…}`, non-string args, or invalid JSON gives undefined and is deleted; `sweepTickets` deletes a file whose mtime is 61 s old and keeps one 10 s old, and does nothing when the folder is missing.
- [ ] Run: fails (module missing). Implement. Run: passes.
- [ ] Commit `feat(service): one-use launch tickets (#16)`.

### Task 2: Launcher takes a platform opener and picker

**Files:** Modify `packages/service/src/launch.ts`, `launch.test.ts`.

**Interfaces — Produces:**

```ts
export type Checked = { ok: true; spec: SessionSpec } | { ok: false; reason: string };
export function checkLaunch(body: unknown, env: LaunchEnv): Checked;   // planLaunch's validation; spec.args are the claude arguments
export function checkResume(body: unknown, find: (id: unknown) => ResumeTarget, env: LaunchEnv): Checked;
// LaunchDeps gains:
open?: (spec: SessionSpec) => Promise<JumpResult>;                     // replaces gnome-terminal and the tmux wait
pickFolder?: (from: string, signal: AbortSignal) => Promise<BrowseResult>;  // replaces zenity
```

`planLaunch` and `planResume` become `check…` followed by `terminalArgs`; their results are unchanged. `spec.configDir` is `null` exactly where `terminalArgs` unsets the variable today. With `deps.open` set, `launch`/`resume` call it with the spec and never call `run` or `tmuxSessions`. With `deps.pickFolder` set, `browse` computes `from` as today and returns its result; the one-at-a-time guards stay in `Launcher`.

- [ ] Tests first: `checkLaunch` gives `{cwd:'/w/proj', configDir:'/h/.claude-b', args:['--model=opus','--name=x','-c']}` and `configDir:null` for `/h/.claude` and `/h/.claude/`; refusals equal `planLaunch`'s; `checkResume` takes folder and config from the found entry; with `open`, launch returns its result and `run` is never called, a refused request does not call it, and the resume guard still holds; with `pickFolder`, `browse` passes the expanded start (home for a bad one) and the signal, and the "already open" guard holds.
- [ ] Run: fails. Implement. Run the whole file: passes, old tests untouched.
- [ ] Commit `refactor(service): launcher accepts a platform opener and folder picker (#16)`.

### Task 3: macOS opener and picker

**Files:** Create `packages/service/src/macdesktop.ts`, `macdesktop.test.ts`.

**Interfaces — Consumes** Task 1 and `SessionSpec`. **Produces:**

```ts
export interface OsaResult { code: number; stdout: string; stderr: string; timedOut: boolean }
export type Osa = (script: string, args: string[], opts: { timeoutMs?: number; signal?: AbortSignal }) => Promise<OsaResult>;
export const realOsa: Osa;                       // /usr/bin/osascript -e <script> <args…>; rejects only when it cannot be started
export const LAUNCH_SCRIPT: string; export const JUMP_SCRIPT: string; export const PICK_SCRIPT: string;
export const NOT_ALLOWED: string;                // 'macOS did not allow this; allow Terminal for "node" in System Settings → Privacy & Security → Automation'
export const NO_ANSWER: string;                  // 'Terminal did not answer; if macOS is asking for permission, allow it and try again'
export function osaFailure(r: OsaResult, other: string): string;   // -1743 → NOT_ALLOWED, timedOut → NO_ANSWER, else `other`
export function typedLine(node: string, cli: string, id: string): string | undefined;  // exec '<node>' '<cli>' open-session <id>; undefined for ', \ or control chars
export interface MacOpenDeps { osa: Osa; dir: string; node: string; cli: string; now: () => number; sleep: (ms: number) => Promise<void> }
export function macOpen(deps: MacOpenDeps): (spec: SessionSpec) => Promise<JumpResult>;
export function macPick(osa: Osa): (from: string, signal: AbortSignal) => Promise<BrowseResult>;
```

`macOpen`: refuse an unsafe path with `0v5rvi5w cannot open a terminal from this install path (<path>)`; sweep; write the ticket; run `LAUNCH_SCRIPT` with the line, limit 10 s; on failure drop the ticket and return `osaFailure(r, 'the terminal could not be opened')`; then poll every 250 ms until the ticket is gone (ok) or 10 s have passed since the start (drop it; `The terminal was opened, but the session did not start.`).

`macPick`: run `PICK_SCRIPT` with `from`, no limit, the signal; code 0 and non-empty output gives the path without trailing newline and trailing `/` (but `/` stays `/`); stderr containing `-128` or an aborted signal gives cancelled; else `the folder dialog failed`.

Scripts (fixed text; verify the argv form with a harmless `osascript -e 'on run argv…return item 1 of argv…' x` only):

- `LAUNCH_SCRIPT`: if Terminal is running, `activate` and `do script (item 1 of argv)`; otherwise `activate`, wait up to 5 s for a window, and `do script … in window 1`.
- `JUMP_SCRIPT`: for each tty in argv, for each tab of each window with that `tty`: `set miniaturized` of the window to false, `set selected` of the tab to true, `set frontmost` of the window to true, `activate`, return `ok`; else return `none`.
- `PICK_SCRIPT`: `activate`, then return `POSIX path of (choose folder with prompt "Choose workspace folder" default location (POSIX file (item 1 of argv)))`.

- [ ] Tests first, with a stub `osa`: `typedLine('/opt/homebrew/bin/node','/Users/josé/x y/cli.js', id)` is the quoted line; a `'`, `\` or `\n` in either path gives undefined; `macOpen` passes exactly one argument (the line, no request value in it) and writes a ticket holding the spec; ok when the stub deletes the ticket; timeout after 10 s of fake time drops the ticket; `-1743` → `NOT_ALLOWED`, timed out → `NO_ANSWER`, both with the ticket dropped; unsafe path runs nothing; picker: path, `/` kept, `-128` cancelled, other error failed, abort cancelled; none of the three scripts contains `"` followed by a value placeholder (they are constants: assert `LAUNCH_SCRIPT` does not change between calls and contains `item 1 of argv`).
- [ ] Run: fails. Implement. Run: passes.
- [ ] Commit `feat(service): open Terminal and the folder dialog on macOS (#16)`.

### Task 4: The extension reports the workspace path

**Files:** Modify `packages/vscode-ext/src/protocol.ts`, `protocol.test.ts`, `extension.ts`; `packages/service/src/exthub.ts`, `exthub.test.ts`.

**Interfaces — Produces:**

```ts
// protocol.ts
export function workspacePathOf(file: { scheme: string; fsPath: string } | undefined, folders: ReadonlyArray<{ scheme: string; fsPath: string }> | undefined): string | undefined;
// saved workspace file (scheme 'file') → its path; else exactly one folder with scheme 'file' → its path; else undefined
buildState(workspaceName, pids, activePid, focused, workspacePath?)   // adds workspacePath only when defined
// exthub.ts
WindowInfo.workspacePath?: string      // kept when a string of 1..4096 chars
show(): Promise<{ ok: boolean; workspaceName?: string; workspacePath?: string }>
```

- [ ] Tests first: `workspacePathOf` for a saved file, an `untitled` file with two folders (undefined), one folder, one `vscode-remote` folder (undefined), none; `buildState` with and without the path; the hub stores the path, drops a non-string, and `show` returns it.
- [ ] Run: fails. Implement (`extension.ts` passes `vscode.workspace.workspaceFile` and the folders' `uri`). Run both test files and `npm run typecheck -w packages/vscode-ext`: pass.
- [ ] Commit `feat(vscode-ext): report the workspace path (#16)`.

### Task 5: Jump on macOS

**Files:** Create `packages/service/src/macjump.ts`, `macjump.test.ts`.

**Interfaces — Consumes** `Osa`, `JUMP_SCRIPT`, `osaFailure` (Task 3), `hub.show` (Task 4), `terminalChains`, `tmuxSessionOf`. **Produces:**

```ts
export function bundleOf(exe: string | undefined): string | undefined;   // '/A/X.app/Contents/Frameworks/Y.app/Contents/MacOS/y' → '/A/X.app'
export interface MacJumpDeps extends TerminalDeps {
  store: Store; hub: ExtHub; comm: (pid: number) => string | undefined; exeOf: (pid: number) => string | undefined;
  osa: Osa; open: (args: string[]) => Promise<void>;       // /usr/bin/open with these arguments
  exists: (path: string) => boolean;
}
export function makeMacJump(deps: MacJumpDeps): (key: string) => Promise<JumpResult>;
```

Order: not found / background / detached tmux exactly as `makeJump`. Then across all chains: (1) a chain with a hub window: `show`; not ok or rejected → `VS Code did not respond`; then `open(['-a', bundle, path])` when the path is absolute, has no NUL and exists, else `open(['-a', bundle])`; no bundle in the chain → `window not found`. (2) a chain with `comm === 'Terminal'`: run `JUMP_SCRIPT` with the distinct ttys of the chain's processes, nearest first, limit 10 s; `ok` → ok, `none` → `window not found`, failure → `osaFailure(r, 'Terminal could not be raised')`. (3) a chain with a bundle: `open(['-a', bundle])`. (4) `terminal not recognized`. A rejecting `open` gives `the app could not be brought to the front`.

- [ ] Tests first: each branch above; tmux with clients `[ghostty chain, Terminal chain]` raises the Terminal tab with the client's tty first; a session under a nested pty passes `['/dev/ttys009','/dev/ttys003']`; VS Code with a good path, a relative path, a missing path; VS Code without a hub window falls to step 3; `bundleOf` for nested bundles, a path with no `.app`, undefined.
- [ ] Run: fails. Implement. Run: passes.
- [ ] Commit `feat(service): jump on macOS (#16)`.

### Task 6: Wiring, `open-session`, doctor, install line, README

**Files:** Modify `packages/service/src/cli.ts`, `checks.ts`, `checks.test.ts`, `doctor.ts`, `doctor.test.ts`, `install/install.ts`, `install/install.test.ts`, `README.md`.

- `cli.ts`: `open-session <id>`: `takeTicket(ticketDir(homedir()), id)`; none → stderr `0v5rvi5w: this launch has expired`, exit 1; else `process.chdir(spec.cwd)` (failure: `0v5rvi5w: cannot open <cwd>`, exit 1), set or delete `CLAUDE_CONFIG_DIR`, then the body of `wrapClaude` with `spec.args` (`wrapClaude(args = process.argv.slice(3))`). In `serve` on `darwin`: `makeMacJump`, launcher deps with `open: macOpen(…)` and `pickFolder: macPick(realOsa)`, and `sweepTickets` once at start. Usage text gains nothing (the subcommand is internal).
- `checks.ts` / `doctor.ts`: remove `checkDesktop` and its line.
- `install.ts`: on `darwin`, after the service manager step, one action line: `note: the first jump or New session makes macOS ask whether "node" may control Terminal; allow it`.
- README macOS section: what jump does per app, the permission prompt (name under launchd, hand-run `serve`, a node upgrade may ask again), the window stays open after the session ends, the removed "not available yet" text.

- [ ] Tests first: doctor on darwin has no `desktop` line; install on darwin emits the note, Linux does not.
- [ ] Run: fails. Implement. Run `npm test -- --exclude '.worktrees/**'` and `npm run build`: pass.
- [ ] Commit `feat(service): jump, New session and the folder picker on macOS (#16)`.
