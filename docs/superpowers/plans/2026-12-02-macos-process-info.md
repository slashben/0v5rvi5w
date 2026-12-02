# Process Information on macOS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On macOS the service reads process facts from a once-a-second `ps` snapshot instead of `/proc`, so `0v5rvi5w serve` shows the running sessions; Linux keeps its code and behaviour.

**Architecture:** A `ProcInfo` interface (`procinfo.ts`) with two implementations chosen in `cli.ts` from `process.platform`: the existing `/proc` functions wrapped as they are, and a new `PsTable` (`psinfo.ts`) that holds a snapshot of all processes. The one-second tick moves into `tick.ts` and waits for the snapshot before doing its work.

**Tech Stack:** TypeScript, Node `child_process`, vitest. One test file: `npx vitest run <path>`; whole suite: `npm test`; type check: `npm run build`. Run everything from the repo root of the worktree.

**Spec:** `docs/superpowers/specs/2026-12-02-macos-process-info-design.md`

## Global Constraints

- Branch `feat/macos-process-info`, based on `fix/macos-baseline`. Commits: `git commit -s`, conventional style with `(#16)`, no `Co-Authored-By` lines and no AI attribution of any kind. No push, no merge.
- No new dependencies and no compiled helper.
- Linux behaviour does not change: `proctree.ts` and the `/proc` code in `registry.ts` keep their bodies; their tests keep their assertions.
- Processes are spawned with argument arrays, never through a shell.
- `ps` command, verbatim: `/bin/ps` with `-axo`, `pid=,ppid=,stat=,tty=,lstart=,comm=` (snapshot) or `-o`, the same columns, `-p`, `<pid>` (one process). Environment: the service's own plus `TZ=UTC` and `LC_ALL=C`.
- Limits: snapshot timeout 5000 ms, single lookup timeout 1000 ms, output limit 8 MiB, snapshot trusted for 10 000 ms after it was taken.
- Tests use captured text and fake runners with generic names (`/w/proj`, `workspace-alpha`); none starts sessions, terminals or tmux. Tests that touch the real system are gated per platform with `test.skipIf`.
- Platform choice: `darwin` gets `PsTable`; every other value gets the Linux implementation.

## Review Focus

1. **The service runs with a local time zone or locale.** Start times must still equal the registry's UTC strings. Pinned in Task 2 (real-system test compares `startOf` with this process's own start time in UTC).
2. **A hook arrives with a bad `ppid`** (`0`, negative, not an integer, huge). No `ps` may be spawned for it and the lookup answers "unknown". Pinned in Task 2.
3. **Day of month below 10.** The registry writes `Dec  2`, a reader may join with one space. Sessions must still match. Pinned in Task 1 (`sameStart`) and Task 4 (scan).
4. **A zombie or renamed process row** (`comm` such as `(node)`, or empty after the date). The line is parsed or skipped; the snapshot is not rejected for it. Pinned in Task 2.
5. **`ps` hangs.** The tick must not pile up refreshes, and after 10 s the board empties instead of showing ended sessions. Pinned in Task 2 (age) and Task 3 (skip).

---

### Task 1: `ProcInfo`, the Linux implementation and `sameStart`

**Files:**
- Create: `packages/service/src/procinfo.ts`, `packages/service/src/procinfo.test.ts`
- Modify: `packages/service/src/proctree.test.ts`, `packages/service/src/registry.test.ts` (platform gates only)

**Interfaces:**
- Produces:
  ```ts
  export interface ProcInfo {
    startOf(pid: number): string | undefined;
    ancestors(pid: number): number[];
    comm(pid: number): string | undefined;
    ttyOf(pid: number): string | undefined;
    exeOf(pid: number): string | undefined;
    refresh(): Promise<void>;
  }
  /** Equal after trimming and collapsing runs of whitespace to one space; false when either side is undefined. */
  export function sameStart(a: string | undefined, b: string | undefined): boolean;
  export function linuxExeOf(pid: number): string | undefined;   // readlink /proc/<pid>/exe, ' (deleted)' suffix removed
  export function linuxProcInfo(): ProcInfo;
  ```
  Every member of a `ProcInfo` must work when detached from its object (`const { ancestors } = info`).

