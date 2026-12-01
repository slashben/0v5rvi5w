# New Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "New session" form on the board that opens a GNOME Terminal window running the wrapper, with the interactive shell's environment.

**Architecture:** A new service module `launch.ts` holds the pure parts (argument splitting, validation, building the argv) and a `Launcher` class whose process runners are injected. Three routes in `http.ts` expose it. The web package gets a `NewSession` dialog opened from the board header.

**Tech Stack:** TypeScript, Node `child_process`, npm workspaces (`packages/service`, `packages/web`), Preact, vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-new-session-design.md`

## Global Constraints

- Work on branch `new-session` (create it from `main`). Never touch or push branch `history-full`.
- Commits carry no `Co-Authored-By` line and no AI attribution.
- No form value is ever interpreted by a shell: processes are spawned with argv arrays; the only script text is the fixed `exec "$@"`.
- `POST /api/launch` and `POST /api/launch/browse` require `controlAllowed`.
- Config folder equal to `<home>/.claude`: `CLAUDE_CONFIG_DIR` is unset (`env -u CLAUDE_CONFIG_DIR`), never set.
- `--model=<v>` and `--name=<v>` use the `=` form.
- Models: `opus`, `fable`, `sonnet`, `haiku`; default `opus`; empty string means no `--model`.
- Paths, names and model IDs are rendered as text only.
- Docs and tests use placeholder paths (`/w/proj`, `~/work`), never real folder or session names.
- Tests: `npx vitest run <path>`; full suite `npx vitest run`; build `npm run build`.

## Review Focus

1. `tmux list-sessions` fails when no tmux server is running (no sessions yet): the "before" list is then empty and polling continues; a session that appears later still gives `ok`. Test in Task 2.
2. A workspace path with spaces, a trailing slash, or a leading `-`: it reaches `gnome-terminal` as the single element `--working-directory=<path>`. Test in Task 2.
3. A request body that is not an object, or whose fields have the wrong types: `{ ok: false, reason: 'bad request' }`, nothing is run. Test in Task 2 and Task 3.
4. Start pressed twice, or the service going away mid-launch: one request only; `service unreachable` is shown and the form keeps its values. Test in Task 4.
5. The folder dialog returns a path with a trailing newline, and a `start` that does not exist: the newline is stripped; the dialog starts at home. Test in Task 2.

---

### Task 1: Config — `defaultWorkspace`

**Files:**
- Modify: `packages/service/src/config.ts`, `README.md` (section "Configuration")
- Test: `packages/service/src/config.test.ts`

**Interfaces:**
- Produces: `Config.defaultWorkspace?: string` (absolute after `~` expansion; key absent when unset or not a string).

- [ ] **Step 1: Write failing tests:** `"defaultWorkspace": "~/work"` with home `/h` gives `/h/work`; `"defaultWorkspace": 7` and a missing key give `undefined`.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/config.test.ts` — the new tests fail.
- [ ] **Step 3: Implement** in `loadConfig`. Add a README line: `defaultWorkspace`: the folder the "New session" form starts with.
- [ ] **Step 4: Run** the same command — all pass.
- [ ] **Step 5: Commit** `feat(service): defaultWorkspace setting`.

### Task 2: Service — `launch.ts`

**Files:**
- Create: `packages/service/src/launch.ts`
- Test: `packages/service/src/launch.test.ts`

**Interfaces:**
- Consumes: `shouldWrap` from `wrap.ts`; `JumpResult` from `http.ts` (type only).
- Produces:

