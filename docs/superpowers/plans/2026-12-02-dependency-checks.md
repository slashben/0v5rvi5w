# Dependency Checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** tmux is looked up on each use, `install` and a new `0v5rvi5w doctor` report every dependency with a fix, the panel says when tmux is missing, and the minimum tmux and Node versions are tested and stated.

**Architecture:** A resolver function replaces the tmux path string that `serve()` hands out today. One checks module produces `Check` results for `install`, `doctor` and a new `GET /api/health` endpoint; `doctor` compares its shell results with the service's. The service puts a `controlHint` on each session view so the panel can explain a missing prompt box.

**Tech Stack:** TypeScript, Node, vitest, Preact (panel), bash + Docker (version scripts).

**Spec:** `docs/superpowers/specs/2026-12-02-dependency-checks-design.md`

## Global Constraints

- Work only in the worktree `.worktrees/dependency-checks` (branch `feat/dependency-checks`).
- Nothing in tests or scripts starts or restarts the real service, installs the real extension, or writes to the real home folder. Every test uses temp folders and injected runners.
- `doctor` only reads: it never writes files, restarts the service or changes settings.
- `install` exits non-zero only for the errors it does today; check lines never change its exit status.
- Missing optional programs (tmux, Window Calls, `code`, `gnome-terminal`, `zenity`) are `warn`, never `fail`.
- Output lines are plain text with no colour.
- The unit keeps an absolute `node`, an absolute `cli.js` and `Environment="OVERVIEW_TMUX=<path>"` when tmux is found. No new environment variable.
- Commits: author `Ben Hirschberg <hisu00@gmail.com>` (pass `-c user.name=... -c user.email=...`); no Co-Authored-By, no AI attribution, no session link.
- Tests: `npx vitest run <file>` per step; `npx vitest run` for the whole suite (wait for machine load to drop before a full run; two known tests are flaky under load).

## Review Focus

Each line has a test in the named task.

1. `OVERVIEW_TMUX` points at a file that is gone, a folder, or a non-executable file: the resolver falls through to the PATH search (Task 1).
2. `tmux -V` prints something unusual (`tmux 3.2a`, `tmux next-3.5`, `tmux master`, empty): the check never throws; an unreadable version is `ok` with the raw text (Task 2).
3. Hooks are present but point at another home's hook scripts: `hooks:<dir>` is `fail` (Task 2).
4. Something else answers on the service port (non-JSON or wrong shape from `/api/health`), or the request hangs: `doctor` prints a fail line within about two seconds and does not crash (Task 4).
5. tmux disappears while the service runs (uninstalled): pane listing empties, no session keeps the tmux route, nothing throws in the refresh loop (Task 1).

---

### Task 1: tmux resolver, used on each call

**Files:**
- Create: `packages/service/src/tmuxpath.ts`, `packages/service/src/tmuxpath.test.ts`
- Modify: `packages/service/src/tmux.ts` (`TmuxPanes` constructor), `packages/service/src/control.ts` (`ControlDeps.tmuxPath`), `packages/service/src/launch.ts` (`realLaunchDeps`), `packages/service/src/cli.ts` (`serve`, `wrapClaude`), and the tests of those files

**Interfaces:**
- Produces:
  - `export type TmuxResolver = () => string | undefined`
  - `export function resolveTmux(env: NodeJS.ProcessEnv = process.env): string | undefined` in `tmuxpath.ts`. Order: `env.OVERVIEW_TMUX` when it is an executable regular file; else `findOnPath('tmux', env.PATH)`; else `undefined`.
  - `new TmuxPanes(tmux: TmuxResolver, run?)`, `ControlDeps.tmuxPath: TmuxResolver`, `realLaunchDeps(tmux: TmuxResolver)`.

