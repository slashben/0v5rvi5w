# Honest doctor, `--help` and a lighter idle service: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `doctor` says plainly when the desktop is not supported, `--help` exits 0, and the idle service spawns fewer processes and reads transcript tails with less work.

**Architecture:** Three independent changes in `packages/service`. A pure usage helper for the command line; one new check plus a symlink test in `checks.ts`, wired into `collectChecks`; a byte-level tail reader and a tmux poll rate that depends on the number of connected browser tabs. Measurements run against built copies on a spare port.

**Tech Stack:** TypeScript, Node, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-desktop-help-idle-design.md`

## Global Constraints

- Work only in the worktree `.worktrees/desktop-help-idle` (branch `fix/desktop-help-idle`). Never start, stop or rebuild anything in the main checkout, and never use port 4777.
- Tests: `npx vitest run` from the worktree root. Build: `npm run build`.
- A supported machine (GNOME on Wayland, macOS) sees no change in `doctor` output or board behaviour, except the new `ok` line for the desktop.
- No commit carries a Co-Authored-By line or any AI attribution. Use plain `git commit`.
- Commit messages and docs must not close issues (no "closes #N", "fixes #N"): the issues stay open until the release.
- Not in scope: making anything work on MATE or X11 (#50), a configurable terminal, `fs.watch`, any change to the 1 s session scan, any change to `store.touch()`.

## Review Focus

1. `XDG_CURRENT_DESKTOP` with a different case or several elements (`ubuntu:GNOME`, `gnome`, `GNOME-Classic:GNOME`): must count as GNOME. Test in Task 2.
2. A supported machine where only one of the two variables is set (GNOME, session type unset): must not be called unsupported. Test in Task 2.
3. `gnome-terminal` that cannot be resolved (broken symlink, permission): the check must not throw; it reports as today. Test in Task 2.
4. A transcript whose multi-byte character or whose line spans two read chunks: the tail must return the same items as a whole-file parse. Test in Task 4.
5. An SSE client whose `close` fires on both the request and the response: the tab count must go down by one, not two. Test in Task 5.

---

### Task 1: `--help` and `-h` (#40)

**Files:**
- Create: `packages/service/src/usage.ts`, `packages/service/src/usage.test.ts`
- Modify: `packages/service/src/cli.ts:226-237`

**Interfaces:**
- Produces: `USAGE: string` (today's usage line with ` | --help` added at the end) and `usageFor(cmd: string | undefined): { stream: 'stdout' | 'stderr'; code: 0 | 1 }`.

- [ ] **Step 1: Write the failing test**

```ts
test('--help and -h print to stdout and exit 0', () => {
  expect(usageFor('--help')).toEqual({ stream: 'stdout', code: 0 });
  expect(usageFor('-h')).toEqual({ stream: 'stdout', code: 0 });
});
test('an unknown command or none prints to stderr and exits 1', () => {
  expect(usageFor('nope')).toEqual({ stream: 'stderr', code: 1 });
  expect(usageFor(undefined)).toEqual({ stream: 'stderr', code: 1 });
});
test('the usage line names every command', () => {
  for (const w of ['serve', 'claude', 'install', 'uninstall', 'doctor', '--version', '--help']) expect(USAGE).toContain(w);
});
```

- [ ] **Step 2: Run** `npx vitest run packages/service/src/usage.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `usage.ts`**, and in `cli.ts` replace the final `else` branch: write `USAGE` to the stream `usageFor(cmd)` names and `process.exit` with its code.
- [ ] **Step 4: Run** the same test: PASS. Then `npm run build` and `node packages/service/dist/cli.js --help; echo $?`. Expected: the usage line, then `0`. `node packages/service/dist/cli.js nope >/dev/null; echo $?`. Expected: the line on stderr, then `1`.
- [ ] **Step 5: Commit** `fix(service): --help and -h print the usage and exit 0 (#40)`.

### Task 2: Desktop check and the symlinked terminal (#37, #38)

**Files:**
- Modify: `packages/service/src/checks.ts`, `packages/service/src/checks.test.ts`, `packages/service/src/doctor.ts:84-89`, `packages/service/src/doctor.test.ts`, `README.md` (the paragraph at "Start with `0v5rvi5w doctor`"), `CHANGELOG.md`