- [ ] **Step 1: Write the failing tests** in `procinfo.test.ts`:
  - `sameStart('Wed Dec  2 06:27:35 2026', 'Wed Dec 2 06:27:35 2026 ')` is `true`; `sameStart('45816083', '45816083')` is `true`; `sameStart('45816083', '45816084')` is `false`; `sameStart(undefined, 'x')` and `sameStart('x', undefined)` are `false`.
  - `linuxProcInfo()`: `await refresh()` resolves; its `ancestors`, `comm`, `ttyOf` and `startOf` are the same functions as `proctree.ts`'s `ancestors`, `comm`, `ttyOf` and `registry.ts`'s `procStartOf` (`toBe`); `exeOf(2 ** 22 + 12345)` is `undefined`.
  - Linux only (`test.skipIf(process.platform !== 'linux')`): `linuxExeOf(process.pid)` equals `process.execPath` after `realpathSync` on both.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/procinfo.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `procinfo.ts`** with the signatures above. `linuxExeOf` is the `readlinkSync` line now in `commands.ts:110`, returning `undefined` on error (it is removed from `commands.ts` in Task 4).
- [ ] **Step 4: Gate the real `/proc` tests.** Change `test(` to `test.skipIf(process.platform !== 'linux')(` for: `proctree.test.ts` "ancestors of this process…", "comm of this process…" and any test there that calls the real `ttyOf`; `registry.test.ts` "procStartOf reads /proc". Assertions stay as they are.
- [ ] **Step 5: Run** `npx vitest run packages/service/src/procinfo.test.ts packages/service/src/proctree.test.ts packages/service/src/registry.test.ts`. Expected on macOS: PASS, with the gated tests skipped.
- [ ] **Step 6: Commit** `feat(service): ProcInfo interface with the /proc implementation (#16)`.

### Task 2: `PsTable`, the macOS snapshot

**Files:**
- Create: `packages/service/src/psinfo.ts`, `packages/service/src/psinfo.test.ts`

**Interfaces:**
- Consumes: `ProcInfo` from Task 1.
- Produces:
  ```ts
  export const PS_COLUMNS = 'pid=,ppid=,stat=,tty=,lstart=,comm=';
  export const SNAPSHOT_TIMEOUT_MS = 5000, LOOKUP_TIMEOUT_MS = 1000, MAX_PS_OUTPUT = 8 * 1024 * 1024, MAX_SNAPSHOT_AGE_MS = 10_000;
  export interface PsRow { pid: number; ppid: number; stat: string; tty: string; lstart: string; comm: string }
  /** One line of ps output; undefined when it does not fit. `lstart` is the five date fields joined by single spaces; `comm` is the rest of the line, trimmed, as printed. */
  export function parsePsLine(line: string): PsRow | undefined;
  export interface PsRunners {
    all(): Promise<string>;                 // the snapshot command's stdout; rejects on error or timeout
    one(pid: number): string | undefined;   // the single-process command's stdout, synchronous; undefined on any failure
    now(): number;
    log(message: string): void;
    exists(path: string): boolean;
  }
  export function realPsRunners(): PsRunners;
  export class PsTable implements ProcInfo { constructor(runners?: PsRunners); }
  ```

