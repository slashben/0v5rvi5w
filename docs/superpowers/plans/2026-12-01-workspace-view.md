# Workspaces Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Workspaces" tab that shows each folder with a running session (sessions, git branch, changed files, lazy file tree) with a read-only viewer (highlighting, Markdown, diff against `HEAD`), and file links in the chat that open the file there.

**Architecture:** The service gets three pure-ish modules with injected runners: `workspace.ts` (path rules, folder listing, file reading), `git.ts` (hardened read-only git), `resolve.ts` (chat candidates → files), joined by a `Workspaces` facade that `http.ts` exposes on five routes. The web app keeps `Board` as its root; the location hash selects the tab; both tab bodies stay mounted. The Workspaces code is a lazily imported chunk.

**Tech Stack:** TypeScript, Node `http`/`fs`/`child_process`, the `git` binary, Preact, `marked` (existing), `lowlight` ^3.3.0 (new, web only), vitest (+ @testing-library/preact, jsdom). Tests: `npx vitest run <path>`; whole suite: `npx vitest run`; build: `npm run build`.

**Spec:** `docs/superpowers/specs/2026-12-01-workspace-view-design.md`

## Global Constraints

- Branch `workspace-view`. Do not merge, push or restart the service: Ben tests by hand from the branch first.
- Commits: no `Co-Authored-By` lines and no AI attribution of any kind.
- Every new route: refused for non-local hosts (existing `allowed`), 403 without header `X-0v5rvi5w: 1`, JSON response with `X-Content-Type-Options: nosniff`. `POST …/resolve` uses `controlAllowed`.
- `root` must be exactly the `cwd` of a session in `store.views()`; otherwise 404. No prefix matching.
- A target's real path must be the root's real path or inside it; a violation answers exactly like a missing file. Nothing under a `.git` path segment is listed or read. Ignored files are readable (Ben's decision).
- Limits: file 1 MB (1 048 576 bytes) → `too-large`; no highlighting above 200 KB (204 800 bytes) or 5000 lines; binary = NUL in the first 8192 bytes; folder listing 2000 entries; changed list 500; diff 1 MB; resolve at most 50 candidates of at most 500 characters; candidate span at most 300 characters; git timeout 5000 ms; file-list cache 5000 ms; changed-list poll 5000 ms.
- git: argument arrays only, never a shell; every call starts with `--no-optional-locks -c core.fsmonitor=false -c core.pager=cat`, env `GIT_TERMINAL_PROMPT=0` and `GIT_OPTIONAL_LOCKS=0`; `diff` always has `--no-ext-diff --no-textconv`; user paths only after `--`. Read-only commands only.
- File contents, diffs, names and branch names are rendered as text nodes; no `dangerouslySetInnerHTML`, no `innerHTML`.
- UI copy, verbatim: `Sessions`, `Workspaces`, `Changed`, `Files`, `show all`, `Refresh`, `File`, `Diff`, `Rendered`, `Source`, `Choose a file.`, `Binary file, not shown`, `File is too large to show (n MB)` (one decimal), `File not found`, `Not a file`, `Could not read the file`, `This workspace has no running session any more.`, title `Outside this session's workspace`.
- Hash routes: `#/` (Sessions), `#/workspaces`, `#/workspaces?root=&path=&line=&end=&view=diff`, `#/workspaces?root=&dir=`.
- Tests start no real sessions, terminals or tmux servers. Git tests use temporary repositories under the OS temp folder, created with `-c user.name=t -c user.email=t@example.invalid`.

## Review Focus

1. File and folder names with spaces, `#`, `?`, `&`, `%`, non-ASCII characters or a newline → they list, open and survive the hash and query string unchanged. Tests in Task 2 (git `-z` parsing) and Task 5 (hash round trip) and Task 4 (query decoding).
2. The workspace root is itself reached through a symlink, or has a trailing slash in the request → files still open (compare real paths); a trailing-slash variant of a known root is not a known root (404). Tests in Task 1 and Task 4.
3. A resolve answer arrives after the panel switched to another session, or answers arrive out of order → never applied to another session's text. Test in Task 8.
4. A file is deleted or replaced by a folder between listing and opening, or while open and "Refresh" is pressed → the viewer shows the error copy, no crash. Tests in Task 1 and Task 7.
5. CRLF line endings, no final newline, and git's `\ No newline at end of file` marker → line numbers are right, the marker is shown as a note and not as a content line. Tests in Task 7.

---

### Task 1: Paths, folder listing, file reading (`workspace.ts`)

**Files:**
- Create: `packages/service/src/workspace.ts`
- Test: `packages/service/src/workspace.test.ts` (temp folders built in `beforeEach`)

**Interfaces:**
- Produces:
  ```ts
  export const MAX_FILE_BYTES = 1_048_576; export const MAX_DIR_ENTRIES = 2000; export const BINARY_SNIFF = 8192;
  export interface TreeEntry { name: string; type: 'dir' | 'file'; ignored?: true }
  export type FileView = { kind: 'text'; text: string; size: number } | { kind: 'binary'; size: number }
    | { kind: 'too-large'; size: number } | { kind: 'error'; reason: 'File not found' | 'Not a file' | 'Could not read the file' };
  /** Absolute real path of root/rel when it is the root or inside it and has no `.git` segment; else undefined. rel '' is the root. */
  export function resolveInside(root: string, rel: string): string | undefined;
  /** undefined when dir is missing, outside, or not a folder. `ignored` gets paths relative to root and returns the ignored ones. */
  export function listDir(root: string, dir: string, opts: { all: boolean; ignored: (root: string, paths: string[]) => Promise<Set<string>> }): Promise<{ entries: TreeEntry[]; more: number } | undefined>;
  export function readFileView(root: string, path: string): FileView;
  ```

- [ ] **Step 1: Write the failing tests** in `workspace.test.ts`:
  - `resolveInside`: `'a/b.txt'` → real path; `''` → root's real path; `'../x'`, `'/etc/passwd'`, `'a/../../x'`, a path with `\0` → undefined; `'.git/config'` and `'sub/.git/HEAD'` → undefined; `'.gitignore'` and `'.github/x'` → resolved; symlink `out -> <outside tmp>` → undefined for `'out'` and `'out/f'`; symlink `in -> a` → resolved; root given through a symlink to the real folder → `'a/b.txt'` resolves; missing file → undefined.
  - `listDir`: folders first then files, each by name (`localeCompare`); `.git` absent; with `all: false` entries returned by `ignored` are absent, with `all: true` present with `ignored: true`; a symlink pointing outside is listed with `type: 'file'`; a symlink to an inside folder has `type: 'dir'`; 2003 files → 2000 entries and `more: 3`; a file as `dir` → undefined; `ignored` is called once with root-relative paths (`'sub/x.ts'`, not `'x.ts'`).
  - `readFileView`: text → `{ kind: 'text', text, size }`; invalid UTF-8 bytes → text contains `�`; a NUL at byte 100 → `binary`; a NUL only at byte 9000 → `text`; 1 048 577 bytes → `too-large` with that size (content not read); exactly 1 048 576 → `text`; missing or outside or `.git/config` → `File not found`; a folder → `Not a file`.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/workspace.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** with `fs.realpathSync` on both root and target (compare with a `path.sep` boundary), `readdirSync(…, { withFileTypes: true })` plus `statSync` for symlinks, `statSync` size before reading.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git add packages/service/src/workspace.ts packages/service/src/workspace.test.ts && git commit -m "Workspace path rules, folder listing and file reading"`

### Task 2: Read-only git (`git.ts`)

**Files:**
- Create: `packages/service/src/git.ts`
- Test: `packages/service/src/git.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const GIT_TIMEOUT_MS = 5000; export const MAX_CHANGED = 500; export const MAX_DIFF_BYTES = 1_048_576; export const FILES_TTL_MS = 5000;
  export const GIT_SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.pager=cat'] as const;
  export type GitRun = (args: string[], cwd: string, stdin?: string) => Promise<{ code: number; stdout: Buffer }>; // rejects on spawn error or timeout
  export type ChangeStatus = 'M' | 'A' | 'D' | 'R' | 'U' | '?';
  export type GitSummary = { repo: false } | { repo: true; branch?: string; detached?: string; head: boolean; changed: { path: string; status: ChangeStatus }[]; more: number };
  export class Git {
    constructor(run: GitRun, now?: () => number);
    summary(root: string): Promise<GitSummary>;
    /** undefined: not a repo, no HEAD, or git failed. */
    diff(root: string, path: string): Promise<{ diff: string; truncated: boolean } | undefined>;
    /** Tracked plus untracked-not-ignored files, relative to root; cached per root for FILES_TTL_MS. undefined: not a repo. */
    files(root: string): Promise<string[] | undefined>;
    /** The subset of `paths` (relative to root) that git ignores; empty set when not a repo or on failure. */
    ignored(root: string, paths: string[]): Promise<Set<string>>;
  }
  export function realGitRun(gitPath: string): GitRun; // execFile, GIT_SAFE prefixed, env as in Global Constraints, timeout GIT_TIMEOUT_MS, maxBuffer 16 MB
  ```
- Commands (after the `GIT_SAFE` prefix that `realGitRun` adds): `rev-parse --show-prefix`; `symbolic-ref --short -q HEAD`; `rev-parse --short HEAD`; `status --porcelain=v1 -z -- .`; `diff --no-ext-diff --no-textconv --no-color HEAD -- <path>`; `ls-files -z --cached --others --exclude-standard`; `check-ignore -z --stdin` (paths NUL-separated on stdin; exit 1 = none ignored).
- `status` paths are repo-relative: strip the `--show-prefix` prefix so they are root-relative. Status letter: `'?'` for `??`; `'U'` when either column is `U` or both are `A`/`D`; otherwise the index column unless it is a space, then the worktree column; `R` entries carry a second NUL-terminated path (the old name) that is skipped.

- [ ] **Step 1: Write the failing tests.** Two groups.
  - With real git in a temp repo (`realGitRun('git')`): branch name after `git init -b main` + a commit; `detached` set and `branch` absent after `checkout --detach`; no commits → `head: false`, files listed as `?`, `diff` → undefined; modified → `M`, staged new → `A`, deleted → `D`, `git mv` → `R` with the new path, untracked → `?`; a file named `a b ü#?.txt` appears with exactly that path; root = a subfolder of the repo → paths relative to it and files outside it absent; a non-repo folder → `{ repo: false }`, `files` undefined, `ignored` empty; `diff` of a modified file contains `@@` and a `+` line; `files` includes an untracked file and excludes an ignored one; `ignored(root, ['node_modules', 'src/a.ts'])` with `node_modules` in `.gitignore` → set of `node_modules` only.
  - With a fake `GitRun`: 503 status entries → 500 and `more: 3`; a 2 MB diff → `truncated: true` and `diff` byte length ≤ 1 048 576; `files` called twice within 5000 ms runs `ls-files` once, and again after 5001 ms (fake `now`); a rejecting runner → `summary` is `{ repo: false }`, `diff` undefined, `ignored` empty set (no throw); `diff(root, '--output=/tmp/x')` passes the path only after `--`.
  - `realGitRun`: with a fake `git` script on a temp path that prints its argv and env (`#!/bin/sh` writing to a file), the call starts with the `GIT_SAFE` items and has `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/git.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git add packages/service/src/git.ts packages/service/src/git.test.ts && git commit -m "Read-only hardened git queries for workspaces"`

### Task 3: Resolving chat candidates (`resolve.ts`)

**Files:**
- Create: `packages/service/src/resolve.ts`
- Test: `packages/service/src/resolve.test.ts`

**Interfaces:**
- Consumes: `resolveInside` (Task 1).
- Produces:
  ```ts
  export const MAX_CANDIDATES = 50; export const MAX_CANDIDATE_LENGTH = 500;
  export type Resolved = { kind: 'file' | 'dir'; path: string; line?: number; endLine?: number } | { kind: 'outside' } | null;
  /** Splits off `:12`, `:12:5`, `:12-20`, `#L12`, `#L12-L20`; strips `file://`. undefined for empty, whitespace, NUL or a URL with another scheme. */
  export function parseCandidate(text: string): { path: string; line?: number; endLine?: number } | undefined;
  export interface ResolveDeps { kind: (root: string, rel: string) => 'file' | 'dir' | undefined; files: (root: string) => Promise<string[] | undefined> }
  export function resolveCandidates(root: string, candidates: string[], deps: ResolveDeps): Promise<Resolved[]>;
  export function pathKind(root: string, rel: string): 'file' | 'dir' | undefined; // resolveInside + stat
  ```
- Rules (spec "Links in the chat"): absolute path under the root (string prefix on a `/` boundary, then `kind`) → file/dir with the root-relative path, absolute elsewhere → `{ kind: 'outside' }` **without calling `deps.kind` or `deps.files`**; relative with `/` → exact, else unique file in `files` ending with `/` + it; bare name → unique file in `files` with that basename; `~/…` is treated as absolute outside (→ `outside`); `path` in results is always root-relative; `'.'`/`''` after parsing → null.

- [ ] **Step 1: Write the failing tests:** `parseCandidate` for each line form (`a.ts:12` → line 12; `a.ts:12:5` → line 12; `a.ts:12-20` → 12 and 20; `a.ts#L12` ; `a.ts#L12-L20`; `file:///r/a.ts` → `/r/a.ts`; `https://x.y/a.ts` → undefined; `a b.ts` → undefined; `C:` is not a line); `resolveCandidates`: exact relative file; folder → `dir`; `src/Board.tsx` when only `packages/web/src/Board.tsx` ends with it → that path; two matches → null; bare `Board.tsx` unique → path, ambiguous → null; `files` undefined (not a repo) → exact only; absolute inside → relative path; absolute outside and `~/x` → `outside` and the fakes record zero calls; `/rootx/a.ts` with root `/root` → `outside`; line numbers carried into the result; results keep the input order; `files` is fetched at most once per call.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/resolve.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git add packages/service/src/resolve.ts packages/service/src/resolve.test.ts && git commit -m "Resolve chat file references against a workspace"`

### Task 4: Routes and wiring

**Files:**
- Create: `packages/service/src/workspaces.ts` (facade + re-exported types for the web package)
- Modify: `packages/service/src/http.ts` (`ServerDeps`, `route`), `packages/service/src/cli.ts`, `packages/service/package.json` (add export `"./workspaces": { "types": "./dist/workspaces.d.ts" }`)
- Test: `packages/service/src/http.test.ts` (new `describe('workspace routes')`)

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces:
  ```ts
  // workspaces.ts
  export type { TreeEntry, FileView } from './workspace.js'; export type { GitSummary, ChangeStatus } from './git.js'; export type { Resolved } from './resolve.js';
  export type DiffView = { diff: string; truncated: boolean } | { kind: 'error'; reason: string };
  export class Workspaces {
    constructor(git: Git);
    git(root: string): Promise<GitSummary>;
    tree(root: string, dir: string, all: boolean): Promise<{ entries: TreeEntry[]; more: number } | undefined>;
    file(root: string, path: string): FileView;
    diff(root: string, path: string): Promise<DiffView>;   // error reason 'File not found' when git has none
    resolve(root: string, candidates: string[]): Promise<Resolved[]>;
  }
  // http.ts
  ServerDeps.workspaces?: Pick<Workspaces, 'git' | 'tree' | 'file' | 'diff' | 'resolve'>;
  ```
- Routes: `GET /api/workspaces/git?root=`, `GET /api/workspaces/tree?root=&dir=&all=0|1`, `GET /api/workspaces/file?root=&path=`, `GET /api/workspaces/diff?root=&path=`, `POST /api/sessions/:key/resolve` body `{ candidates: string[] }` → `{ results }`. Without `deps.workspaces` the routes are 404. `tree` undefined → 404. Resolve: unknown key → 404; body not `{ candidates: string[] }`, more than 50 items, or an item over 500 characters → 400; root is the session's `store.entry(key).cwd`.
- `cli.ts`: `workspaces: new Workspaces(new Git(realGitRun(findOnPath('git') ?? 'git')))`.

- [ ] **Step 1: Write the failing tests** (fake `workspaces` object recording calls; store with one session whose cwd is `/w/repo`):
  - each GET route without `X-0v5rvi5w: 1` → 403 and the fake not called; with `Host: evil.example` → 403;
  - `root=/w` , `root=/w/repo/`, `root=/w/repo/sub`, missing `root` → 404;
  - `tree?root=/w/repo&dir=a%20b%23c&all=1` calls `tree('/w/repo', 'a b#c', true)`; `all` absent → `false`; fake returns undefined → 404;
  - `file` and `diff` pass the decoded `path` and return the fake's JSON with header `x-content-type-options: nosniff` and content type `application/json`;
  - resolve: without control headers → 403; unknown key → 404; 51 candidates → 400; a 501-character candidate → 400; non-string item → 400; valid → `{ results }` from the fake called with `/w/repo`;
  - no `workspaces` dep → 404 on all five.
  - `workspaces.test.ts` is not needed: the facade is covered through Tasks 1 to 3; add one test in `http.test.ts` that builds a real `Workspaces` over a temp folder (fake `Git` runner rejecting) and reads a file through the route.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/http.test.ts` — Expected: the new tests FAIL (404 for the routes), the existing ones pass.
- [ ] **Step 3: Implement** the facade, the routes (add `resolve` to the session-route pattern), the `cli.ts` wiring and the package export.
- [ ] **Step 4: Run** `npx vitest run packages/service` and `npm run build -w @0v5rvi5w/service` — Expected: PASS, build without errors.
- [ ] **Step 5: Commit** `git add packages/service && git commit -m "Workspace routes: git summary, tree, file, diff, resolve"`

### Task 5: Hash routing and the two tabs

**Files:**
- Create: `packages/web/src/route.ts`, `packages/web/src/route.test.ts`
- Modify: `packages/web/src/Board.tsx`, `packages/web/src/Panel.tsx`, `packages/web/src/theme.css`
- Test: `packages/web/src/Board.test.tsx`, `packages/web/src/Panel.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  // route.ts
  export type Route = { tab: 'sessions' } | { tab: 'workspaces'; root?: string; path?: string; dir?: string; line?: number; endLine?: number; view?: 'diff' };
  export function parseHash(hash: string): Route;         // anything unknown → { tab: 'sessions' }
  export function formatHash(r: Route): string;            // '#/' | '#/workspaces' | '#/workspaces?root=…'
  export function navigate(r: Route, opts?: { replace?: boolean }): void; // pushState/replaceState + a 'hashchange'-equivalent notification
  export function useRoute(): Route;
  // Panel.tsx: new prop `active: boolean` (false while the Sessions tab is hidden)
  // Board.tsx renders <Workspaces views={views} route={route} hidden={route.tab !== 'workspaces'} onOpenSession={(key) => { setOpenKey(key); navigate({ tab: 'sessions' }); }} />
  ```
- `Board` stays the root component. Header: a `role="tablist"` with tabs `Sessions` and `Workspaces` (`aria-selected`). The board `div.main` gets the `hidden` attribute when the tab is not `sessions`; it is never unmounted. `Workspaces` is loaded with a dynamic `import('./Workspaces')` on the first visit to that tab and then stays mounted (hidden when inactive). In this task `Workspaces.tsx` is a stub that renders `Choose a file.`.
- The Workspaces tab button navigates to the last Workspaces route of this page visit (kept in a ref), else `{ tab: 'workspaces' }`; tab clicks push.
- The "group by workspace" toggle is rendered only on the Sessions tab.
- `Panel`: the existing mark-seen effect additionally requires `active`; when `active` turns true again it runs (so the session is marked then).

- [ ] **Step 1: Write the failing tests.**
  - `route.test.ts`: `parseHash('')`, `'#/'`, `'#/nonsense'` → sessions; `'#/workspaces'`; full form with `line=42&end=50&view=diff`; `dir=` form; `line=abc` and `line=0` → no line; `view=x` → no view; `formatHash(parseHash(h)) === h` for the canonical forms; round trip of root `/w/a b` and path `ü #?&%\n.txt` (`parseHash(formatHash(r))` deep-equals `r`); `navigate` changes `location.hash` and `useRoute` re-renders; `replace: true` does not grow `history.length`.
  - `Board.test.tsx`: tabs render with Sessions selected by default; clicking Workspaces sets the hash to `#/workspaces`, hides the board (`hidden`) and shows the stub; with a panel open, going to Workspaces and back leaves the same panel in the document (same DOM node: keep a reference and compare); the group toggle is absent on Workspaces; after `navigate` to a file route and back to Sessions, the Workspaces tab button returns to that file route.
  - `Panel.test.tsx`: with `active={false}` a finished turn does not call `markSeen`; re-rendering with `active={true}` calls it once. Existing Panel tests pass `active` true (update the render helper).
- [ ] **Step 2: Run** `npx vitest run packages/web` — Expected: new tests FAIL, old ones pass.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run packages/web` — Expected: PASS.
- [ ] **Step 5: Commit** `git add packages/web && git commit -m "Sessions and Workspaces tabs driven by the location hash"`

### Task 6: Workspaces tab, left side

**Files:**
- Modify: `packages/web/src/api.ts`, `packages/web/src/Workspaces.tsx`, `packages/web/src/theme.css`
- Create: `packages/web/src/Tree.tsx`
- Test: `packages/web/src/Workspaces.test.tsx`, `packages/web/src/Tree.test.tsx`

**Interfaces:**
- Consumes: `Route`, `navigate` (Task 5); types from `@0v5rvi5w/service/workspaces` (Task 4).
- Produces:
  ```ts
  // api.ts — all send header 'X-0v5rvi5w': '1'; network failure → the listed fallback
  export function fetchGit(root: string): Promise<GitSummary>;                       // fallback { repo: false }
  export function fetchTree(root: string, dir: string, all: boolean): Promise<{ entries: TreeEntry[]; more: number } | undefined>;
  export function fetchFile(root: string, path: string): Promise<FileView>;          // fallback { kind: 'error', reason: 'Could not read the file' }
  export function fetchDiff(root: string, path: string): Promise<DiffView>;
  export function resolveFiles(key: string, candidates: string[]): Promise<Resolved[]>; // fallback: all null
  // Tree.tsx
  export function Tree(props: { root: string; all: boolean; selected?: string; reveal?: string; refresh: number; onOpen: (path: string) => void }): JSX.Element;
  // Workspaces.tsx
  export function Workspaces(props: { views: SessionView[]; route: Route; hidden: boolean; onOpenSession: (key: string) => void }): JSX.Element;
  export function workspacesOf(views: SessionView[]): { cwd: string; folder: string; sessions: SessionView[] }[]; // distinct cwd, by folder name then cwd
  ```
- Behaviour: one collapsible section per workspace (collapsed by default; the route's `root` is expanded and scrolled into view); label = folder, `title` = cwd, branch (`⎇ name`, or the detached short id) when `repo`; sessions rows (state + name) call `onOpenSession`; `Changed (n)` list with status letter, click → `navigate({ tab: 'workspaces', root, path, view: 'diff' }, { replace: true })` (a `?` entry ending in `/` navigates with `dir`), `more > 0` → a line `and n more`; `Files` with the `show all` switch and the `Tree`; tree clicks navigate with `replace: true`. `fetchGit` runs on expand, every 5000 ms while `!hidden` and expanded, and on `Refresh` (the Refresh control lives in the viewer header in Task 7; expose a `refresh` counter in `Workspaces` state now and a temporary button). `Tree` fetches a folder on expand and when `refresh` changes; `reveal` expands every ancestor folder of that path and scrolls the row into view; `more > 0` → a line `n more not shown`. A route whose `root` is not in `workspacesOf(views)` → right side shows `This workspace has no running session any more.` The right side otherwise shows `Choose a file.` until Task 7.

- [ ] **Step 1: Write the failing tests** (api mocked with `vi.mock('./api')`, fake timers for the poll): `workspacesOf` distinct and ordered; section expands and shows sessions, branch, `Changed (2)`; a non-repo shows no branch and no Changed; session click calls `onOpenSession(key)`; changed-file click sets the hash with `view=diff`; poll: `fetchGit` called again after 5000 ms when visible and expanded, not when `hidden`, not when collapsed; `Tree`: root listing on mount, a folder's children fetched only on expand, `show all` refetches with `all = true` and ignored rows carry class `ignored`, `reveal="a/b/c.ts"` fetches `''`, `a`, `a/b` and marks the row selected, a `more` line, file click calls `onOpen('a/b/c.ts')`; route root unknown → the "no running session" line; the workspace section disappears when its last view goes away.
- [ ] **Step 2: Run** `npx vitest run packages/web/src/Workspaces.test.tsx packages/web/src/Tree.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run packages/web` — Expected: PASS.
- [ ] **Step 5: Commit** `git add packages/web && git commit -m "Workspaces tab: sessions, changed files and the file tree"`

### Task 7: The viewer

**Files:**
- Create: `packages/web/src/Viewer.tsx`, `packages/web/src/Diff.tsx`, `packages/web/src/highlight.ts`
- Modify: `packages/web/src/Workspaces.tsx`, `packages/web/src/Markdown.tsx`, `packages/web/src/theme.css`, `packages/web/package.json` (add `lowlight` ^3.3.0; run `npm install`)
- Test: `packages/web/src/Viewer.test.tsx`, `packages/web/src/Diff.test.tsx`, `packages/web/src/highlight.test.ts`, `packages/web/src/Markdown.test.tsx`

**Interfaces:**
- Consumes: `fetchFile`, `fetchDiff` (Task 6), `Route`, `navigate` (Task 5).
- Produces:
  ```ts
  // highlight.ts
  export const MAX_HIGHLIGHT_BYTES = 204_800; export const MAX_HIGHLIGHT_LINES = 5000;
  export function languageOf(path: string): string | undefined;   // by extension / file name (Dockerfile, Makefile); undefined → plain
  /** One array of preact children per line; plain text lines when the language is unknown or a limit is exceeded. Never returns HTML strings. */
  export function highlightLines(text: string, path: string, size: number): ComponentChildren[];
  // Diff.tsx
  export type DiffLine = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; oldNo?: number; newNo?: number };
  export function parseDiff(diff: string): DiffLine[];             // git header lines before the first @@ are dropped
  export function Diff(props: { diff: string; truncated: boolean }): JSX.Element;
  // Viewer.tsx
  export function Viewer(props: { root: string; path: string; line?: number; endLine?: number; view?: 'diff'; changed?: ChangeStatus; hasHead: boolean; refresh: number; onRefresh: () => void }): JSX.Element;
  // Markdown.tsx: new optional prop
  fileLink?: (href: string) => { state: 'link'; onClick: () => void; title?: string } | { state: 'disabled'; title: string } | undefined;
  ```
- Viewer rules: header = path, `File`/`Diff` switch only when `changed` is set, `hasHead` and `changed !== '?'`; `changed === 'D'` → Diff only; `Rendered`/`Source` switch for `.md`/`.markdown` (Rendered first, Source when `line` is set); `Refresh`. Switches navigate with `replace: true` (`view` in the hash); Rendered/Source is component state. File view: a line-number gutter and one row per line; lines split on `\n` with a trailing `\r` removed; a final newline does not create an extra empty row; rows `line..endLine` get class `marked` and the first is scrolled to the centre (`scrollIntoView({ block: 'center' })`) after load. Limits and errors use the copy in Global Constraints (`too-large` size as MB with one decimal). Refetch when `root`, `path`, `view` or `refresh` changes; a response for an earlier request is ignored. Rendered Markdown uses `Markdown` with `fileLink`: a relative `href` (no scheme, not starting with `#`) is joined to the file's folder and normalised; inside the root → link that navigates (push) to that path (with `#L…`/`:line` split off as the line); climbing above the root → disabled with title `Outside this session's workspace`; `#anchor` → undefined (plain text as today).
- `Diff`: hunk header rows, `+`/`-`/context rows with old and new numbers from the hunk header, `\ No newline at end of file` → a `note` row; `truncated` → a last row `Diff is too large; the rest is not shown.`
- `Workspaces` now renders `Viewer` for a route with `path`, passing `changed` and `hasHead` from that workspace's git summary and wiring `Refresh` to the `refresh` counter (remove the temporary button from Task 6).

