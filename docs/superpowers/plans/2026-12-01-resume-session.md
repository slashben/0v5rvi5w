# Resume a Closed Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pick a closed session (workspace first) in a dashboard dialog and resume it in a new terminal window.

**Architecture:** A new service module `history.ts` scans `<configDir>/projects/*/*.jsonl` on demand (head and tail
64 KB only, cached by size+mtime). `launch.ts` gains `planResume` and `Launcher.resume`, reusing #4's argv and
success check. Two routes expose the list and the resume; a new Preact dialog `ResumeSession.tsx` is opened from the
board header and from each workspace in the workspace view.

**Tech Stack:** TypeScript, Node `fs` (sync), vitest, Preact + @testing-library/preact.

**Spec:** `docs/superpowers/specs/2026-12-01-resume-session-design.md`

## Global Constraints

- Work in `.worktrees/resume-session` (branch `feat/resume-session`); run `npm ci` there once before Task 1.
- Tests: `npx vitest run --exclude '.worktrees/**'` from the worktree root; typecheck/build: `npm run build`.
- Commits: `git commit -s`, no Co-Authored-By or AI attribution lines.
- Never read more than the first 64 KB and the last 64 KB of a transcript (one read if under 128 KB).
- The resume request carries only `{ sessionId, model }`; `cwd` and `configDir` always come from the scan.
- Recorded model pattern: `^claude-[a-z0-9.-]+$`. Model aliases: `opus`, `fable`, `sonnet`, `haiku` (`MODELS` in `launch.ts`).
- Truncation for the page: name and title 200 characters, last prompt 300, control characters (`[\x00-\x1f\x7f]`) removed.
- Refusal texts (exact): `bad request`, `unknown model`, `session not found`, `session is already running`,
  `folder not found`, `a resume is already starting`; launch failures reuse #4's texts.
- Same-origin control check (`controlAllowed`) on `POST /api/resume`.

## Review Focus