**Behaviour to implement (from the spec, sections "The macOS snapshot" and "Freshness"):**
- `refresh()` never rejects. Success means at least one line parsed: the table is replaced, the taken-at time set, the remembered-missing set cleared. Otherwise the previous table stays, and `log` is called once for a run of failures (again only after a success in between).
- While no snapshot exists, or the last one is older than `MAX_SNAPSHOT_AGE_MS`, every lookup answers `undefined` / `[]` and `one` is not called.
- `startOf(pid)`: the row's `lstart`; `undefined` when the row is missing or when `stat` starts with `T` and `tty` is `??`. Never calls `one`.
- `comm(pid)`: after the last `/`, without one leading `-`. `ttyOf(pid)`: `/dev/` + tty, `undefined` for `??`. `exeOf(pid)`: the row's raw `comm` when it starts with `/` and `exists` says so, else `undefined`.
- `ancestors(pid)`: same stops as `proctree.ts` (parent `<= 1`, missing process, a pid already in the chain, 64 entries).
- A pid missing from a trusted table, asked for through `comm`, `ttyOf`, `exeOf` or the walk in `ancestors`: if it is not a positive safe integer, answer unknown without calling `one`; otherwise call `one(pid)` once, add the parsed row, or remember the pid as missing until the next successful snapshot.

- [ ] **Step 1: Write the failing tests** in `psinfo.test.ts`. Fixture (keep the column spacing; these are real `ps` shapes with generic values):

  ```ts
  const SNAPSHOT = [
    '    1     0 Ss   ??       Tue Dec  1 05:00:00 2026     /sbin/launchd',
    '  600     1 S    ??       Tue Dec  1 05:10:00 2026     /Applications/Visual Studio Code.app/Contents/MacOS/Code',
    '  700     1 S    ??       Wed Dec  2 06:00:00 2026     /Applications/Term App.app/Contents/MacOS/term',
    '  710   700 S    ttys001  Wed Dec  2 06:26:11 2026     -/bin/zsh',
    '  720   710 S+   ttys001  Wed Dec  2 06:27:35 2026     claude',
    '  730   720 Z    ??       Wed Dec  2 06:30:00 2026     (node)',
    '  800     1 T    ??       Wed Dec  2 06:40:00 2026     claude',
    '  810     1 T    ttys004  Mon Nov 30 11:00:00 2026     claude',
    '  900   901 S    ??       Wed Dec  2 07:00:00 2026     loop-a',
    '  901   900 S    ??       Wed Dec  2 07:00:00 2026     loop-b',
    'garbage line',
    '  950     1 S    ??       Wed Dec  2 07:10:00 2026     ',
  ].join('\n');
  ```

  Tests, with a fake `PsRunners` that records calls to `one` and whose `now` is settable:
  - `parsePsLine`: row 600 gives `{ pid: 600, ppid: 1, stat: 'S', tty: '??', lstart: 'Tue Dec 1 05:10:00 2026', comm: '/Applications/Visual Studio Code.app/Contents/MacOS/Code' }`; `'garbage line'` and `''` give `undefined`; row 950 (empty `comm`) gives `undefined`; row 730 parses with `comm: '(node)'`.
  - After `refresh()`: `startOf(720)` is `'Wed Dec 2 06:27:35 2026'`; `startOf(800)` is `undefined` (stopped, no terminal); `startOf(810)` is `'Mon Nov 30 11:00:00 2026'` (stopped, has a terminal); `startOf(12345)` is `undefined` and `one` was not called.
  - `comm(600)` is `'Code'`, `comm(710)` is `'zsh'`, `comm(720)` is `'claude'`; `ttyOf(720)` is `'/dev/ttys001'`, `ttyOf(600)` is `undefined`.
  - `ancestors(720)` is `[710, 700]`; `ancestors(900)` is `[901]` (loop stops); `ancestors(1)` is `[]`.
  - `exeOf(600)` is the full path when `exists` returns `true` and `undefined` when it returns `false`; `exeOf(720)` is `undefined`.
  - Miss: `one` returns `'  990   720 S    ??       Wed Dec  2 08:00:00 2026     /bin/sh'` for 990. `ancestors(990)` is `[720, 710, 700]`, `comm(990)` is `'sh'`, and `one` was called once in total. For a pid where `one` returns `undefined`: `comm(991)` twice calls `one` once; after another `refresh()` it is called again.
  - Bad pids (Review Focus 2): `comm`, `ttyOf` and `ancestors` for `0`, `-5`, `1.5`, `NaN` and `2 ** 60` answer `undefined` / `[]` and `one` is never called.
  - Failure: a second `refresh()` whose `all` rejects keeps answers from the first and calls `log` once; a third failing one does not log again; after a success and a new failure it logs again. A snapshot of only `'garbage line'` counts as a failure.
  - Age (Review Focus 5): with `now` moved 10 001 ms past the last good snapshot, `startOf(720)` is `undefined`, `ancestors(720)` is `[]`, and `one` is not called. Before any `refresh()`, the same.
  - macOS only (`test.skipIf(process.platform !== 'darwin')`), with `realPsRunners()` (Review Focus 1): after `refresh()`, `Date.parse(startOf(process.pid) + ' UTC')` is within 5000 ms of `Date.now() - process.uptime() * 1000`; `ancestors(process.pid).length` is above 0; `comm(process.pid)` is a non-empty string without `/`; `comm` of a pid started after the snapshot (spawn `/bin/sleep 5`, kill it afterwards) is `'sleep'`.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/psinfo.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `psinfo.ts`.** `realPsRunners`: `all` uses `execFile` (async) and `one` uses `execFileSync` with `stdio: ['ignore', 'pipe', 'ignore']`, both with the command, environment and limits from Global Constraints; `log` is `console.error`; `exists` is `existsSync`.
