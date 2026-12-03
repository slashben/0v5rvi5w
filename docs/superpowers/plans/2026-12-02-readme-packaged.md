# README for the Packaged Install Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rewrite the README for someone who installs the tarball, and replace the screenshot with an animated GIF recorded from a scripted demo board.

**Architecture:** A hand-run script in `scripts/demo/` starts the built service on a spare port inside a temporary home with a private tmux server, runs stand-in agents in tmux panes that send hook events through the project's own hook scripts, drives headless Chrome through the real page with `puppeteer-core`, and turns the frames into a GIF with `ffmpeg`. The README is then rewritten section by section against the source on the branch.

**Tech Stack:** Node ESM scripts (`.mjs`), vitest, tmux, `puppeteer-core` with the installed `google-chrome`, `ffmpeg`, Docker for one check.

**Spec:** `docs/superpowers/specs/2026-12-02-readme-packaged-design.md`

## Global Constraints

- Ben's install is not started, restarted, upgraded or written to. Port 4777 is his. The demo uses port 4787 and refuses to start if that port is taken.
- The demo sets `HOME`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `TMUX_TMPDIR` to folders under one temporary directory, unsets `TMUX`, and sets `OVERVIEW_CLAUDE` to a stub. No path outside that directory is written except `docs/images/demo.gif`.
- No change to product behaviour (`packages/*/src`). A bug found on the way is filed, not fixed.
- Invented names only in the GIF. Nothing in a frame may show the real user name, `/home/<that user>`, `/tmp/`, a real workspace or a real session name.
- README wording: plain, direct English, short sentences, no em dashes.
- macOS wording, as Ben gave it: support is partial and full support is coming (#16).
- Stated minimums: Node 18, tmux 3.2. Install URL: `https://github.com/slashben/0v5rvi5w/releases/download/v0.1.0/0v5rvi5w-0.1.0.tgz`.
- GIF: `docs/images/demo.gif`, about 1200 px wide, 15 to 20 seconds, looping, under 3 MB.
- Commits use plain `git commit` with no AI attribution lines. Nothing is pushed before the scan in Task 6 and Ben's go-ahead.
- Never chain a commit after a check whose output has not been read.

## Review Focus

1. The demo run when port 4787 is busy or `dist/cli.js` is missing: it must stop with one clear line and leave nothing running. (Task 2 test.)
2. The demo failing halfway: the service, the tmux server and the temporary directory must still be removed. (Task 2 test.)
3. A README command that does not match the CLI (`0v5rvi5w` usage line, doctor messages, unit path): checked in Task 5 by grep against source, listed in the commit message.
4. The sudo install: root owns the package, the user runs `0v5rvi5w install`. Checked in Task 4 in a container.
5. A frame showing a private name through a path the page abbreviates differently than expected (panel folder path, tooltip, Workspaces label). Checked in Task 3 by reading the frames.

---

### Task 1: Demo data builders

**Files:**
- Create: `scripts/demo/lib.mjs`
- Test: `scripts/demo/lib.test.mjs`

**Interfaces:**
- Produces:
  - `registryEntry({ pid, procStart, sessionId, cwd, name }) → object` with `kind: 'interactive'`, `status: 'idle'`, `statusUpdatedAt: <ms>`; the shape `scanRegistry` accepts.
  - `transcriptPath(configDir, cwd, sessionId) → string`: `<configDir>/projects/<cwd with every non-alphanumeric character as '-'>/<sessionId>.jsonl`.
  - `userLine(text, at) → string`, `assistantLine({ text?, tools?: [{ id, name, input }], model }, at) → string`, `toolResultLine(toolUseId, content, at) → string`: one JSON line each, in the shape `packages/core/src/transcript.ts` parses. Each call gets a fresh `uuid`.
  - `hookPayload(event, { sessionId, cwd, transcriptPath }, extra = {}) → object` with `session_id`, `hook_event_name`, `cwd`, `transcript_path` and the extra fields.
  - `SESSIONS`: five entries `{ key, name, folder, model, start }` where `folder` is relative to the demo home (`demo/webshop`, `demo/webshop`, `demo/billing-api`, `demo/docs-site`, `demo/mobile-app`) and `start` is one of `'idle' | 'working' | 'blocked' | 'finished'`.
  - `STEPS[key]`: for each session, an array of `{ wait?: ms, onPrompt?: true, hook?, transcript?, ask? }` steps (see Task 2 for how they run).

- [ ] **Step 1: Write the failing tests**

```js
import { expect, test } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble } from '../../packages/core/src/transcript.ts';
import { scanRegistry } from '../../packages/service/src/registry.ts';
import { registryEntry, transcriptPath, userLine, assistantLine, toolResultLine, hookPayload, SESSIONS, STEPS } from './lib.mjs';

test('a registry entry is one the service accepts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-'));
  mkdirSync(join(dir, 'sessions'));
  writeFileSync(join(dir, 'sessions', '42.json'), JSON.stringify(registryEntry({ pid: 42, procStart: '7', sessionId: 's1', cwd: '/h/demo/webshop', name: 'checkout' })));
  expect(scanRegistry([dir], () => '7')).toMatchObject([{ pid: 42, sessionId: 's1', name: 'checkout', cwd: '/h/demo/webshop', kind: 'interactive' }]);
});
test('transcript lines parse into a prompt, text, a tool and its result', () => {
  const items = assemble([
    userLine('Add a discount field', 1000),
    assistantLine({ text: 'On it', tools: [{ id: 't1', name: 'Bash', input: { command: 'npm test' } }], model: 'claude-sonnet-5-5' }, 2000),
    toolResultLine('t1', '12 passed', 3000)]);
  expect(items.map(i => i.kind)).toEqual(['user', 'assistant', 'tool']);
  expect(items[1].model).toBe('claude-sonnet-5-5');
  expect(items[2].tool).toMatchObject({ name: 'Bash', result: '12 passed' });
});
test('transcriptPath is under projects and ends with the session id', () =>
  expect(transcriptPath('/c', '/h/demo/web.shop', 's1')).toBe('/c/projects/-h-demo-web-shop/s1.jsonl'));
test('hookPayload carries what the service requires', () =>
  expect(hookPayload('Stop', { sessionId: 's1', cwd: '/w', transcriptPath: '/t' }, { last_assistant_message: 'Done' }))
    .toEqual({ session_id: 's1', hook_event_name: 'Stop', cwd: '/w', transcript_path: '/t', last_assistant_message: 'Done' }));
test('the scenario names only invented folders and every session has steps', () => {
  expect(SESSIONS).toHaveLength(5);
  for (const s of SESSIONS) { expect(s.folder).toMatch(/^demo\//); expect(Array.isArray(STEPS[s.key])).toBe(true); }
  expect(SESSIONS.filter(s => STEPS[s.key].some(st => st.onPrompt))).toHaveLength(1);
  expect(JSON.stringify([SESSIONS, STEPS])).not.toMatch(/ben|\/home\/|\/tmp\//i);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run scripts/demo/lib.test.mjs`
Expected: FAIL, `lib.mjs` not found. If vitest does not pick up `scripts/**/*.test.mjs`, check how `scripts/pack-lib.test.mjs` is included and follow it.

- [ ] **Step 3: Implement `scripts/demo/lib.mjs`**

The scenario: the session with `onPrompt` starts `idle`. After the prompt its steps are: `UserPromptSubmit`; a user line; assistant text with a `Read` tool, `PreToolUse`/`PostToolUse`, result; an `Edit` tool the same way; a `Bash` tool (`npm test`) whose step is `ask: true` (a permission request through `ask.sh`); after the answer, `PostToolUse` and result; final assistant text; `Stop` with `last_assistant_message`. Pauses of 600 to 1500 ms between steps. One other session starts `working` and stops by itself about 9 s in; one starts `blocked` on a permission; one starts `finished`; one stays `working`.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run scripts/demo/lib.test.mjs`
Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add scripts/demo/lib.mjs scripts/demo/lib.test.mjs
git commit -m "demo: data builders for a scripted board (#22)"
```

### Task 2: The demo environment and the stand-in agent

**Files:**
- Create: `scripts/demo/env.mjs`, `scripts/demo/standin.mjs`, `scripts/demo/run.mjs`
- Test: `scripts/demo/env.test.mjs`

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces:
  - `startDemo({ repoRoot, port = 4787, log }) → Promise<{ url, root, stop(): Promise<void> }>`. Creates the temporary root with `home/`, `home/.claude/`, `config/0v5rvi5w/config.json` (`{ port, configDirs: ['~/.claude'] }`), `state/`, `tmux/`, `bin/claude` (a stub that prints nothing and exits 0), and `hooks/hook.sh`, `hooks/ask.sh` rendered from `packages/service/assets/` with `__PORT__` replaced. Starts `node packages/service/dist/cli.js serve` with the environment from Global Constraints, waits for `GET /api/health` to answer, starts one tmux session per entry of `SESSIONS` on the private server running `node scripts/demo/standin.mjs <key>` in `home/<folder>`, and waits until the board lists five sessions in their start states.
  - `stop()` kills the stand-ins' tmux server, the service, and removes the root. It is also run on any failure inside `startDemo` and on SIGINT.
  - Throws `demo: port 4787 is in use` or `demo: packages/service/dist/cli.js is missing, run npm run build first` before creating anything.
  - `standin.mjs <key>`: reads its environment (`DEMO_HOOKS`, `DEMO_CONFIG_DIR`), writes its registry file (`<config dir>/sessions/<pid>.json`, `procStart` read from `/proc/self/stat` with `liveProcStart`'s rule) and transcript, sends `SessionStart`, plays the steps for its start state, and for the `onPrompt` session reads lines from stdin in raw mode until Enter and then plays the rest. A `hook` step pipes the payload to `hook.sh`; an `ask` step pipes a `PermissionRequest` payload to `ask.sh` and waits for it to return. It never exits by itself.
  - `run.mjs`: `node scripts/demo/run.mjs --serve` starts the demo, prints the URL and waits for Ctrl-C (for looking at it in a browser). Without a flag it records (Task 3).

- [ ] **Step 1: Write the failing tests** in `scripts/demo/env.test.mjs`

```js
// Skipped where tmux or the built service is missing, like the real-tmux tests in packages/service.
test('refuses a busy port and creates nothing', async () => { /* listen on a free port p; await expect(startDemo({ repoRoot, port: p })).rejects.toThrow(`demo: port ${p} is in use`) */ });
test('says when the build is missing', async () => { /* repoRoot = an empty temp dir; rejects.toThrow('run npm run build first') */ });
test('starts five sessions in their start states, takes a prompt, and removes everything on stop', async () => {
  // startDemo on a free port; read the board from the service (the same data the page gets);
  // expect names and states to match SESSIONS; send a prompt to the onPrompt session through the service's
  // prompt route (the route the panel uses); expect that session to reach 'working' within 5 s;
  // then stop(): the root no longer exists, the port is free, `tmux -S <socket> ls` fails.
}, 30000);
test('a failure during start still removes everything', async () => { /* startDemo with an injected failing step (option `failAfter: 'service'`); root gone, port free */ });
```

Write the bodies in full; the comments above fix what each asserts. Read `packages/service/src/http.ts` for the board and prompt routes and use them as the page does (no `Origin` header is needed for GET; for the prompt route send what `packages/web/src/api.ts` sends).

- [ ] **Step 2: Run to verify they fail**

Run: `npm run build && npx vitest run scripts/demo/env.test.mjs`
Expected: FAIL, `env.mjs` not found.

- [ ] **Step 3: Implement `env.mjs`, `standin.mjs`, `run.mjs`**

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run scripts/demo/`
Expected: all passed. Then check Ben's side is untouched: `systemctl --user show 0v5rvi5w -p ActiveEnterTimestamp` is the same before and after, and `tmux ls` (default server) lists no new session.

- [ ] **Step 5: Look at it**

Run: `node scripts/demo/run.mjs --serve`, open the printed URL with headless Chrome once (`google-chrome --headless --screenshot=<scratchpad>/board.png --window-size=1280,760 <url>`) and read the picture: five boxes, invented names, folders shown without a home or temporary path. Fix the scenario or the home layout until that holds.

- [ ] **Step 6: Commit**

```bash
git add scripts/demo
git commit -m "demo: an isolated service with stand-in agents in tmux (#22)"
```

### Task 3: Record the GIF

**Files:**
- Create: `scripts/demo/record.mjs`
- Modify: `scripts/demo/run.mjs`, `package.json` (dev dependency `puppeteer-core`, script `"demo": "node scripts/demo/run.mjs"`), `package-lock.json`
- Create: `docs/images/demo.gif`
- Test: `scripts/demo/record.test.mjs`

**Interfaces:**
- Consumes: `startDemo` from Task 2; the page's selectors: `.box` with `.name`, `.column`, `.panel`, `.promptbox textarea`, `.ask-actions button.primary`.
- Produces:
  - `gifArgs({ framesDir, fps, width, out }) → string[]`: the `ffmpeg` arguments (two-pass palette: `palettegen` then `paletteuse`, `-loop 0`).
  - `record({ url, out, chrome = 'google-chrome' }) → Promise<void>`: viewport 1280×760, device scale 1; captures a PNG frame at a fixed rate (start with 8 fps) into a frames folder under the demo root while it acts:
    1. hold 1.5 s on the board;
    2. click the box of the `onPrompt` session; hold 1 s;
    3. type the prompt into the prompt box at about 40 ms a key; press Enter;
    4. wait for the `Allow` button; hold 1 s; click it;
    5. click an empty part of the board to close the panel;
    6. wait until that box is in the Waiting column; hold 1.5 s;
    7. click the box; wait until it is in the Idle column; hold 1.5 s.
    A visible pointer is drawn by the page script (a small circle following `mousemove`), since headless frames show no cursor.

- [ ] **Step 1: Write the failing test**

```js
test('ffmpeg arguments make a looping GIF of the requested width from the frames', () => {
  const a = gifArgs({ framesDir: '/f', fps: 8, width: 1200, out: '/o/demo.gif' });
  expect(a.join(' ')).toContain('-framerate 8');
  expect(a.join(' ')).toContain('/f/%05d.png');
  expect(a.join(' ')).toMatch(/scale=1200:-1/);
  expect(a.join(' ')).toMatch(/palettegen.*paletteuse/);
  expect(a.slice(-3)).toEqual(['-loop', '0', '/o/demo.gif']);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run scripts/demo/record.test.mjs`
Expected: FAIL, `record.mjs` not found.

- [ ] **Step 3: Add the dependency and implement**

Run: `npm install --save-dev puppeteer-core` (root). Check `git diff --stat package-lock.json` shows only additions for it and its dependencies, and that `node scripts/pack-check.mjs` still passes later (the tarball must not contain it).

- [ ] **Step 4: Run to verify the test passes**

Run: `npx vitest run scripts/demo/`
Expected: all passed.

- [ ] **Step 5: Record and inspect**

Run: `npm run demo`
Expected: `docs/images/demo.gif` written; the script prints its size and duration.
Then:
- `ffprobe` the GIF: width about 1200, duration 15 to 20 s; file under 3 MB (`stat -c %s`). If over, lower fps or colours, not the content.
- Extract one frame per second into the scratchpad and read every one: no private name or path (Review Focus 5), nothing broken, each storyboard step visible.
- Check Ben's side again as in Task 2 Step 4.

- [ ] **Step 6: Commit**

```bash
git add scripts/demo package.json package-lock.json docs/images/demo.gif
git commit -m "demo: record the board as an animated GIF (#22)"
```

### Task 4: Two facts the README needs

**Files:**
- Create: `scripts/sudo-install-check.sh`
- Modify: `docs/superpowers/specs/2026-12-02-readme-packaged-design.md` (a short Results section)

**Interfaces:**
- Produces: the Claude Code version string for "What works", and a yes or no on the sudo form, both written in the spec's Results section for Task 5 to read.

- [ ] **Step 1: The Claude Code version from the VM**

Run, from the main checkout's `scripts/desktop-vm` (the Vagrant state lives there, not in the worktree): `vagrant resume`, `vagrant ssh -c 'claude --version'`, `vagrant suspend`.
Expected: a version line. If the VM does not resume within five minutes, suspend or leave it as found, and record 2.1.334 with the reason. Do not rebuild the VM.

- [ ] **Step 2: Write the sudo check**

`scripts/sudo-install-check.sh <node-tag>`: builds the tarball path argument like `container-check.sh` does, then in a `node:<tag>` container: as root, `npm install -g /tarball.tgz` (default prefix); then as user `node`, with a seeded `~/.claude/settings.json`: `0v5rvi5w --version`, `0v5rvi5w install --dry-run` (must change nothing), `0v5rvi5w install`, and assert the hook scripts exist under the user's home, the settings file has the hooks, the unit file (if written) points at the root-owned package path, and no file under the global package folder was written by the user step. Follow `container-check.sh` for how the missing systemd is handled.

- [ ] **Step 3: Run it**

Run: `node scripts/pack.mjs && scripts/sudo-install-check.sh 20`
Expected: exit 0. If it fails for a reason in the product, do not fix the product: record the failure, file an issue after Ben's go-ahead, and the README names the prefix form only.

- [ ] **Step 4: Record both results and commit**

```bash
git add scripts/sudo-install-check.sh docs/superpowers/specs/2026-12-02-readme-packaged-design.md
git commit -m "test: a root-installed package set up by a user; facts for the README (#22)"
```

### Task 5: Rewrite the README

**Files:**
- Modify: `README.md`
- Delete: `docs/images/dashboard.png`

**Interfaces:**
- Consumes: `docs/images/demo.gif` (Task 3); the Results of Task 4; the "For the README (#22)" notes and the leftovers list in `docs/superpowers/specs/2026-12-02-clean-machine-ci-design.md`.

- [ ] **Step 1: Write the new top of the README** in the spec's order: title and one paragraph, the GIF, What works, Requirements, Install (prefix form first, sudo form only if Task 4 passed), Check it works, Upgrade, Uninstall. Content as the spec's Part 1 says. For "what is lost without tmux", read `packages/service/src/control.ts`, `quit.ts`, `connect.ts` and `launch.ts` and list only what the code shows.

- [ ] **Step 2: Correct the rest**: replace every `node /path/to/0v5rvi5w/packages/service/dist/cli.js` with `0v5rvi5w`; remove the `npm link` note and the upgrade line in "Control from the panel"; add the folder-open rule to the jump text and Troubleshooting; lead Troubleshooting with `0v5rvi5w doctor`; move the build steps, `npm run pack`, the check scripts and `npm run demo` under Development, last.

- [ ] **Step 3: Verify every claim**

Run each and read the output:
- `grep -n "packages/service/dist\|npm link\|dashboard.png\|—" README.md` → no match.
- For every backticked command, path, environment name and quoted message in the new sections, `grep` it in `packages/service/src`, `packages/service/assets` or `scripts` and confirm it exists as written. List in the commit message any that needed correcting.
- `node packages/service/dist/cli.js` with no arguments: the usage line names every subcommand the README uses.
- Open the Window Calls link once (WebFetch) and confirm it is the extension with the id `window-calls@domandoman.xyz`.
- Render check: `grep -c "^## " README.md` matches the planned sections, and every `](#…)` anchor has its heading.
- Go through the nine boxes of issue #22 and note where each is answered.

- [ ] **Step 4: Run the suite and the pack check**

Run: `npx vitest run` and `npm run build && node scripts/pack.mjs && node scripts/pack-check.mjs`
Expected: all tests pass; pack check passes (the tarball ships the new README and no demo file).

- [ ] **Step 5: Commit**

```bash
git rm -q docs/images/dashboard.png
git add README.md
git commit -m "docs: README for the packaged install, with an animated demo (#22)"
```

### Task 6: Scan and hand over

- [ ] **Step 1:** `git diff origin/main...HEAD` scanned for the work address, the real home folder, real workspace and session names; read every match. Extract the GIF's frames once more from the committed file and read them.
- [ ] **Step 2:** Final whole-branch review by a fresh reviewer, as the execution skill says; fix Important findings in one pass.
- [ ] **Step 3:** Use superpowers:finishing-a-development-branch. Pushing and opening the pull request need Ben's go-ahead.