- [ ] **Step 1: Write the failing tests.**
  - `highlight.test.ts`: `languageOf('a/b.ts') === 'typescript'`, `'x.unknownext'` → undefined; `highlightLines('const a = 1;\nlet b;', 'x.ts', 20)` → 2 lines and the first contains a vnode with class `hljs-keyword`; a multi-line block comment keeps its class on every line; size 204 801 or 5001 lines → plain strings only; text with `<script>` renders as text (render to a container and assert no `script` element).
  - `Diff.test.tsx`: `parseDiff` of a two-hunk diff gives the right `oldNo`/`newNo` for the first and last line of each hunk; header lines (`diff --git`, `index`, `---`, `+++`) dropped; the no-newline marker is `note`; a content line starting with `--- ` inside a hunk is `del`; `truncated` row shown.
  - `Viewer.test.tsx` (api mocked): text file shows numbered rows; `line={42}` marks row 42 and calls `scrollIntoView`; `line={3} endLine={5}` marks three rows; CRLF text has no `\r` in rows and `"a\nb\n"` gives 2 rows; `binary`, `too-large` (1 572 864 → `File is too large to show (1.5 MB)`) and each error reason show their copy; File/Diff switch present for `changed='M'`, absent for `'?'`, absent when `hasHead` false, Diff only for `'D'`; `view='diff'` calls `fetchDiff` and renders `Diff`; `.md` opens Rendered, `line` given → Source; a relative link `../b.md` in a rendered `docs/a.md` navigates to path `b.md`; `../../x` is disabled with the title; Refresh refetches; after Refresh returns `File not found` the copy replaces the content; a slow first response arriving after a second request is ignored.
  - `Markdown.test.tsx`: without `fileLink` a relative link renders as today (raw text); with it, `link`/`disabled`/undefined states render an `<a>`, a `<span class="disabled-link" title=…>`, raw text.