- [ ] **Step 4: Run** the same file. Expected: PASS (the macOS-only test runs here).
- [ ] **Step 5: Commit** `feat(service): process information from a ps snapshot on macOS (#16)`.

### Task 3: The tick

**Files:**
- Create: `packages/service/src/tick.ts`, `packages/service/src/tick.test.ts`

**Interfaces:**
- Produces:
  ```ts
  /**
   * One step of the service's 1 s timer: awaits `refresh`, then calls `work(n)`, where n counts the steps
   * that reached `work`, from 1. A call made while a step is still running does nothing.
   * A rejected `refresh` or a throwing `work` goes to `onError`; `work` still runs after a rejected `refresh`.
   */
  export function makeTick(refresh: () => Promise<void>, work: (n: number) => void, onError: (err: unknown) => void): () => Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests**: two steps in a row call `work` with `1` then `2`; while `refresh` is pending, a second call does not call `refresh` again and `work` runs once when it resolves, and the following call gets `2`; a rejecting `refresh` calls `onError` and still calls `work`; a throwing `work` calls `onError` and the next step still runs.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/tick.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `makeTick`.**
- [ ] **Step 4: Run** the same file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(service): tick step that waits for the process snapshot (#16)`.

### Task 4: Use it everywhere

**Files:**
- Modify: `packages/service/src/procinfo.ts` (factory), `packages/service/src/registry.ts`, `packages/service/src/quit.ts`, `packages/service/src/commands.ts`, `packages/service/src/cli.ts`
- Test: `packages/service/src/procinfo.test.ts`, `packages/service/src/registry.test.ts`, `packages/service/src/quit.test.ts`, `packages/service/src/commands.test.ts`

**Interfaces:**
- Consumes: `ProcInfo`, `sameStart`, `linuxExeOf`, `linuxProcInfo` (Task 1); `PsTable` (Task 2); `makeTick` (Task 3).
- Produces:
  ```ts
  // procinfo.ts
  export function createProcInfo(platform: NodeJS.Platform = process.platform): ProcInfo;
  // commands.ts (third parameter is new)
  export function claudePathFor(pid: number, pathEnv?: string, exeOf?: (pid: number) => string | undefined): string;
  ```