1. A tail chunk with invalid JSON lines, a partial first line, or a non-object line: ignored, never throws (Task 1 test).
2. A session that starts running between opening the dialog and pressing Resume: refused with `session is already running`, nothing launched (Task 2 test).
3. A request that also sends `cwd` / `configDir`: ignored; argv uses the scanned values (Task 2 test).
4. Workspace paths with a trailing slash (workspace view's registry `cwd` vs transcript `cwd`): still match (Task 4 test).
5. A transcript deleted or made unreadable between scans: dropped from the list, no crash (Task 1 test).

---

### Task 1: Transcript scan (`history.ts`)

**Files:**
- Create: `packages/service/src/history.ts`
- Test: `packages/service/src/history.test.ts`
- Modify: `packages/service/package.json` (add `"./history": { "types": "./dist/history.d.ts" }` to `exports`)

**Interfaces:**
- Produces:
  ```ts
  export const RECORDED_MODEL = /^claude-[a-z0-9.-]+$/;
  export const CHUNK = 65536;
  export function encodeFolder(cwd: string): string;            // non-alphanumerics → '-'
  export function parseHead(text: string, folder: string): string | undefined; // first cwd, absolute, encodes to folder
  export function parseTail(text: string, partialFirst: boolean): { name?: string; title?: string; lastPrompt?: string; model?: string };
  export interface HistoryEntry { sessionId: string; configDir: string; cwd: string; name?: string; title?: string; lastPrompt: string; model?: string; lastActive: number }
  export interface ResumeRow { sessionId: string; configDir: string; name?: string; title?: string; lastPrompt: string; model?: string; lastActive: number }
  export interface ResumeWorkspace { cwd: string; lastActive: number; sessions: ResumeRow[] }
  export interface ResumeList { workspaces: ResumeWorkspace[]; models: string[]; home: string }
  export type ResumeTarget = { ok: true; entry: HistoryEntry } | { ok: false; reason: string };
  export interface HistoryDeps {
    readdir(p: string): string[];                                  // throws when unreadable
    stat(p: string): { size: number; mtimeMs: number; isFile: boolean } | undefined;
    read(p: string, start: number, length: number): string | undefined; // utf8; undefined when unreadable
    isDir(p: string): 'dir' | 'file' | 'missing';
  }
  export class History {
    constructor(configDirs: string[], home: string, deps: HistoryDeps);
    scan(): HistoryEntry[];
    list(running: Set<string>): ResumeList;
    find(sessionId: unknown, running: Set<string>): ResumeTarget;
  }
  export const realHistoryDeps: HistoryDeps;
  ```

- [ ] **Step 1: Write the failing tests** in `history.test.ts` with an in-memory `HistoryDeps` fake (a map of path → `{ text, mtimeMs }`, counting `read` calls). Tests:
  - `encodeFolder('/tmp/claude-1000/x.y')` → `'-tmp-claude-1000-x-y'`.
  - `parseHead`: returns the first `cwd` of a JSON line; `undefined` when it does not encode to `folder`, is relative, or is absent; a cut last line is ignored.
  - `parseTail`: takes the **last** `customTitle`, `aiTitle`, `lastPrompt`; takes the last assistant `message.model` matching `RECORDED_MODEL` (a later `<synthetic>` is skipped); with `partialFirst` true the first line is dropped; invalid JSON, `null`, and non-object lines are ignored (Review Focus 1).
  - `scan`: only top-level `<uuid>.jsonl` files (a subfolder and `notes.jsonl` skipped); a file under 128 KB is read once, a larger one twice (offset 0 and `size - CHUNK`, length `CHUNK` each); no `lastPrompt` → skipped; head mismatch → skipped; `lastActive` = mtime; unreadable dir/file skipped.
  - cache: a second `scan` with unchanged size+mtime does no reads; a changed mtime re-reads; a deleted file disappears (Review Focus 5).
  - `list`: drops IDs in `running` and entries whose `cwd` is not a `'dir'`; groups by `cwd`, workspaces by newest `lastActive`, sessions newest first; truncates name/title to 200 and lastPrompt to 300, strips control characters; `models` equals `MODELS`; `home` passed through.
  - `find`: non-string or unknown ID → `session not found`; running → `session is already running`; folder missing → `folder not found`; otherwise `{ ok: true, entry }` with the untruncated entry.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run packages/service/src/history.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `history.ts`** per the interfaces. `UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/`. Cache: `Map<path, { size, mtimeMs, entry | undefined }>`, rebuilt each scan from the paths seen. `realHistoryDeps` uses `readdirSync`, `statSync`, `openSync`/`readSync`/`closeSync` with try/catch, and `isDir` from `launch.ts`. `list` imports `MODELS` from `launch.ts`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run packages/service/src/history.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/service/src/history.ts packages/service/src/history.test.ts packages/service/package.json
git commit -s -m "feat(service): scan closed sessions from transcripts (#9)"
```

### Task 2: Resume plan and launcher (`launch.ts`)

**Files:**
- Modify: `packages/service/src/launch.ts`
- Test: `packages/service/src/launch.test.ts`

**Interfaces:**
- Consumes: `ResumeTarget`, `HistoryEntry`, `RECORDED_MODEL` from Task 1 (type imports plus the regex).
- Produces:
  ```ts
  export function terminalArgs(env: LaunchEnv, configDir: string, cwd: string, claude: string[]): string[]; // extracted from planLaunch
  export function planResume(body: unknown, find: (id: unknown) => ResumeTarget, env: LaunchEnv): Plan;
  // Launcher
  resume(body: unknown, find: (id: unknown) => ResumeTarget): Promise<JumpResult>;
  ```

- [ ] **Step 1: Write the failing tests** in `launch.test.ts` (new `describe('planResume')` and `describe('Launcher.resume')`, reusing `env()`/`fake()`):
  - entry `{ sessionId: S, configDir: '/h/.claude-personal', cwd: '/w/proj', model: 'claude-opus-5-5', … }`; `planResume({ sessionId: S, model: '' }, find, env())` args end with `'claude', '--model=claude-opus-5-5', '--resume', S`, start with `--working-directory=/w/proj`, and contain `CLAUDE_CONFIG_DIR=/h/.claude-personal`.
  - configDir `/h/.claude` → `-u CLAUDE_CONFIG_DIR`.
  - model `'sonnet'` → `--model=sonnet`; model `''` with no recorded model, or a recorded `'<synthetic>'`, → no `--model`.
  - model `'gpt'` → `unknown model`; body `'junk'` or missing `sessionId`/`model` strings → `bad request`.
  - a `find` returning `{ ok: false, reason: 'session is already running' }` → that reason (Review Focus 2).
  - body `{ sessionId: S, model: '', cwd: '/w/evil', configDir: '/h/.claude' }` → args still use `/w/proj` and `/h/.claude-personal` (Review Focus 3).
  - `planLaunch` tests stay green unchanged (refactor guard).
  - `Launcher.resume`: ok once a new `0v5-*` session appears (one `run`); a refused plan runs nothing; a second `resume` while the first is waiting → `a resume is already starting`, and after the first finishes a new one is accepted.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run packages/service/src/launch.test.ts`
Expected: FAIL (`planResume` is not exported).

- [ ] **Step 3: Implement.** Move the shell/env/node/cli argv building out of `planLaunch` into `terminalArgs` (claude args appended after `'claude'`); `planLaunch` calls it. `planResume`: validate shapes → model → `find(sessionId)` → `terminalArgs(env, entry.configDir, entry.cwd, [...modelArgs, '--resume', entry.sessionId])`. Extract the run-and-wait part of `launch` into a private `start(plan)`; `resume` guards with a `resuming` flag released in `finally`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run packages/service/src/launch.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/service/src/launch.ts packages/service/src/launch.test.ts
git commit -s -m "feat(service): resume plan and launcher (#9)"
```

### Task 3: Routes and wiring

**Files:**
- Modify: `packages/service/src/store.ts` (add `sessionIds(): string[]`)
- Modify: `packages/service/src/http.ts`, `packages/service/src/cli.ts`
- Test: `packages/service/src/store.test.ts`, `packages/service/src/http.test.ts`

**Interfaces:**
- Consumes: `History` (Task 1), `Launcher.resume` (Task 2).
- Produces: `ServerDeps.resume?: { list(): ResumeList; resume(body: unknown): Promise<JumpResult> }`;
  `GET /api/resume/sessions` → `ResumeList`; `POST /api/resume` → `JumpResult`.

- [ ] **Step 1: Write the failing tests.**
  - store: `sessionIds()` returns the registry session IDs of the tracked sessions.
  - http (new `describe('resume routes')`, modelled on `launch routes`): GET returns `resume.list()`; POST without control headers → 403 and `resume` not called; POST with them passes the parsed body (non-JSON → `undefined`) and returns the result; without `resume` deps both routes → 404.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run packages/service/src/store.test.ts packages/service/src/http.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** `http.ts`: a block like the launch one, using `controlAllowed` and `readBody`. `cli.ts`: hoist the `Launcher` into a const; `const history = new History(config.configDirs, homedir(), realHistoryDeps)`; `const running = () => new Set(store.sessionIds())`; pass `resume: { list: () => history.list(running()), resume: b => launcher.resume(b, id => history.find(id, running())) }`.

- [ ] **Step 4: Run the service tests**

Run: `npx vitest run packages/service`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/service/src/store.ts packages/service/src/store.test.ts packages/service/src/http.ts packages/service/src/http.test.ts packages/service/src/cli.ts
git commit -s -m "feat(service): resume routes (#9)"
```

### Task 4: Resume dialog (web)

**Files:**
- Create: `packages/web/src/ResumeSession.tsx`
- Test: `packages/web/src/ResumeSession.test.tsx`
- Modify: `packages/web/src/api.ts`, `packages/web/src/theme.css`

**Interfaces:**
- Consumes: `ResumeList` type from `@0v5rvi5w/service/history` (needs `npm run build` of service for types).
- Produces:
  ```ts
  // api.ts
  export async function fetchResumeList(): Promise<ResumeList | undefined>;
  export const resumeSession: (req: { sessionId: string; model: string }) => Promise<JumpResult>; // launchPost('/api/resume', req)
  // ResumeSession.tsx
  export function ResumeSession(props: { initialCwd?: string; onClose: () => void }): JSX.Element;
  ```

- [ ] **Step 1: Write the failing tests** (mock `./api` as `NewSession.test.tsx` does; two workspaces `/h/w/a` (newest) and `/h/w/b`, home `/h`):
  - initial workspace is the newest, shown as `~/w/a`; its rows appear newest first, first selected.
  - `initialCwd: '/h/w/b/'` (trailing slash) selects `/h/w/b` (Review Focus 4).
  - typing `~/w/b` switches the rows; an unknown path shows `No closed sessions here.` and disables Resume.
  - row label: name, else title, else `(untitled)`; second line is the last prompt; config folder shown with `~`.
  - model select starts at "session's own" (value `''`, label includes the recorded model ID), then the aliases.
  - Resume posts `{ sessionId, model }`; shows `Resuming…` while pending; `{ ok: false, reason }` shows the reason and keeps the dialog; `{ ok: true }` calls `onClose`; Esc and Cancel call `onClose`; list fetch failure shows `service unreachable`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run packages/web/src/ResumeSession.test.tsx`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement** the API helpers and the dialog with NewSession's modal structure (overlay, `role="dialog"`, Esc, busy ref). Normalize paths with `p.replace(/\/+$/, '') || '/'` and `~` expansion before comparing. Time: `ago(now - lastActive)` from `format.ts`, suffixed ` ago` unless it is `just now`. Rows are radio inputs in a scrollable list; styles reuse the dialog's classes, new ones prefixed `rs-`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run packages/web/src/ResumeSession.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/ResumeSession.tsx packages/web/src/ResumeSession.test.tsx packages/web/src/api.ts packages/web/src/theme.css
git commit -s -m "feat(web): resume session dialog (#9)"
```

### Task 5: Entry points and docs

**Files:**
- Modify: `packages/web/src/Board.tsx`, `packages/web/src/Workspaces.tsx`, `README.md`
- Test: `packages/web/src/Board.test.tsx`, `packages/web/src/Workspaces.test.tsx`

**Interfaces:**
- Consumes: `ResumeSession` (Task 4).
- Produces: `WorkspacesProps.onResume: (cwd: string) => void`.

- [ ] **Step 1: Write the failing tests.**
  - Board: a `Resume…` button next to `New session` opens the dialog (mock `./ResumeSession` to render a marker with its `initialCwd`); closing removes it.
  - Workspaces: an open workspace section has a `Resume…` button that calls `onResume(ws.cwd)`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run packages/web/src/Board.test.tsx packages/web/src/Workspaces.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement.** Board: `const [resumeFrom, setResumeFrom] = useState<{ cwd?: string } | undefined>()`; header button `class="newbtn"`; pass `onResume={cwd => setResumeFrom({ cwd })}` to the workspaces view; render `<ResumeSession initialCwd={resumeFrom.cwd} onClose={() => setResumeFrom(undefined)} />`. Workspaces: a `ws-resume` button at the top of `ws-body`. README "Using it": one paragraph after the "New session" one describing Resume… (workspace first, config folder automatic, session's own model by default).

- [ ] **Step 4: Run the whole suite and build**

Run: `npx vitest run --exclude '.worktrees/**' && npm run build`
Expected: all tests pass; build succeeds.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/Board.tsx packages/web/src/Board.test.tsx packages/web/src/Workspaces.tsx packages/web/src/Workspaces.test.tsx README.md
git commit -s -m "feat(web): Resume… on the board and the workspace view (#9)"
```
