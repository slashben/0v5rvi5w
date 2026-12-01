# Quit Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Quit session" button in the side panel that, after confirmation, ends the session by typing `/quit` into it and reports a failure if the process is still alive.

**Architecture:** A new service module `quit.ts` holds a `Quitter` that runs the whole sequence (interrupt if running, wait for registry `idle`, Ctrl+C to clear the input, paste `/quit`, wait for the process to be gone) with injected clock, sleep and process check. `Typist` gains `clearInput()`. One new route `POST /api/sessions/:key/quit`; the panel header gets the button with an inline confirmation.

**Tech Stack:** TypeScript, Node `http`, Preact, vitest (+ @testing-library/preact, jsdom). Tests: `npx vitest run <path>`; whole suite: `npx vitest run`; build: `npm run build`.

**Spec:** `docs/superpowers/specs/2026-12-01-quit-session-design.md`

## Global Constraints

- Commits: no `Co-Authored-By` lines and no AI attribution of any kind.
- Refusals are HTTP 200 with `{ ok: false, reason }`; the route is behind `controlAllowed`, otherwise 403.
- Reason strings, verbatim: `session not found`, `answer the pending request first`, `no control route for this session`, `already quitting`, `the session did not stop working`, `/quit was sent, but the session is still running`.
- Timings: interrupt wait 10 000 ms, pause after Ctrl+C 1500 ms, end wait 10 000 ms, poll 250 ms.
- "Running" = `view.state === 'working'`, or `view.state === 'blocked' && !view.awaitingAnswer`. "Waiting for an answer" = `view.awaitingAnswer` (it is already true whenever `asks.length > 0`).
- "Ended" always means the process remembered at the start of the sequence (pid + `procStart`) is gone, never absence from `store.views()`.
- Key order is interrupt (only if running), Ctrl+C, paste `/quit`, Enter. Ctrl+C is sent in the idle case too.
- A quit does not mark the session seen.
- UI copy, verbatim: `Quit session`, `Quit this session?`, `A turn is running; it will be interrupted.`, `Cancel`, `Quit`, `Quitting…`, title `Answer the pending request first`.
- No real sessions, terminals or tmux servers are started by tests.

## Review Focus

1. A typist call that throws (tmux/hub error) → the route answers a reason and the next quit for that key is accepted (the "already quitting" mark must not stick). Test in Task 2.
2. The pid is reused by another process after the session exits → counts as ended (start time differs). Test in Task 2 (`processAlive`).
3. A registry entry without `procStart` → the pid merely existing counts as alive; no crash. Test in Task 2 (`processAlive`).
4. The session's record is briefly missing from the store (end hook) while the process still lives → not a success, the wait continues. Test in Task 2.
5. The panel unmounts while the quit request is pending (the session ended, or another box was opened) → no error, no state update on the dead component, and the new panel shows no confirmation. Test in Task 3.

---

### Task 1: `Typist.clearInput()`

**Files:**
- Modify: `packages/service/src/control.ts` (interface `Typist`, `vscodeTypist`)
- Modify: `packages/service/src/tmux.ts` (`tmuxTypist`)
- Test: `packages/service/src/tmux.test.ts`, `packages/service/src/control.test.ts`
- Modify: `packages/service/src/http.test.ts` (the `typist()` fake gains `clearInput: vi.fn(async () => ({ ok: true }))` so it still satisfies the type)

**Interfaces:**
- Produces: `Typist.clearInput(): Promise<JumpResult>` — clears the terminal's input line by sending Ctrl+C.

- [ ] **Step 1: Write the failing tests**

In `tmux.test.ts`, beside `interrupt sends Escape` and using that test's helpers:

```ts
test('clearInput sends C-c after the pane check', async () => {
  // same setup as 'interrupt sends Escape'
  expect(await typist.clearInput()).toEqual({ ok: true });
  // the recorded tmux calls end with: ['send-keys', '-t', <pane>, 'C-c']
});
test('clearInput refuses a changed pane tty and reports a failing tmux', async () => {
  // changed tty  → { ok: false, reason: 'tmux pane changed, try again' }, no send-keys call
  // run rejects  → { ok: false, reason: 'tmux command failed' }
});
```

In `control.test.ts`, beside `vscode interrupt sends ESC`:

```ts
test('vscode clearInput sends Ctrl+C', async () => {
  // hub.type called once with (pids, '\x03'); result { ok: true }
});
test('vscode clearInput: a false from the hub gives "VS Code did not respond"', async () => { /* ... */ });
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run packages/service/src/tmux.test.ts packages/service/src/control.test.ts`
Expected: the four new tests FAIL (`clearInput is not a function`).

- [ ] **Step 3: Implement**

Add `clearInput(): Promise<JumpResult>` to `Typist`. tmux: same shape as `interrupt()` with the key `C-c`. VS Code: same shape as `interrupt()` with `'\x03'`. Update the fake in `http.test.ts`.

- [ ] **Step 4: Run**