- [ ] **Step 1: Write the failing tests.**
  - `procinfo.test.ts`: `createProcInfo('darwin')` is a `PsTable`; `createProcInfo('linux')` and `createProcInfo('freebsd')` have `ancestors` equal (`toBe`) to `proctree.ts`'s.
  - `registry.test.ts` (Review Focus 3): a registry file with `pid: 720`, `pidDomain: 'darwin'`, `procStart: 'Wed Dec  2 06:27:35 2026'` is returned by `scanRegistry([dir], () => 'Wed Dec 2 06:27:35 2026')`, with `procStart` kept as written in the file; it is dropped when the function returns `'Wed Dec 2 06:27:36 2026'`. The existing tests with digit strings stay green unchanged.
  - `quit.test.ts`: `processAlive(() => 'Wed Dec 2 06:27:35 2026')(720, 'Wed Dec  2 06:27:35 2026')` is `true`; with a different second it is `false`; `processAlive(() => undefined)(720, undefined)` is `false`.
  - `commands.test.ts`: with `OVERVIEW_CLAUDE` unset, `claudePathFor(1, '', () => '/opt/x/claude')` is `'/opt/x/claude'`; `claudePathFor(1, '', () => undefined)` is `'claude'`.
- [ ] **Step 2: Run** those four files. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `createProcInfo`: `darwin` → `new PsTable()`, anything else → `linuxProcInfo()`.
  - `registry.ts`, `scanRegistry`: the start-time check becomes `j.procStart !== undefined && !sameStart(String(j.procStart), live)`. Fix the `ProcStartFn` comment ("clock ticks" is Linux only).
  - `quit.ts`, `processAlive`: compare with `sameStart`.
  - `commands.ts`, `claudePathFor`: the `/proc` read is replaced by `exeOf(pid)` with default `linuxExeOf`; `OVERVIEW_CLAUDE` first and the PATH fallback last, as today. Remove the now unused `readlinkSync` import.
  - `cli.ts`, `serve()`: create `const proc = createProcInfo()` and `await proc.refresh()` before the first `store.refresh()`. Replace every use of `ancestors`, `comm`, `ttyOf` (from `proctree.js`) and `procStartOf` with `proc`'s: the store's `scan` (`scanRegistry(config.configDirs, proc.startOf)`), `Control`, `markFocusedSeen`, `makeJump`, the quitter's `processAlive(proc.startOf)`. Pass `ancestors: proc.ancestors`, `comm: proc.comm` and `claudePath: pid => claudePathFor(pid, process.env.PATH, proc.exeOf)` to `createServer`. Replace the `setInterval` body with `makeTick(() => proc.refresh(), n => { …the current body, with the tmux pane refresh on even n… }, err => console.error('refresh failed:', err))`. Remove the imports from `proctree.js` and of `procStartOf`.
- [ ] **Step 4: Run** `npm test` and `npm run build`. Expected on macOS: 0 failed (12 skipped for tmux, plus the Linux-only tests); build passes.
- [ ] **Step 5: Try it by hand on macOS** (no install): `node packages/service/dist/cli.js serve`, then `curl -s -m 2 http://127.0.0.1:4777/api/events | head -c 2000`. Expected: the state lists the Claude Code sessions running on the machine (at least the one doing this work). Stop the service with Ctrl+C. If port 4777 is taken, report that instead of changing the port. Record what was seen in the commit body.
- [ ] **Step 6: Commit** `feat(service): choose process information by platform at startup (#16)`.

### Task 5: Notes

**Files:**
- Modify: `README.md` (section "How it works": one sentence that process facts come from `/proc` on Linux and from a `ps` snapshot, refreshed every second, on macOS). No other README change; the macOS install section belongs to later work.

- [ ] **Step 1: Edit the README** as above.
- [ ] **Step 2: Run** `npm test`. Expected: unchanged from Task 4.
- [ ] **Step 3: Commit** `docs: process information on macOS (#16)`.

## Not in this plan

- A Linux run of the suite: this machine is macOS. The branch needs `npm test` on Linux before merge.
- The workspace files outside the repo (`issues.md`, the baseline note in the workspace `CLAUDE.md`): updated by whoever runs the plan, after Task 4.