- [ ] **Step 1: Write failing resolver tests** in `tmuxpath.test.ts`, using a temp folder with fake executables:
  - `uses OVERVIEW_TMUX while that file exists`: env `{ OVERVIEW_TMUX: <tmp>/pinned/tmux, PATH: <tmp>/bin }`, both exist → the pinned path.
  - `searches PATH when OVERVIEW_TMUX is unset` → `<tmp>/bin/tmux`.
  - `falls through to PATH when OVERVIEW_TMUX is gone, is a folder, or is not executable` (three cases) → `<tmp>/bin/tmux`.
  - `returns undefined when nothing is found`.
  - `picks up a tmux created after the first call`: first call `undefined`, create `<tmp>/bin/tmux`, second call returns it.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/tmuxpath.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `resolveTmux`.** Reuse `findOnPath` from `wrap.ts`.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Write failing tests for the callers:**
  - `tmux.test.ts`: `refresh with no tmux clears panes and runs nothing` (resolver returns `undefined`; the `run` spy has no calls; `paneForTty` returns `undefined`). `refresh resolves tmux each time`: resolver returns `/a/tmux` then `/b/tmux`; the two `list-panes` calls use `/a/tmux` then `/b/tmux`.
  - `control.test.ts`: `typistFor returns undefined when tmux has gone since the last refresh` (a pane is known, resolver now returns `undefined`). `typistFor types with the tmux resolved at call time`.
  - `launch.test.ts` (or where `realLaunchDeps` is tested; add a small test if none): `tmuxSessions rejects when tmux is not found`.
- [ ] **Step 6: Run those files.** Expected: FAIL (type errors or wrong calls).
- [ ] **Step 7: Thread the resolver** through `TmuxPanes`, `Control` and `realLaunchDeps`; update existing tests that pass a string to pass `() => '<that string>'`. In `cli.ts`, `serve()` passes `() => resolveTmux()` everywhere it passed `tmuxPath`, and `wrapClaude()` calls `resolveTmux()` in place of `findOnPath('tmux')`. `tmuxTypist` keeps taking a string.
- [ ] **Step 8: Run** `npx vitest run packages/service` and `npm run build`. Expected: PASS, build clean.
- [ ] **Step 9: Commit** `feat: look tmux up on each use (#20)`.

### Task 2: the checks module

**Files:**
- Create: `packages/service/src/minimums.ts`, `packages/service/src/checks.ts`, `packages/service/src/checks.test.ts`
- Modify: `packages/service/src/install/install.ts` (export `planSettings`, `paths`, `WINDOW_CALLS`, `type Exec` if not exported)

**Interfaces:**
- Consumes: `resolveTmux` (Task 1), `Layout` from `locate.ts`, `planSettings`, `paths`, `addHooks`.
- Produces, in `minimums.ts`: `export const MIN_NODE_MAJOR = 20; export const MIN_TMUX: [number, number] = [3, 2];` (Task 7 may change both).
- Produces, in `checks.ts`:

```ts
export interface Check { id: string; status: 'ok' | 'warn' | 'fail'; text: string; fix?: string; path?: string }
export interface Probe { env: NodeJS.ProcessEnv; nodeVersion: string; exec: Exec }
export const realProbe = (): Probe   // process.env, process.versions.node, real exec with a 5 s timeout
export function checkNode(nodeVersion: string): Check                       // id 'node'
export async function checkTmux(probe: Probe): Promise<Check>               // id 'tmux', sets path when found
export function checkProgram(id: 'code' | 'gnome-terminal' | 'zenity', probe: Probe): Check
export async function checkWindowCalls(probe: Probe): Promise<Check>        // id 'window-calls'
export function checkHooks(config: Config, home: string): Check[]           // ids 'hooks:<dir>'
export function checkCommand(layout: Layout, env: NodeJS.ProcessEnv): Check | undefined  // id 'command'
export async function serviceChecks(probe: Probe): Promise<Check[]>         // tmux, gnome-terminal, zenity, in that order
export function formatCheck(c: Check): string
```

- `formatCheck`: `ok    <text>`, `warn  <text>`, `FAIL  <text>` (label padded to 6 columns), followed by `. Fix: <fix>` when `fix` is set.