Run: `npx vitest run packages/service && npm run build`
Expected: all pass; build succeeds.

- [ ] **Step 5: Commit**

`git commit -m "feat(service): typists can clear the input line"`

---

### Task 2: The quit sequence and its route

**Files:**
- Create: `packages/service/src/quit.ts`
- Test: `packages/service/src/quit.test.ts`
- Modify: `packages/service/src/http.ts` (`ServerDeps.quitter`, the route regex, the route)
- Modify: `packages/service/src/cli.ts` (build the `Quitter`)
- Test: `packages/service/src/http.test.ts`

**Interfaces:**
- Consumes: `Typist.clearInput()` (Task 1), `Typist.prompt(text, stillClear)`, `Typist.interrupt()`, `SessionView`, `RegistryEntry`, `procStartOf` from `registry.ts`.
- Produces:

```ts
export const INTERRUPT_TIMEOUT_MS = 10_000, CLEAR_DELAY_MS = 1500, END_TIMEOUT_MS = 10_000;
export interface QuitDeps {
  view(key: string): SessionView | undefined;                                   // store.views().find(...)
  entry(key: string): Pick<RegistryEntry, 'pid' | 'procStart' | 'status'> | undefined; // store.entry
  typistFor(key: string): Typist | undefined;
  alive(pid: number, procStart: string | undefined): boolean;
  sleep(ms: number): Promise<void>;
  now(): number;
}
/** True while `pid` is the same process: it exists and, when `procStart` is known, still has that start time. */
export function processAlive(procStartOf: (pid: number) => string | undefined): QuitDeps['alive'];
export class Quitter { constructor(deps: QuitDeps); quit(key: string): Promise<JumpResult>; }
```
- `ServerDeps.quitter?: Pick<Quitter, 'quit'>`; route `POST /api/sessions/:key/quit` (no quitter → `{ ok: false, reason: 'no control route for this session' }`).

**The sequence (`quit`)** — every wait polls every 250 ms; before each step and in each poll, `!alive(pid, procStart)` → `{ ok: true }`:

1. `view` missing or `entry` missing → `session not found`. `view.awaitingAnswer` → `answer the pending request first`. No typist → `no control route for this session`. Key already in progress → `already quitting`. Remember `pid`, `procStart`. Mark the key in progress; unmark in `finally`.
2. If running: `interrupt()` (a failure is returned as is). Poll until `entry(key)?.status === 'idle'`; if `view(key)?.awaitingAnswer` → `answer the pending request first`; after 10 000 ms → `the session did not stop working`. A missing entry/view with a live process keeps polling.
3. `clearInput()` (a failure is returned as is), then `sleep(1500)`.
4. `prompt('/quit', stillClear)` with `stillClear = () => entry(key)?.status === 'idle' && view(key) !== undefined && !view(key).awaitingAnswer`. A failure is returned as is.
5. Poll until not alive → `{ ok: true }`; after 10 000 ms → `/quit was sent, but the session is still running`.

A typist call that throws → `{ ok: false, reason: 'quit failed' }`.

- [ ] **Step 1: Write the failing tests** (`quit.test.ts`)

One harness: a mutable `{ view, entry, alive }` world, a fake typist that records `'interrupt' | 'clear' | 'paste:/quit'` into `keys` and can run a callback per call (to change the world), `now`/`sleep` driven by a fake clock (`sleep` advances it), no real timers. Tests, each asserting the result and `keys`:

```ts
test('idle: clears, types /quit, ok once the process is gone; no interrupt')           // keys: ['clear','paste:/quit']; sleep(1500) happened between them
test('working: interrupt first, waits for registry idle, then clear and /quit')         // keys: ['interrupt','clear','paste:/quit']
test('blocked with an approved tool running counts as working')                         // state 'blocked', awaitingAnswer false → interrupt sent
test('refusals: unknown session, waiting for an answer, no typist')                     // three reasons, keys empty
test('the session does not go idle within 10 s')                                        // 'the session did not stop working', no clear
test('the session starts waiting for an answer after the interrupt')                    // 'answer the pending request first', no clear
test('still alive 10 s after /quit')                                                    // '/quit was sent, but the session is still running'
test('process gone during the interrupt wait is a success; nothing more is typed')
test('a record missing from the store while the process lives is not a success')        // entry/view undefined for some polls after /quit, alive true → keeps waiting → timeout reason
test('a typist failure reason is returned as is, at each of the three calls')
test('stillClear passed to prompt: false when the registry is not idle or the session waits for an answer')
test('a second quit for the same key is refused while one runs, and accepted afterwards')
test('a typist that throws gives "quit failed" and does not leave the key marked')
test('processAlive: no such pid → false; same start time → true; different start time → false; unknown start time → true while the pid exists')
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run packages/service/src/quit.test.ts`
Expected: FAIL (module `./quit.js` not found).

- [ ] **Step 3: Implement `quit.ts`** as specified above.

- [ ] **Step 4: Run**