```ts
export const MODELS = ['opus', 'fable', 'sonnet', 'haiku'] as const;
export const DEFAULT_MODEL = 'opus';
export const LAUNCH_TIMEOUT_MS = 10_000;

/** Whitespace-separated; single quotes, double quotes, backslash escapes. undefined for an unclosed quote. */
export function splitArgs(s: string): string[] | undefined;

export interface LaunchEnv {
  configDirs: string[]; defaultWorkspace?: string; home: string;
  shell: string | undefined;            // $SHELL
  node: string; cli: string;            // process.execPath, the service's cli.js
  isDir: (p: string) => 'dir' | 'file' | 'missing';
}
export type Plan = { ok: true; cmd: 'gnome-terminal'; args: string[] } | { ok: false; reason: string };
export function planLaunch(body: unknown, env: LaunchEnv): Plan;

export interface LaunchDeps {
  /** Resolves when the process exits 0; rejects otherwise (err.code === 'ENOENT' when missing). */
  run: (cmd: string, args: string[], timeoutMs: number) => Promise<void>;
  /** tmux session names; rejects when tmux fails (also when no server runs). */
  tmuxSessions: () => Promise<string[]>;
  /** Runs zenity; resolves with its exit code and stdout; rejects with ENOENT when missing. Killed when `signal` aborts. */
  pick: (args: string[], signal: AbortSignal) => Promise<{ code: number; stdout: string }>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}
export interface LaunchOptions {
  configDirs: string[]; defaultWorkspace?: string; models: string[]; defaultModel: string; recent: string[]; home: string;
}
export type BrowseResult = { ok: true; path: string } | { ok: false; cancelled: true } | { ok: false; reason: string };

export class Launcher {
  constructor(env: LaunchEnv, deps: LaunchDeps);
  options(recent: string[]): LaunchOptions;
  launch(body: unknown): Promise<JumpResult>;
  browse(start: unknown, signal: AbortSignal): Promise<BrowseResult>;
}
export const realLaunchDeps: (tmuxPath: string) => LaunchDeps;
```

Body shape accepted by `planLaunch`: `{ configDir: string, cwd: string, model: string, name: string, extraArgs: string }` (all five required strings; anything else → `bad request`).

Exact argv for `{ configDir: '/h/.claude-personal', cwd: '/w/proj', model: 'opus', name: 'n', extraArgs: '--foo "a b"' }` with `shell: '/bin/zsh'`:

```
['--working-directory=/w/proj', '--', '/bin/zsh', '-ic', 'exec "$@"', '_', 'env', 'CLAUDE_CONFIG_DIR=/h/.claude-personal',
 node, cli, 'claude', '--model=opus', '--name=n', '--foo', 'a b']
```

Reasons (exact strings): `bad request`, `unknown config folder`, `workspace must be an absolute path`, `folder not found`, `not a folder`, `unknown model`, `bad name`, `bad extra arguments`, `not an interactive session`, `gnome-terminal not found`, `the terminal could not be opened`, `The terminal was opened, but the session did not start.`, `zenity not found`, `a folder dialog is already open`, `the folder dialog failed`.

- [ ] **Step 1: Write failing `splitArgs` tests:** `''` → `[]`; `'a  b'` → `['a','b']`; `` `--x "a b" 'c d' e\\ f` `` → `['--x','a b','c d','e f']`; `'""'` → `['']`; `'"open'` → `undefined`.
- [ ] **Step 2: Write failing `planLaunch` tests:**
  - the exact argv above;
  - `configDir: '/h/.claude'` (home `/h`) gives `'env', '-u', 'CLAUDE_CONFIG_DIR'` in place of the assignment;
  - `model: ''` gives no `--model=` element; `name: ''` gives no `--name=` element; `name: '-x'` gives `'--name=-x'`;
  - `shell: '/usr/bin/fish'` and `shell: undefined` give `/bin/bash`;
  - `cwd: '~/work'` expands to `/h/work`; `cwd: '/w/my proj/'` and `cwd: '/w/-x'` each give one element starting `--working-directory=` (review focus 2);
  - refusals: config folder not in the list; `cwd: 'rel'`; `isDir` `missing` and `file`; `model: 'gpt'`; name of 201 characters; name containing `\n`; `extraArgs: '"open'`; `extraArgs` of 4001 characters or containing `\0`; `extraArgs: '-p hi'`, `'--help'`, and `model: ''` with `extraArgs: 'mcp list'` → `not an interactive session`;
  - `null`, `'x'`, `{ cwd: 5 }` → `bad request` (review focus 3).