- [ ] **Step 2: Run** `npx vitest run packages/web` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.** `lowlight`: `createLowlight(common)`, `highlight(lang, text)`, walk the returned tree into per-line preact children, carrying open element classes across newlines.
- [ ] **Step 4: Run** `npx vitest run packages/web` and `npm run build -w @0v5rvi5w/web` — Expected: PASS; the build output has a separate chunk for the Workspaces code (the entry chunk does not contain `hljs-`).
- [ ] **Step 5: Commit** `git add packages/web package-lock.json && git commit -m "File viewer: highlighting, rendered Markdown and diff against HEAD"`

### Task 8: Links in the chat

**Files:**
- Create: `packages/web/src/links.ts`, `packages/web/src/useFileLinks.ts`
- Modify: `packages/web/src/Markdown.tsx`, `packages/web/src/Panel.tsx`, `packages/web/src/Board.tsx`, `packages/web/src/theme.css`
- Test: `packages/web/src/links.test.ts`, `packages/web/src/useFileLinks.test.tsx`, `packages/web/src/Markdown.test.tsx`, `packages/web/src/Panel.test.tsx`, `packages/web/src/Board.test.tsx`

**Interfaces:**
- Consumes: `resolveFiles` (Task 6), `navigate` (Task 5), `fileLink` prop (Task 7).
- Produces:
  ```ts
  // links.ts
  export const MAX_SPAN = 300;
  export function isCandidate(span: string): boolean;                 // backtick-span rule from the spec
  export function candidatesOf(markdown: string): string[];           // distinct: qualifying codespans + link hrefs that are not http/https/mailto; never from fenced code blocks
  export function toolFile(tool: { name: string; input: unknown }, cwd: string): { name: string; path?: string } | undefined; // Read/Edit/Write: input.file_path; NotebookEdit: input.notebook_path; path = cwd-relative when inside cwd (on a '/' boundary), absent when outside
  // useFileLinks.ts
  export type LinkLookup = (candidate: string) => Resolved | undefined;   // undefined = not answered yet
  export function useFileLinks(sessionKey: string, texts: string[]): LinkLookup;
  // Markdown.tsx: new optional prop
  codeLink?: (span: string) => ReturnType<NonNullable<Props['fileLink']>>;   // same result shape as fileLink
  ```