**Interfaces:**
- Produces in `checks.ts`:
  - `Probe.realpath?: (path: string) => string` (may throw); `realProbe()` sets it to `fs.realpathSync`.
  - `desktopKind(env: NodeJS.ProcessEnv): 'gnome-wayland' | 'unsupported' | 'unknown'`.
  - `checkDesktop(probe: Probe): Check`, id `desktop`.
- Rules for `desktopKind`: an empty string counts as unset. `unsupported` when `XDG_CURRENT_DESKTOP` is set and none of its `:`-separated elements equals `GNOME` (case ignored), or when `XDG_SESSION_TYPE` is set and is not `wayland` (case ignored). Else `gnome-wayland` when both are set. Else `unknown`.
- Exact copy:
  - ok: text `desktop: GNOME on Wayland`
  - unsupported: text `` desktop ${d} on ${t} is not supported (only GNOME on Wayland): Jump, "New session" and "Resume…" will not work ``, where `d` is `XDG_CURRENT_DESKTOP` or `an unknown desktop` and `t` is `XDG_SESSION_TYPE` or `an unknown session type`; fix `support for other desktops is tracked in https://github.com/slashben/0v5rvi5w/issues/50`
  - unknown: text `no desktop session here: cannot tell whether this desktop is supported`; fix `run 0v5rvi5w doctor in a terminal on the desktop`
  - symlinked terminal (status `warn`, `path` kept): text `` gnome-terminal at ${path} is ${real}, not GNOME Terminal: "New session" and "Resume…" cannot open a terminal ``; fix `install GNOME Terminal (sudo apt install gnome-terminal) and make sure it comes first on the PATH`
- `collectChecks` on Linux, in order: `node`, `desktop`, `curl`, `tmux`, then by kind: `gnome-wayland`: `window-calls`, `code`, `gnome-terminal`, `zenity`, `claude`; `unknown`: `code`, `gnome-terminal`, `zenity`, `claude`; `unsupported`: `code`, `claude`. macOS list and `serviceChecks` are not changed.

- [ ] **Step 1: Write the failing tests in `checks.test.ts`**

```ts
describe('checkDesktop', () => {
  const d = (desktop?: string, type?: string) => checkDesktop(probe('', { PATH: bin, XDG_CURRENT_DESKTOP: desktop, XDG_SESSION_TYPE: type }));
  it('GNOME on Wayland is ok, whatever the case and the other elements', () => {
    for (const name of ['GNOME', 'ubuntu:GNOME', 'gnome', 'GNOME-Classic:GNOME']) {
      expect(d(name, 'wayland')).toEqual({ id: 'desktop', status: 'ok', text: 'desktop: GNOME on Wayland' });
    }
  });
  it('another desktop is a warn that names it and points to the issue', () => {
    expect(d('MATE', 'x11')).toEqual({
      id: 'desktop', status: 'warn',
      text: 'desktop MATE on x11 is not supported (only GNOME on Wayland): Jump, "New session" and "Resume…" will not work',
      fix: 'support for other desktops is tracked in https://github.com/slashben/0v5rvi5w/issues/50',
    });
  });
  it('GNOME on X11 and a non-GNOME desktop with no session type are not supported', () => {
    expect(d('ubuntu:GNOME', 'x11').text).toContain('desktop ubuntu:GNOME on x11 is not supported');
    expect(d('MATE').text).toContain('desktop MATE on an unknown session type is not supported');
    expect(d(undefined, 'tty').text).toContain('desktop an unknown desktop on tty is not supported');
  });
  it('nothing set, or only one variable and it fits: no desktop session here', () => {
    for (const c of [d(), d('', ''), d('GNOME'), d(undefined, 'wayland')]) {
      expect(c).toEqual({
        id: 'desktop', status: 'warn', text: 'no desktop session here: cannot tell whether this desktop is supported',
        fix: 'run 0v5rvi5w doctor in a terminal on the desktop',
      });
    }
  });
});

describe('gnome-terminal that is another terminal', () => {
  const p = (realpath: (s: string) => string): Probe => ({ ...probe(), realpath });
  it('warns when it resolves to another program', () => {
    const path = exe('gnome-terminal');
    expect(checkProgram('gnome-terminal', p(() => '/usr/bin/mate-terminal'))).toEqual({
      id: 'gnome-terminal', status: 'warn', path,
      text: `gnome-terminal at ${path} is /usr/bin/mate-terminal, not GNOME Terminal: "New session" and "Resume…" cannot open a terminal`,
      fix: 'install GNOME Terminal (sudo apt install gnome-terminal) and make sure it comes first on the PATH',
    });
  });
  it('is ok for itself, for a name that starts with gnome-terminal, without a resolver, and when resolving throws', () => {
    const path = exe('gnome-terminal');
    const ok = { id: 'gnome-terminal', status: 'ok', text: `gnome-terminal at ${path}`, path };
    expect(checkProgram('gnome-terminal', p(s => s))).toEqual(ok);
    expect(checkProgram('gnome-terminal', p(() => '/usr/bin/gnome-terminal.real'))).toEqual(ok);
    expect(checkProgram('gnome-terminal', probe())).toEqual(ok);
    expect(checkProgram('gnome-terminal', p(() => { throw new Error('ELOOP'); }))).toEqual(ok);
  });
  it('other programs are never resolved', () => {
    exe('zenity');
    expect(checkProgram('zenity', p(() => '/usr/bin/other')).status).toBe('ok');
  });
});
```