- [ ] **Step 3: Write failing `Launcher` tests** (fake deps, fake clock advanced by `sleep`):
  - `launch`: sessions before `['0v5-1']`, after `['0v5-1','0v5-2']` → `{ ok: true }`, and `run` was called once with the planned argv and `LAUNCH_TIMEOUT_MS`;
  - only pre-existing sessions until the clock passes `LAUNCH_TIMEOUT_MS` → the "did not start" reason;
  - a new session not named `0v5-*` does not count;
  - `tmuxSessions` rejects before the launch and on the first polls, then returns `['0v5-9']` → `{ ok: true }` (review focus 1);
  - `run` rejects with `ENOENT` → `gnome-terminal not found`; with another error → `the terminal could not be opened`; a refused plan never calls `run`;
  - `browse`: code 0, stdout `'/w/proj\n'` → `{ ok: true, path: '/w/proj' }`; code 1 → `{ ok: false, cancelled: true }`; another code → `the folder dialog failed`; `ENOENT` → `zenity not found`; a second `browse` while one is pending → `a folder dialog is already open`, and a later one works again;
  - `browse` args are `['--file-selection', '--directory', '--title=Choose workspace folder', '--filename=<start>/']`; a non-string, relative or non-directory `start` uses `env.home` (review focus 5);
  - `options(['/a','/b'])` returns `configDirs`, `defaultWorkspace`, `models` (the four), `defaultModel: 'opus'`, `recent`, `home`.
- [ ] **Step 4: Run** `npx vitest run packages/service/src/launch.test.ts` — the new tests fail.
- [ ] **Step 5: Implement.** Polling interval 250 ms. `realLaunchDeps`: `run` and `pick` use `execFile`/`spawn` with argv arrays and no shell; `tmuxSessions` runs `<tmuxPath> list-sessions -F '#{session_name}'`.
- [ ] **Step 6: Run** `npx vitest run packages/service` — all pass.
- [ ] **Step 7: Commit** `feat(service): plan and launch a session in a terminal window`.

### Task 3: Service — routes and wiring

**Files:**
- Modify: `packages/service/src/http.ts`, `packages/service/src/cli.ts`, `packages/service/package.json` (add a `./launch` types export like the existing ones)
- Test: `packages/service/src/http.test.ts`

**Interfaces:**
- Consumes: `Launcher`, `LaunchOptions`, `BrowseResult`, `realLaunchDeps` from Task 2; `Config.defaultWorkspace` from Task 1.
- Produces: `ServerDeps.launcher?: Pick<Launcher, 'options' | 'launch' | 'browse'>`, and the routes:
  - `GET /api/launch/options` → 200 `LaunchOptions`. `recent` is the `cwd` of `store.views()`, ordered by `stateSince` descending, without duplicates or empty values, at most 10.
  - `POST /api/launch/browse` body `{ start?: string }` → 200 `BrowseResult`. The `AbortSignal` aborts when the response closes before it was written.
  - `POST /api/launch` → 200 `JumpResult`.
  - Without `deps.launcher`: 404 for all three. Without `controlAllowed`: 403 for the two POSTs. Unparseable JSON is passed on as `undefined` (the launcher answers `bad request`).