Run: `npx vitest run packages/service/src/quit.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing route tests** (`http.test.ts`, a `describe('quit route')` using the file's existing `req`, `ctl`, `reason` helpers)

```ts
test('refuses without the control headers')        // 403, quitter.quit not called
test('returns the quitter\'s result')               // quit resolves { ok: false, reason: 'already quitting' } → that body, status 200; called with the decoded key
test('without a quitter')                           // { ok: false, reason: 'no control route for this session' }
test('does not mark the session seen')              // store.markSeen not called on { ok: true }
```

- [ ] **Step 6: Run and see them fail**

Run: `npx vitest run packages/service/src/http.test.ts`
Expected: the new tests FAIL (404).

- [ ] **Step 7: Implement the route and wiring**

`http.ts`: add `quit` to the session-route regex; `POST` only, `controlAllowed` first, then `sendJson(res, 200, await quitter.quit(key))`. `cli.ts`: `new Quitter({ view: k => store.views().find(v => v.key === k), entry: k => store.entry(k), typistFor: k => control.typistFor(k), alive: processAlive(procStartOf), sleep, now: Date.now })` and pass it as `quitter`.

- [ ] **Step 8: Run**

Run: `npx vitest run packages/service && npm run build`
Expected: all pass; build succeeds.

- [ ] **Step 9: Commit**

`git commit -m "feat(service): quit route"`

---

### Task 3: The panel button

**Files:**
- Modify: `packages/web/src/api.ts` (`quitSession`)
- Modify: `packages/web/src/Panel.tsx`, `packages/web/src/theme.css`
- Test: `packages/web/src/Panel.test.tsx` (add `quitSession` to the `vi.mock('./api')` factory)
- Modify: `README.md` ("Using it": one sentence on quitting from the panel, that a running turn is interrupted, and that a VS Code terminal tab stays open)

**Interfaces:**
- Consumes: `POST /api/sessions/:key/quit` → `JumpResult` (Task 2).
- Produces: `export const quitSession = (key: string): Promise<JumpResult> => control(key, 'quit', {});`

**Behaviour (in `Panel`'s header, `.panel-meta`):**
- `view.control === 'none'` → no "Quit session" button.
- Otherwise a `Quit session` button (class `quitbtn`) before "Jump to terminal"; `disabled` with `title="Answer the pending request first"` when `view.awaitingAnswer`.
- Click → the two buttons are replaced by `Quit this session?` with `Cancel` and `Quit` (class `deny`); when the view is running (Global Constraints) also the line `A turn is running; it will be interrupted.`. Nothing is sent yet.
- `Cancel` → buttons back. `Quit` → `quitSession(view.key)` once; meanwhile the text is `Quitting…` and both buttons are disabled.
- `{ ok: false }` → buttons back and the reason (fallback `quit failed`) in a `.failure` element with `role="alert"` that stays until the next click on "Quit session" or "Jump to terminal". `{ ok: true }` → buttons back (the panel normally unmounts first).
- No state update after unmount.

- [ ] **Step 1: Write the failing tests** (`Panel.test.tsx`; `ctl = { ...view, control: 'tmux' as const }`)

```ts
it('shows no Quit session button without a control route')
it('Quit session is disabled, with the title, while waiting for an answer')            // { ...ctl, state: 'blocked', awaitingAnswer: true }
it('Quit session is enabled while an approved tool runs')                               // { ...ctl, state: 'blocked', awaitingAnswer: false }
it('a click asks for confirmation and sends nothing; Cancel restores the buttons')      // quitSession not called; 'Jump to terminal' gone then back
it('says a turn will be interrupted when the session is working, not when idle')
it('Quit posts once and shows Quitting… with both buttons disabled')                    // quitSession left pending; second click does nothing; called once with '1'
it('a refusal shows the reason and restores the buttons; it is still there after 7 s')  // fake timers; reason '/quit was sent, but the session is still running'
it('the reason is cleared by the next click on Quit session')
it('unmounting while the quit is pending does not throw or warn')                       // resolve after unmount; console.error spy not called
it('a panel for another session starts without a confirmation')                         // rerender Board-style with a different key prop
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run packages/web/src/Panel.test.tsx`
Expected: the new tests FAIL (no "Quit session" button).

- [ ] **Step 3: Implement** `quitSession`, the header behaviour, and the styles (`.quitbtn` like `.jumpbtn` with the alert colour for its text; the confirmation row laid out like `.panel-meta`).

- [ ] **Step 4: Run everything**

Run: `npx vitest run && npm run build`
Expected: all pass; build succeeds.

- [ ] **Step 5: Commit**

`git commit -m "feat(web): Quit session in the side panel"` (README included)

---

## After the tasks (not automated)

The spec's hand checks need real sessions on Ben's desktop: quit an idle and a working wrapper session, one with unsent text in its input line, and one in a VS Code terminal. Restarting the local service (`systemctl --user restart 0v5rvi5w.service`) and these checks wait for Ben.