- [ ] **Step 2: Run** `npx vitest run packages/service/src/checks.test.ts`. Expected: FAIL, `checkDesktop` is not exported.
- [ ] **Step 3: Implement** `desktopKind`, `checkDesktop`, `Probe.realpath` and the resolve step in `checkProgram` in `checks.ts`.
- [ ] **Step 4: Run** the same file: PASS.
- [ ] **Step 5: Write the failing tests in `doctor.test.ts`.** The shared test probe there gets `XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', XDG_SESSION_TYPE: 'wayland'` in its default env, and the expected list of 'all good prints one ok line per check' gets `'ok    desktop: GNOME on Wayland'` as its second line. New tests, using that file's helpers for the programs and the deps:

```ts
it('on another desktop: one warn, no Window Calls, gnome-terminal or zenity lines, exit 0', async () => {
  // env: XDG_CURRENT_DESKTOP 'MATE', XDG_SESSION_TYPE 'x11'; all programs present
  expect(r.exitCode).toBe(0);
  expect(r.lines[1]).toMatch(/^warn  desktop MATE on x11 is not supported/);
  expect(r.lines.join('\n')).not.toMatch(/Window Calls|gnome-terminal|zenity|GNOME desktop/);
});
it('with no desktop session: one warn, no Window Calls line, the programs are still checked', async () => {
  // env: neither variable
  expect(r.lines[1]).toMatch(/^warn  no desktop session here/);
  expect(r.lines.join('\n')).not.toMatch(/Window Calls/);
  expect(r.lines.some(l => l.includes('gnome-terminal at'))).toBe(true);
});
```

Also assert in the existing macOS test 'lists the macOS checks' that no line contains `desktop`.