- [ ] **Step 1: Write failing tests** with a fake `launcher`:
  - options returns the launcher's object, with `recent` built from two sessions sharing a `cwd` plus one other (two entries, newest first);
  - `POST /api/launch` without the `X-0v5rvi5w` header → 403 and the fake was not called; same for browse; with a foreign `Origin` → 403;
  - with the control headers, the parsed body reaches `launch` and its result is returned; a non-JSON body reaches it as `undefined` (review focus 3);
  - browse passes `start` through and returns the fake's result; closing the request aborts the signal;
  - no launcher → 404.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/http.test.ts` — the new tests fail.
- [ ] **Step 3: Implement** the routes (before the `/api/` 404 fallback). In `cli.ts` `serve()`, build `new Launcher({ configDirs, defaultWorkspace, home: os.homedir(), shell: process.env.SHELL, node: process.execPath, cli: fileURLToPath(import.meta.url), isDir }, realLaunchDeps(tmuxPath))` and pass it to `createServer`.
- [ ] **Step 4: Run** `npx vitest run packages/service` — all pass.
- [ ] **Step 5: Commit** `feat(service): launch routes`.

### Task 4: Web — the form

**Files:**
- Create: `packages/web/src/NewSession.tsx`
- Modify: `packages/web/src/api.ts`, `packages/web/src/Board.tsx`, `packages/web/src/theme.css`, `README.md` (section "Using it": one short paragraph)
- Test: `packages/web/src/NewSession.test.tsx`, `packages/web/src/Board.test.tsx`

**Interfaces:**
- Consumes: the routes and types from Task 3 (`LaunchOptions`, `BrowseResult` imported as types from `@0v5rvi5w/service/launch`).
- Produces in `api.ts`:
  - `fetchLaunchOptions(): Promise<LaunchOptions | undefined>` (undefined on any failure);
  - `launchSession(req: { configDir: string; cwd: string; model: string; name: string; extraArgs: string }): Promise<JumpResult>`;
  - `browseFolder(start: string): Promise<BrowseResult>`;
  - both POSTs send the control headers; a network failure gives `{ ok: false, reason: 'service unreachable' }`, a non-200 gives `{ ok: false, reason: 'request refused' }`.
- Produces: `NewSession` component, props `{ onClose: () => void }`.

Behaviour to pin:
- Fields and labels as in the spec's sketch; the model select has the options from `models` plus `Claude Code's default` (value `''`), initial `defaultModel`; config folders are displayed with `home` replaced by `~`, and their values are the full paths.
- The workspace `datalist` holds `recent`.
- Start is disabled when the workspace is empty and while a launch is pending; the pending label is `Starting…`.
- `ok` → `onClose()`. A failure → the reason in an element with `role="alert"`, values kept.
- Browse puts `path` in the workspace field; `cancelled` changes nothing; a `reason` is shown in the alert.
- Options failed to load → alert `service unreachable`, Start disabled.
- Esc and Cancel call `onClose`. The dialog has `role="dialog"` and `aria-modal="true"`.
- Board: a `New session` button in the header opens the dialog; closing removes it.

- [ ] **Step 1: Write failing tests** for each line under "Behaviour to pin" (mock `./api` as `Panel.test.tsx` does). Include: clicking Start twice sends one `launchSession` call; a `service unreachable` result keeps the typed workspace (review focus 4); a name containing `<b>x</b>` is sent verbatim and no `<b>` element is rendered.
- [ ] **Step 2: Run** `npx vitest run packages/web` — the new tests fail.
- [ ] **Step 3: Implement**, styling the dialog with the theme's existing variables.
- [ ] **Step 4: Run** `npx vitest run packages/web` — all pass.
- [ ] **Step 5: Commit** `feat(web): New session form`.

### Task 5: Verify in the running dashboard

- [ ] **Step 1:** `npx vitest run` — whole suite passes. `npm run build` — succeeds.
- [ ] **Step 2:** `systemctl --user restart 0v5rvi5w.service`; `curl -s localhost:4777/api/launch/options` shows the config folders, the models and `recent`.
- [ ] **Step 3:** Screenshot the board with the form open (headless Chrome) and check the layout.
- [ ] **Step 4 (opens windows on the desktop — ask Ben before running, or leave to Ben):** start a session from the form; check that it shows a tmux control route, that `PATH` inside it has the interactive shell's entries, that jump raises the window, and that the folder dialog comes to the front. Report anything not checked.
- [ ] **Step 5:** Commit the spec and this plan with `docs: new session design and plan` if not yet committed.