- [ ] **Step 1: Write failing tests** in `checks.test.ts` (fake `exec`, temp folders with fake executables on a temp PATH):
  - `checkNode`: `'20.11.0'` → ok, text `Node 20.11.0 (needs 20 or newer)`; `'18.19.1'` → fail with a fix that says to install Node 20 or newer (numbers come from `MIN_NODE_MAJOR`, so assert with the constant).
  - `checkTmux` found and new enough: exec returns `tmux 3.4` → ok, text `tmux 3.4 at <path>`, `path` set.
  - `checkTmux` versions: `tmux 3.2a` → ok; `tmux 2.6` → warn, text names `2.6` and the minimum `3.2`; `tmux next-3.5` → ok; `tmux master`, empty output, and exec throwing → ok with text `tmux at <path> (version unknown)`.
  - `checkTmux` missing → warn, text `tmux not found: sessions in a plain terminal get no prompt box`, fix `sudo apt install tmux`.
  - `checkProgram`: found → ok `<id> at <path>`; missing → warn with these texts and fix `sudo apt install <id>` for `gnome-terminal` and `zenity`: `code not found: the VS Code extension cannot be installed` (no apt fix; fix text `install VS Code and make sure "code" is on the PATH`), `gnome-terminal not found: "New session" and "Resume…" cannot open a terminal`, `zenity not found: "New session" cannot ask for a folder`.
  - `checkWindowCalls`: exec stdout `  State: ACTIVE\n` → ok `Window Calls extension is active`; other output or a throw → warn `Window Calls extension is not active: jumping to terminal windows will not work`.
  - `checkHooks`: a folder whose `settings.json` equals `addHooks({}, paths(home).hook, paths(home).ask)` → ok `hooks in <dir>`; a folder with no settings file, with settings but no hooks, or with hooks pointing at another home's scripts → fail, fix `0v5rvi5w install`; invalid JSON → fail, fix `repair <file>, then run 0v5rvi5w install`; a configured folder that does not exist → no entry.
  - `checkCommand`: `layout.packaged === false` → `undefined`; packaged and `0v5rvi5w` on PATH → ok; packaged with root `<p>/lib/node_modules/0v5rvi5w` and not on PATH → warn, fix `add this line to your shell profile: export PATH="<p>/bin:$PATH"`.
  - `serviceChecks` returns ids `['tmux', 'gnome-terminal', 'zenity']`.
  - `formatCheck`: `{status:'fail', text:'x', fix:'y'}` → `FAIL  x. Fix: y`; `{status:'ok', text:'x'}` → `ok    x`.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/checks.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `checkHooks` is ok exactly when `addHooks(settings, hook, ask)` deep-equals the settings already on disk (install would change nothing). The tmux version is the first `<digits>.<digits>` in the `-V` output.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: dependency checks module (#20)`.

### Task 3: the service reports its view on `/api/health`

**Files:**
- Modify: `packages/service/src/http.ts`, `packages/service/src/http.test.ts`, `packages/service/src/cli.ts`
- Modify: `packages/service/src/checks.ts` (add the `Health` type)

**Interfaces:**
- Consumes: `serviceChecks`, `realProbe`, `Check`.
- Produces: `export interface Health { version: string; node: string; checks: Check[] }` in `checks.ts`; `ServerDeps.health?: () => Promise<Health>`; `GET /api/health` → 200 JSON `Health`.

- [ ] **Step 1: Write failing tests** in `http.test.ts`: `GET /api/health returns the health object as JSON` (deps.health returns a fixed object; expect status 200, `content-type` JSON, body equal); `GET /api/health is 404 without a health dep`; `health is computed on each request` (a counter in the dep goes up on the second GET).
- [ ] **Step 2: Run** `npx vitest run packages/service/src/http.test.ts -t health`. Expected: FAIL (404 for the first test).
- [ ] **Step 3: Implement the route** next to the other `/api/` GET routes, and wire `health: async () => ({ version: layout.version, node: process.versions.node, checks: await serviceChecks(realProbe()) })` in `serve()`.
- [ ] **Step 4: Run** `npx vitest run packages/service/src/http.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: /api/health reports the service's dependency view (#20)`.

### Task 4: `0v5rvi5w doctor`

**Files:**
- Create: `packages/service/src/doctor.ts`, `packages/service/src/doctor.test.ts`
- Modify: `packages/service/src/cli.ts` (command and usage line)

**Interfaces:**
- Consumes: everything Task 2 produces, `Health`.
- Produces:

```ts
export type HealthResult = Health | 'down' | 'no-health' | 'bad-answer'
export interface DoctorDeps {
  config: Config; layout: Layout; home: string; probe: Probe;
  fetchHealth: () => Promise<HealthResult>;
  sleep?: (ms: number) => Promise<void>;
}
/** Every check line, in spec order. skipInstalled leaves out hooks and service (dry run). serviceWaitMs retries a 'down' service. */
export async function collectChecks(deps: DoctorDeps, opts?: { skipInstalled?: boolean; serviceWaitMs?: number }): Promise<Check[]>
export async function runDoctor(deps: DoctorDeps): Promise<{ lines: string[]; exitCode: 0 | 1 }>
export function realFetchHealth(port: number): () => Promise<HealthResult>
```

- Order of checks: `node`, `tmux`, `window-calls`, `code`, `gnome-terminal`, `zenity`, `hooks:<dir>…`, `command` (when not `undefined`), `service`, then any comparison lines.
- `service` check: `Health` → ok `service is running on port <port>`; `'down'` → fail `service is not running on port <port>`, fix `0v5rvi5w install, or see: systemctl --user status 0v5rvi5w`; `'no-health'` → fail `the running service is older than this command`, fix `0v5rvi5w install`; `'bad-answer'` → fail `something else is answering on port <port>`.
- Comparison lines, only when the result is a `Health`:
  - `health.version !== layout.version` → fail `the running service is version <a>, this command is <b>`, fix `0v5rvi5w install`.
  - tmux: shell ok/warn-with-path and service not found → fail `tmux: the service cannot find it (its PATH differs from this shell)`, fix `0v5rvi5w install`.
  - tmux: both found, different `path` → warn `tmux: the service uses <service path>, this shell finds <shell path>`, fix `0v5rvi5w install`.
  - `gnome-terminal` / `zenity`: shell ok, service not ok → fail `<id>: the service cannot find it; <folder of the shell's path> is not on the service's PATH`, fix `install <id> system-wide (sudo apt install <id>)`.
- `realFetchHealth`: GET `http://127.0.0.1:<port>/api/health` with a 2000 ms timeout. Connection refused or timeout → `'down'`; 404 → `'no-health'`; any other status, non-JSON, or JSON without a `checks` array → `'bad-answer'`.

- [ ] **Step 1: Write failing tests** in `doctor.test.ts` with a fake probe and fake `fetchHealth`:
  - `all good prints one ok line per check and exits 0`; assert the id order above through the line texts.
  - `a missing optional program is a warn and still exits 0` (no tmux in shell and none in service view; no comparison line is added).
  - `service down is a fail and exits 1`.
  - `an older service without /api/health is a fail`.
  - `something else on the port is a fail` (`'bad-answer'`).
  - `shell finds tmux, service does not: extra FAIL line` with the exact text above, exit 1.
  - `different tmux paths: extra warn line naming both`, exit 0.
  - `service cannot find zenity: FAIL names the folder`.
  - `version mismatch is a fail`.
  - `collectChecks with skipInstalled has no hooks or service lines`.
  - `collectChecks retries a down service until serviceWaitMs`: `fetchHealth` returns `'down'` twice then a `Health`, fake `sleep`; result is ok. With `serviceWaitMs` 0 it is called once.
  - `realFetchHealth` against a local `http.createServer` on port 0: JSON health → the object; 404 → `'no-health'`; body `hello` → `'bad-answer'`; a server that never answers → `'down'` within 3 s; a closed port → `'down'`.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/doctor.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `collectChecks`, `runDoctor` (lines via `formatCheck`; exit 1 when any check is `fail`) and `realFetchHealth`. Retry interval 250 ms.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Wire the command** in `cli.ts`: `doctor` prints each line with `console.log` and exits with `exitCode`; the usage line becomes `usage: 0v5rvi5w serve | claude [args…] | install [--dry-run] | uninstall [--dry-run] | doctor | --version`.
- [ ] **Step 6: Run** `npm run build`. Expected: clean. Do not run `doctor` against the real service here; the container script in Task 7 runs it for real.
- [ ] **Step 7: Commit** `feat: 0v5rvi5w doctor (#20)`.

### Task 5: `install` ends with the check lines

**Files:**
- Modify: `packages/service/src/install/install.ts`, `packages/service/src/install/install.test.ts`, `packages/service/src/cli.ts` (`manage`)

**Interfaces:**
- Consumes: `collectChecks`, `formatCheck`, `DoctorDeps`, `resolveTmux`.
- Produces: `InstallOpts.report?: (dryRun: boolean) => Promise<Check[]>`. Default: `collectChecks({ config, layout, home, probe: realProbe(), fetchHealth: realFetchHealth(config.port) }, { skipInstalled: dryRun, serviceWaitMs: dryRun ? 0 : 5000 })`.

- [ ] **Step 1: Write failing tests** in `install.test.ts` (every existing and new call passes a stub `report`, so no test probes the real machine):
  - `ends with one formatted line per check`: `report` returns `[{id:'tmux',status:'warn',text:'tmux not found: …',fix:'sudo apt install tmux'}, {id:'service',status:'fail',text:'service is not running on port 4999'}]`; the last two actions equal `formatCheck` of each.
  - `a fail line does not make install throw`.
  - `report is called with dryRun true in a dry run`.
  - `no longer prints the ad hoc tmux and GNOME lines`: no action starts with `tmux found at`, `tmux not found:` or `GNOME extension`, and `exec` is never called with `gnome-extensions`.
  - `still writes OVERVIEW_TMUX into the unit when tmux is found` (existing assertion kept) and `writes no OVERVIEW_TMUX line when tmuxPath is null`.
  - Update the existing tests that assert `tmux found at /opt/tmux`, the GNOME lines, and `toHaveLength(7)` to the new output.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/install/install.test.ts`. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.** Replace the tmux line and the Window Calls block with the report loop. The unit's tmux path comes from `opts.tmuxPath`, or `resolveTmux()` when it is `undefined`.
- [ ] **Step 4: Run** `npx vitest run packages/service`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: install reports every dependency with a fix (#20)`.

### Task 6: the panel says when tmux is missing

**Files:**
- Modify: `packages/core/src/ask.ts` (next to `ControlRoute`), `packages/service/src/control.ts`, `packages/service/src/store.ts`, `packages/service/src/cli.ts`, `packages/web/src/PromptBox.tsx` (or `Panel.tsx`, wherever the prompt box is hidden for `control === 'none'`), and their tests

**Interfaces:**
- Produces:
  - `export type ControlHint = 'tmux-missing'` in core.
  - `Control.hintOf(entry: RegistryEntry): ControlHint | undefined`: `'tmux-missing'` when `routeOf(entry) === 'none'`, `entry.kind !== 'bg'`, no ancestor process is named `code`, and the tmux resolver returns `undefined`. `ControlDeps` gains `comm: (pid: number) => string | undefined`.
  - `SessionView.controlHint?: ControlHint`; store dep `controlHint?: (entry: RegistryEntry) => ControlHint | undefined`.

- [ ] **Step 1: Write failing service tests:**
  - `control.test.ts`: `hintOf is tmux-missing for a plain-terminal session when tmux is not found`; `undefined when tmux is found`; `undefined for a bg session`; `undefined for a session under VS Code` (an ancestor's comm is `code`); `undefined when the session has a route`.
  - `store.test.ts`: `a view carries controlHint from the dep`, and `the hint goes away on the next refresh once the dep stops returning it` (the change must reach subscribers like any other view change).
- [ ] **Step 2: Run** those two files. Expected: FAIL.
- [ ] **Step 3: Implement** `hintOf`, the store field, and the wiring in `serve()` (`controlHint: e => control?.hintOf(e)`).
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Write failing web tests** (in the test file of the component that owns the prompt area): `shows the tmux message when control is none and controlHint is tmux-missing`, asserting the text `tmux is not installed, so this session cannot be typed into from here. Install it (sudo apt install tmux) and start the session again.`; `shows no tmux message when control is none without the hint`; `shows no tmux message when control is tmux`.
- [ ] **Step 6: Run** that web test file. Expected: FAIL.
- [ ] **Step 7: Implement** the message with the existing `dim` text style; `sudo apt install tmux` in a `<code>` element. Nothing else in the panel changes.
- [ ] **Step 8: Run** `npx vitest run packages/web packages/core packages/service` and `npm run build`. Expected: PASS, build clean.
- [ ] **Step 9: Commit** `feat: panel says when tmux is not installed (#20)`.

### Task 7: test and state the minimum versions

**Files:**
- Create: `packages/service/src/tmux.real.test.ts`, `scripts/versions-check.sh`
- Modify: `packages/service/src/minimums.ts`, `scripts/pack-lib.mjs` and `scripts/pack-lib.test.mjs` (`engines.node`), `scripts/container-check.sh` (add a `doctor` step), `docs/superpowers/specs/2026-12-02-dependency-checks-design.md` (a "Results" paragraph under "Minimum versions")

**Interfaces:**
- Consumes: `TmuxPanes`, `tmuxTypist`, `planWrap`, `resolveTmux`, `MIN_NODE_MAJOR`, `MIN_TMUX`.

- [ ] **Step 1: Write `tmux.real.test.ts`**, wrapped in `describe.skipIf(process.env.OVERVIEW_REAL_TMUX !== '1')` so it never runs on a developer machine by accident. With the real tmux from `resolveTmux()`:
  - `the wrapper's setup command starts a session`: run `planWrap(...)`'s `setup` command for real with `claude` replaced by a stand-in on PATH (a script that copies stdin to a file); `tmux has-session` succeeds.
  - `TmuxPanes.refresh finds the pane by its tty`.
  - `tmuxTypist.prompt delivers the text and Enter`: the stand-in's file contains `hello from the panel` within 5 s.
  - `tmuxTypist.interrupt sends Escape` (the file contains byte `0x1b`).
  - Kill the test's tmux sessions in `afterAll`.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/tmux.real.test.ts`. Expected: all skipped, 0 failed.
- [ ] **Step 3: Write `scripts/versions-check.sh <ubuntu tag> <node tag>`** in the style of `container-check.sh` (touches nothing on the host). It builds a throwaway image from `ubuntu:<tag>` with `apt-get install -y tmux` and Node copied from `node:<node tag>` (`COPY --from=node:<tag> /usr/local /usr/local`), mounts the repo read-only, copies it to a temp folder inside the container (without `.worktrees` and `.git`), prints `tmux -V` and `node --version`, then runs `OVERVIEW_REAL_TMUX=1 npx vitest run packages/service/src/tmux.real.test.ts` followed by `npx vitest run`. It ends with `versions check passed: tmux <v>, node <v>`.
- [ ] **Step 4: Add to `container-check.sh`**, after the service answers: run `0v5rvi5w doctor`, print its output indented, and fail unless it contains `service is running on port 4777` and a line starting `ok    hooks in`. Its exit status is not asserted (no tmux in that image is only a warn, but keep the script robust to it).
- [ ] **Step 5: Run the matrix** (Docker; each run takes a few minutes): `scripts/versions-check.sh 22.04 20`, `scripts/versions-check.sh 24.04 20`, `scripts/versions-check.sh 24.04 18`, then `npm run pack && scripts/container-check.sh 18 && scripts/container-check.sh 20`. Expected: each prints its `passed` line. A failure is a finding: fix it if the fix is small; otherwise raise the minimum and say why.
- [ ] **Step 6: Set the stated minimums** from the results. If Node 18 passed everywhere: `MIN_NODE_MAJOR = 18` and `engines.node` `>=18` in `pack-lib.mjs` and its test; otherwise leave 20. `MIN_TMUX` is the oldest tmux that passed (target `[3, 2]`). Add the "Results" paragraph to the spec: the versions run, what passed, the stated minimums.
- [ ] **Step 7: Run** `npx vitest run` and `npm run pack:check`. Expected: PASS.
- [ ] **Step 8: Commit** `test: real tmux and Node version checks; state the minimums (#20)`.