- [ ] **Step 6: Run** `npx vitest run packages/service/src/doctor.test.ts`. Expected: the new tests and the 'all good' test FAIL.
- [ ] **Step 7: Wire `collectChecks`** in `doctor.ts` to the order in Interfaces.
- [ ] **Step 8: Run** `npx vitest run packages/service`. Expected: PASS (fix any other test whose probe needs the two variables by setting them, not by changing expectations of behaviour).
- [ ] **Step 9: Docs.** README, after the sentence that starts "Start with `0v5rvi5w doctor`": one sentence saying that on a desktop other than GNOME on Wayland `doctor` says so in one line and leaves out the checks that only apply to GNOME. CHANGELOG under `[Unreleased]`, new `### Fixed` section after `### Added`:
  - `` `0v5rvi5w doctor` says in one line when the desktop is not GNOME on Wayland, instead of GNOME-only advice. (#38) ``
  - `` `0v5rvi5w doctor` warns when `gnome-terminal` is a link to another terminal. (#37) ``
  - `` `0v5rvi5w --help` and `-h` print the usage and exit with code 0. (#40) ``
- [ ] **Step 10: Check on this machine:** `npm run build && node packages/service/dist/cli.js doctor | head -3`. Expected: second line `ok    desktop: GNOME on Wayland`. Then `XDG_CURRENT_DESKTOP=MATE XDG_SESSION_TYPE=x11 node packages/service/dist/cli.js doctor | head -3`. Expected: second line starts `warn  desktop MATE on x11 is not supported`. (`doctor` only reads; it may report the running service's version as different, which is expected in a worktree.)
- [ ] **Step 11: Commit** `fix(service): doctor names an unsupported desktop and a symlinked gnome-terminal (#37, #38)`.

### Task 3: Baseline measurement (#39)

**Files:**
- Create: `scripts/measure-idle.mjs` (kept in the repo so the numbers can be repeated)

**Interfaces:**
- Produces: `node scripts/measure-idle.mjs <repoRoot> [--port 4793] [--seconds 300] [--sessions 12] [--mb 40]` prints one JSON line: `{ startupPeakRssMb, idleCpuSeconds, seconds, sessions, mb }`.
- How: start the demo environment of `<repoRoot>` (`startDemo` from `<repoRoot>/scripts/demo/env.mjs`, which uses a throwaway home) on the port; refuse port 4777. Before the service reads them, or by restarting the service once after preparing them, make `sessions` transcripts of at least `mb` MB each (valid transcript lines, mixed user, assistant and tool entries, some non-ASCII text). No browser tab connects. Read the service's pid, then `VmHWM` from `/proc/<pid>/status` 10 s after start (`startupPeakRssMb`) and `utime + stime` from `/proc/<pid>/stat` at 10 s and at `10 + seconds` (`idleCpuSeconds` is the difference, using `getconf CLK_TCK`). Always stop the demo in `finally`. Linux only: exit with a clear message elsewhere.
- If `startDemo` cannot hold transcripts of this size or does not expose the pid, read `scripts/demo/env.mjs` and add the smallest option that does; keep `scripts/demo/env.test.mjs` passing.

- [ ] **Step 1: Write the script.** No unit test: it is a measuring tool; its check is Step 2.
- [ ] **Step 2: Run a short pass** `node scripts/measure-idle.mjs "$PWD" --seconds 20`. Expected: one JSON line with both numbers above 0, and no process of the demo left afterwards (`pgrep -f ovw-demo` prints nothing).
- [ ] **Step 3: Baseline.** Build the merge-base in a throwaway copy: `git worktree add --detach "$SCRATCH/base" $(git merge-base main HEAD)`, `npm ci && npm run build` there, then `node scripts/measure-idle.mjs "$SCRATCH/base"` (full 300 s). Record the JSON line in the ledger as `Baseline:`. Remove the throwaway worktree with `git worktree remove`.
- [ ] **Step 4: Commit** `chore: script that measures idle CPU and startup memory of the service (#39)`.

### Task 4: Tail reader without re-joining (#39)

**Files:**
- Modify: `packages/service/src/tail.ts`, `packages/service/src/tail.test.ts`

**Interfaces:**
- `tailItems(path: string, wanted = 30): PanelItem[]` and `MAX_TAIL_BYTES` keep their contract.
- Algorithm (the tests do not fix it): read backwards in doubling chunks as today. Work on bytes: join each new chunk with the carried bytes of the cut first line from the step before (not with everything read so far); when `start > 0`, the bytes before the first `0x0A` become the new carry; decode only the rest, split it into lines and put them in front of the lines already held. A newline byte never falls inside a multi-byte UTF-8 sequence, so a character is never decoded in halves. Call `assemble` on the held lines as today.

- [ ] **Step 1: Write the failing test**

```ts
test('a multi-byte character and a line that span two chunks give the same items as the whole file', () => {
  // Lines of ~100 KB of 'é' and '日本' text, so chunk borders (256 KB, 512 KB, …) fall inside lines and characters.
  const big = (i: number) => msg(i, `${i}:` + 'é日本'.repeat(12_000));
  fs.writeFileSync(file, Array.from({ length: 60 }, (_, i) => big(i)).join(''));
  const whole = assemble(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean));
  const got = tailItems(file, 30);
  expect(got).toEqual(whole.slice(-got.length));
  expect(got.filter(i => i.kind === 'user' || i.kind === 'assistant')).toHaveLength(30);
  expect(JSON.stringify(got)).not.toContain('�');
});
test('the bytes already read are not joined again on each step', () => {
  fs.writeFileSync(file, Array.from({ length: 4000 }, (_, i) => msg(i, 'x'.repeat(2000))).join(''));
  const concat = vi.spyOn(Buffer, 'concat');
  tailItems(file, 3000);
  const largest = Math.max(0, ...concat.mock.calls.map(([list]) => list.reduce((n, b) => n + b.length, 0)));
  expect(largest).toBeLessThan(5 * 1024 * 1024); // today the last join is the whole 8 MB
});
```

(Import `assemble` from `@0v5rvi5w/core`. If the first test already passes on today's code, keep it as the guard; the second must fail first.)

- [ ] **Step 2: Run** `npx vitest run packages/service/src/tail.test.ts`. Expected: 'the bytes already read are not joined again' FAILS.
- [ ] **Step 3: Implement** the algorithm in `tail.ts`.
- [ ] **Step 4: Run** the same file: all tests PASS, the existing five unchanged.
- [ ] **Step 5: Commit** `perf(service): the transcript tail decodes each chunk once (#39)`.

### Task 5: tmux poll depends on connected tabs (#39)

**Files:**
- Modify: `packages/service/src/tick.ts`, `packages/service/src/tick.test.ts`, `packages/service/src/http.ts` (`ServerDeps`, `sse`), `packages/service/src/http.test.ts`, `packages/service/src/cli.ts:87-93,133`

**Interfaces:**
- Produces in `tick.ts`: `panesDue(n: number, tabs: number): boolean`: with `tabs > 0`, true when `n % 2 === 0`; otherwise true when `n % 10 === 0`.
- Produces in `http.ts`: `ServerDeps.onTabs?: (count: number) => void`, called with the new number of open `/api/events` connections each time one opens or closes. Each connection is counted down once, however many of `close`/`error` fire.
- `cli.ts`: keeps `let tabs = 0`; the tick uses `panesDue(n, tabs)`; `onTabs` stores the count and, when it goes from 0 to 1, runs `panes.refresh().then(() => store.touch())` at once.

- [ ] **Step 1: Write the failing tests**

```ts
// tick.test.ts
test('panes are due every 2 steps with a tab open and every 10 without', () => {
  const due = (tabs: number) => Array.from({ length: 20 }, (_, i) => i + 1).filter(n => panesDue(n, tabs));
  expect(due(1)).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  expect(due(3)).toEqual(due(1));
  expect(due(0)).toEqual([10, 20]);
});
```

```ts
// http.test.ts, with that file's own server helper
test('onTabs reports each /api/events connection once when it opens and once when it closes', async () => {
  // start the server with onTabs: c => counts.push(c); open two event streams, destroy both, wait for the closes
  expect(counts).toEqual([1, 2, 1, 0]);
});
```

- [ ] **Step 2: Run** `npx vitest run packages/service/src/tick.test.ts packages/service/src/http.test.ts`. Expected: both new tests FAIL.
- [ ] **Step 3: Implement** `panesDue`, the counting in `sse`, and the wiring in `cli.ts`.
- [ ] **Step 4: Run** `npx vitest run`. Expected: the whole suite passes.
- [ ] **Step 5: Commit** `perf(service): tmux is polled every 10 s while no browser tab is connected (#39)`.

### Task 6: Measure again and record (#39)

**Files:**
- Modify: `CHANGELOG.md`

- [ ] **Step 1:** `npm run build`, then `node scripts/measure-idle.mjs "$PWD"` (full 300 s, same options as the baseline). Record the JSON line in the ledger as `After:`.
- [ ] **Step 2: CHANGELOG**, new `### Changed` section between `### Added` and `### Fixed`, with the measured numbers filled in from the two runs. If a number did not improve, say what was measured without claiming a gain:
  - `The idle service starts fewer processes: tmux is asked every 10 s, not every 2 s, while no browser tab is open. (#39)`
  - `Reading the end of long transcripts takes less work at startup. (#39)`
- [ ] **Step 3:** Write the draft of the comment for #39 to the ledger (not to GitHub): the two JSON lines, what changed, that `store.touch()` already publishes only on a change, and that the 1 s session scan is unchanged. Ben reads it before anything is posted.
- [ ] **Step 4: Run** `npx vitest run` and `npm run build`: both pass.
- [ ] **Step 5: Commit** `docs: changelog for the idle service changes (#39)`.
