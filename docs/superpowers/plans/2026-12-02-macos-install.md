# macOS install, uninstall and doctor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `install`, `uninstall` and `doctor` work on macOS (launchd agent, fixed PATH, `code` fallback, macOS check list) with no change on Linux.

**Architecture:** The platform is a value passed in (`Probe.platform`, `InstallOpts.platform`), never read deep in the code. The service-manager commands move behind a `ServiceManager` interface with a systemd and a launchd implementation. Checks pick their list and fix texts by platform.

**Tech Stack:** TypeScript, vitest, `launchctl`, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-02-macos-install-design.md`

## Global Constraints

- Linux output and files do not change. A `Probe` without `platform` and existing tests mean Linux.
- No shell; `launchctl` and `code` get argument arrays.
- No test loads a real agent, probes the real machine's `/Applications`, or uses the real home.
- Installer rules: existing hooks kept, backup, safe to run twice; a missing optional program never fails install.
- Label `io.github.slashben.0v5rvi5w`; plist `~/Library/LaunchAgents/<label>.plist`; log `~/Library/Logs/0v5rvi5w.log`.
- Agent PATH: `<home>/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/opt/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`.
- Commits: `git commit -s`, conventional, `(#16)`, no attribution lines.
- Test command with worktrees present: `npx vitest run --exclude '.worktrees/**'`.

## Review Focus

1. Home or install path containing `&`, `<`, `>` or spaces: the plist must stay valid XML with the exact path (Task 2 test).
2. `install` run while the agent is loaded: `bootstrap` must come only after the old one is gone (Task 2 test: wait loop).
3. `install` run when no agent is loaded: no warning line for the failing `bootout` (Task 2 test).
4. `launchctl print` never failing (agent refuses to stop): the wait ends after 5 s and install continues (Task 2 test).
5. `doctor` on macOS with VS Code installed but `code` not on PATH: the `code` line is ok and names the app's copy (Task 1 test).

---

### Task 1: Checks and doctor by platform

**Files:** Modify `packages/service/src/checks.ts`, `doctor.ts`; tests in `checks.test.ts`, `doctor.test.ts`.

**Interfaces (produces):**
- `Probe.platform?: NodeJS.Platform` (`realProbe()` sets `process.platform`).
- `tmuxFix(platform?: NodeJS.Platform): string` → `'brew install tmux'` for `darwin`, else `'sudo apt install tmux'`.
- `findCode(env: NodeJS.ProcessEnv, home: string, platform?: NodeJS.Platform, appDirs?: string[]): string | undefined` — PATH first; on `darwin` then `<dir>/Visual Studio Code.app/Contents/Resources/app/bin/code` for each of `appDirs` (default `['/Applications', '<home>/Applications']`), executable files only.
- `checkCode(probe: Probe, home: string, appDirs?: string[]): Check` — id `code`; Linux text and fix exactly as `checkProgram('code')` today; darwin fix `install VS Code`.
- `checkDesktop(): Check` — `{ id: 'desktop', status: 'warn', text: 'jump, New session and the folder picker are not available on macOS yet' }`.
- `serviceChecks(probe)` → on darwin `[tmux]` only.
- `collectChecks`: darwin order `node, curl, tmux, code, desktop`, then hooks, hook-scripts, command, service as today. `DoctorDeps` gains optional `appDirs`.
- Service down on darwin: fix `0v5rvi5w install, or see ~/Library/Logs/0v5rvi5w.log`.
- curl missing on darwin: fix `curl is part of macOS: check that /usr/bin is on the PATH`.

- [ ] Write failing tests: `tmuxFix`; `checkTmux` darwin fix; `findCode` (PATH wins; darwin falls back to a fake app dir; Linux ignores app dirs; non-executable ignored); `checkCode` both platforms; `serviceChecks` darwin ids `['tmux']`; `collectChecks` darwin ids start `['node','curl','tmux','code','desktop']` and contain no `window-calls`, `gnome-terminal`, `zenity`, and never call `gnome-extensions`; darwin service-down fix text; Linux lists unchanged.
- [ ] Run: `npx vitest run packages/service/src/checks.test.ts packages/service/src/doctor.test.ts --exclude '.worktrees/**'`. Expected: new tests FAIL.
- [ ] Implement.
- [ ] Run the same command. Expected: PASS.
- [ ] Commit `feat(service): macOS check list and fix texts in doctor (#16)`.

### Task 2: Service manager with launchd, wired into install and uninstall

**Files:** Create `packages/service/src/install/servicemanager.ts` (+ `.test.ts`); modify `install/plan.ts` (`paths` gains `plist`, `log`; export `LAUNCHD_LABEL`), `install/install.ts`, `install/install.test.ts`.

**Interfaces:**
- Consumes: `findCode` from Task 1.
- Produces:
  ```ts
  interface ServiceSpec { node: string; cliJs: string; tmux?: string }
  interface ManagerDeps { home: string; exec: Exec; uid: number; dry: boolean; emit: (line: string) => void; sleep?: (ms: number) => Promise<void> }
  interface ServiceManager { install(spec: ServiceSpec): Promise<void>; uninstall(): Promise<void> }
  createServiceManager(platform: NodeJS.Platform, deps: ManagerDeps): ServiceManager
  launchdPlist(spec: ServiceSpec, home: string): string
  agentPath(home: string): string
  ```
- `InstallOpts` gains `platform?`, `uid?`, `codePath?: string` (the `code` to run; default on darwin `findCode(process.env, home, 'darwin') ?? 'code'`, on Linux always `'code'`), `sleep?`.
- systemd manager: the lines, file and commands `install()`/`uninstall()` emit and run today, byte for byte.
- launchd install: emit `${would}write <plist>, then launchctl bootout, enable and bootstrap io.github.slashben.0v5rvi5w`; when not dry: write plist (0644, atomic); `launchctl bootout gui/<uid>/<label>` (failure silent); poll `launchctl print gui/<uid>/<label>` every 100 ms until it fails, at most 5 s; `launchctl enable gui/<uid>/<label>`; `launchctl bootstrap gui/<uid> <plist>` (failures of the last two are `warning:` lines in today's format).
- launchd uninstall: `launchctl bootout gui/<uid>/<label>` through the same emit-and-warn form as today's `attempt`, then emit and remove the plist.
- Plist keys: `Label`, `ProgramArguments` [node, cliJs, `serve`], `RunAtLoad` true, `KeepAlive` `{SuccessfulExit: false}`, `EnvironmentVariables` (`PATH`, and `OVERVIEW_TMUX` when given), `StandardOutPath` = `StandardErrorPath` = log. Values XML-escaped.

- [ ] Pin the helper in `install.test.ts` to `platform: 'linux'`; run the file. Expected: PASS (nothing else changed).
- [ ] Write failing tests in `servicemanager.test.ts`: plist content for a plain spec; no `OVERVIEW_TMUX` key without tmux; a home `/w/a&b <c>` escaped and `plutil -lint` passes when `plutil` exists (skip otherwise); launchd call order `bootout, print…, enable, bootstrap`; `print` succeeding twice then failing gives two sleeps; `print` always succeeding stops after 5 s of injected sleep and still bootstraps; failing `bootout` emits no warning; failing `bootstrap` emits a warning; dry run writes and runs nothing; uninstall removes the plist. In `install.test.ts`: darwin install writes only the plist, hook scripts and settings under the temp home (no systemd file), runs `<codePath> --install-extension`, runs no `systemctl`; twice gives identical files; darwin uninstall reverses it.
- [ ] Run `npx vitest run packages/service/src/install --exclude '.worktrees/**'`. Expected: new tests FAIL.
- [ ] Implement; move the systemd code.
- [ ] Run the same command, then `npm run build`. Expected: PASS, build clean.
- [ ] Commit `feat(service): install and uninstall the service as a launchd agent on macOS (#16)`.

### Task 3: tmux fix text in the panel

**Files:** `packages/service/src/store.ts` (view gains `controlFix?: string`, `StoreDeps.controlFix?: (hint: ControlHint) => string | undefined`), `cli.ts` (passes `() => tmuxFix(process.platform)`), `packages/web/src/PromptBox.tsx` and the web view type; tests beside each.

- [ ] Failing tests: store view carries `controlFix` only together with `controlHint`; PromptBox shows `brew install tmux` when `controlFix` says so and `sudo apt install tmux` when the field is absent (older service).
- [ ] Run those test files. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit `feat(web): the tmux hint names the fix for the service's platform (#16)`.

### Task 4: README

- [ ] README: requirements and install notes for macOS (launchd agent, log file, fixed PATH, `code` fallback, what is not available yet, stop a hand-started `serve` first), uninstall, troubleshooting (`launchctl print gui/$(id -u)/io.github.slashben.0v5rvi5w`, the log).
- [ ] Run `npx vitest run --exclude '.worktrees/**'` and `npm run build`. Expected: PASS.
- [ ] Commit `docs: install and troubleshooting on macOS (#16)`.