- `useFileLinks`: collects `candidatesOf` over the assistant texts, asks `resolveFiles` for the ones without a remembered answer in batches of at most 50, remembers answers in a module-level map keyed by session key; null answers are dropped from that map when the panel for the session unmounts (so they are asked again on reopening). An answer is stored under the session key it was requested for, whatever the current panel is.
- `Panel`: passes `codeLink` and `fileLink` to `Markdown` for assistant items: `file`/`dir` → link that calls `navigate({ tab: 'workspaces', root: view.cwd, path | dir, line, endLine })` (push); `outside` → disabled with title `Outside this session's workspace`; null/undefined → as today. A linked code span stays a `<code>` inside the `<a>`. `ToolLine` takes `cwd` and renders, after the expand button and outside it, the `toolFile` name as a link or as a disabled span with the title. The header's `.cwd` line becomes a button that navigates to `{ tab: 'workspaces', root: view.cwd }`.
- `Board`: the frame label becomes a button that navigates to `{ tab: 'workspaces', root: g.cwd }`.

- [ ] **Step 1: Write the failing tests.**
  - `links.test.ts`: `isCandidate` true for `Board.tsx`, `packages/web/src/Board.tsx:42`, `src/a.ts#L3`, `docs/`, `Makefile/x`; false for `npm run build` (space), `https://a.b/c.ts`, `foo`, `a`.repeat(301) + `.ts`, `` (empty); `candidatesOf` returns spans and file-link hrefs, skips fenced blocks, prose paths, http links, and removes duplicates; `toolFile` for each of the four tools, another tool → undefined, path inside → relative, `/w/repo2/a.ts` with cwd `/w/repo` → no `path`.
  - `useFileLinks.test.tsx`: one `resolveFiles` call for a message's candidates; 120 candidates → three calls of at most 50; a second render with the same texts makes no new call; a later text adds only its new candidates; remount for the same session asks again only for the null ones; an answer for session A that arrives after the hook was re-rendered for session B is not visible to B's lookup for the same candidate string (and A's map has it).
  - `Markdown.test.tsx`: `codeLink` result `link` wraps the `<code>` in an `<a>` and a click calls `onClick`; `disabled` gives the title; undefined leaves the plain `<code>`; code inside a fenced block never calls `codeLink`.
  - `Panel.test.tsx`: an assistant item with `` `src/a.ts:12` `` becomes a link once `resolveFiles` answers `{ kind: 'file', path: 'src/a.ts', line: 12 }`, and a click sets the hash to `#/workspaces?root=…&path=src%2Fa.ts&line=12` (compare with `formatHash`); before the answer it is a plain `<code>`; a user message with the same text is never a link; tool line for `Read` of `/w/repo/src/a.ts` shows link `a.ts` and clicking it does not toggle the tool detail; outside path → disabled with the title; clicking the cwd line sets the hash to that workspace.
  - `Board.test.tsx`: with grouping on, clicking a frame label sets the hash to `#/workspaces?root=…`.
- [ ] **Step 2: Run** `npx vitest run packages/web` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run packages/web` — Expected: PASS.
- [ ] **Step 5: Commit** `git add packages/web && git commit -m "File links in the chat open the file in the Workspaces tab"`

### Task 9: README and whole-suite check

**Files:**
- Modify: `README.md` ("Using it": a paragraph on the Workspaces tab and chat file links; the security section, if present, gains the file-reading routes and their rules)

- [ ] **Step 1:** Write the README text: what the tab shows, that only folders with a running session appear, the limits (1 MB, no binary previews), that ignored files are hidden by default and readable with "show all", and that file contents are served only to the dashboard's own page on loopback.
- [ ] **Step 2: Run** `npx vitest run` — Expected: all tests pass (564 before this plan, plus the new ones), no warnings in the output.
- [ ] **Step 3: Run** `npm run build` — Expected: completes without errors.
- [ ] **Step 4: Commit** `git add README.md && git commit -m "Document the Workspaces tab"`
- [ ] **Step 5:** Do not restart the service. Report to Ben that the branch is built and what to check by hand (spec, "To verify by hand").
