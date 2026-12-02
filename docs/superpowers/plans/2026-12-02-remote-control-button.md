# Remote Control Button Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Remote Control" button in the side panel header that connects the session by typing `/remote-control` into it and gives way to the existing "Open on claude.ai" link.

**Architecture:** A `Connector` class in the service (modelled on `Quitter` in `quit.ts`) checks, types the command through the session's `Typist`, and polls the registry entry for `bridgeSessionId`. A `POST /api/sessions/:key/remote` route exposes it behind `controlAllowed`. The panel posts once, shows "Connecting…", and relies on `view.remoteUrl` (already delivered by #8) for the connected state.

**Tech Stack:** TypeScript, Node HTTP service, Preact, vitest, @testing-library/preact.

**Spec:** `docs/superpowers/specs/2026-12-02-remote-control-button-design.md`

## Global Constraints

- Work in the worktree `.worktrees/remote-control-button`, branch `feat/remote-control-button`. Ben tests by hand before merge.
- Commits: no Co-Authored-By, no AI attribution. Messages end with `(#15)`.
- No new dependencies.
- The command typed is exactly `/remote-control`.
- Exact reasons: `session not found`, `answer the pending request first`, `no control route for this session`, `already connecting`, `Remote Control did not connect. Finish in the terminal.`, catch-all `connect failed`.
- Wait at most 10 seconds for `bridgeSessionId`, polling every 250 ms.
- "Safe to press Enter" is the prompt rule: the view exists, `state !== 'blocked'`, `asks.length === 0`.
- Exact UI copy: button `Remote Control`, pending `Connecting…`, disabled title `Answer the pending request first`.
- A connect does not mark the session seen.
- Full suite: `npx vitest run`. Build: `npm run build`.

## Review Focus

- A double click on the button before the first render after the click: only one POST goes out (Task 3 test).
- The panel is switched to another session while a connect is pending: the pending state does not show on the other session, and the late answer does not set a failure there (Task 3 test; the panel is keyed by session, verify in `Board.tsx`).
- The answer is `ok` but `remoteUrl` has not reached the view yet: "Connecting…" stays, the button does not flash back (Task 3 test).
- The typist throws (tmux gone mid-paste): the route still answers, with `connect failed`, and the per-key guard is released (Task 1 test).
- The browser goes away mid-wait: the route does not write to a destroyed response (Task 2, same guard as the quit route).

---

### Task 1: `Connector` sequence

**Files:**
- Create: `packages/service/src/connect.ts`
- Test: `packages/service/src/connect.test.ts`

**Interfaces:**
- Consumes: `Typist` from `./control.js`, `JumpResult` from `./http.js`, `RegistryEntry` from `./registry.js`, `SessionView` from `./store.js`.
- Produces:

```ts
export const CONNECT_TIMEOUT_MS = 10_000;
export const NOT_CONNECTED = 'Remote Control did not connect. Finish in the terminal.';
export interface ConnectDeps {
  view(key: string): SessionView | undefined;
  entry(key: string): Pick<RegistryEntry, 'bridgeSessionId'> | undefined;
  typistFor(key: string): Typist | undefined;
  sleep(ms: number): Promise<void>;
  now(): number;
}
export class Connector { constructor(deps: ConnectDeps); connect(key: string): Promise<JumpResult>; }
```

- [ ] **Step 1: Write the failing tests** in `connect.test.ts`. Build a `world()` helper like the one in `quit.test.ts` (fake view `{ state, asks }`, fake entry `{ bridgeSessionId? }`, a typist whose `prompt` records the text and the value of `stillClear()`, a `sleep` that advances the clock and runs timers scheduled with `at`). Tests and assertions:

  - `types /remote-control once and answers ok when the field appears`: entry gets `bridgeSessionId: 'session_abc'` 500 ms after the paste → result `{ ok: true }`, `keys` equals `['paste:/remote-control']`, `clears` equals `[true]`.
  - `already connected answers ok and types nothing`: `keys` equals `[]`.
  - `session not found` when the view or the entry is missing.
  - `refuses while blocked` (`state: 'blocked'`) and `refuses with asks` (`asks: [{}]`): reason `answer the pending request first`, nothing typed.
  - `no control route for this session` when `typistFor` returns undefined.
  - `passes the typist's failure on`: `prompt` resolves `{ ok: false, reason: 'x' }` → same result, no polling (`sleeps` equals `[]`).
  - `stillClear is false once the session is blocked`: view turns `blocked` before `prompt` is called → `clears` equals `[false]`.
  - `times out with the message`: field never appears → `{ ok: false, reason: NOT_CONNECTED }` and the clock advanced exactly `CONNECT_TIMEOUT_MS`.
  - `session gone while waiting`: entry becomes undefined at 500 ms → `session not found`.
  - `a second connect for the same key is refused while one runs, and accepted afterwards`: second call during the wait → `already connecting`; after the first settles a third call types again.
  - `a throwing typist answers connect failed and releases the guard`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run packages/service/src/connect.test.ts`
Expected: FAIL, cannot resolve `./connect.js`.

- [ ] **Step 3: Implement `Connector` in `connect.ts`.** Order of checks in `connect(key)`: view and entry present → entry already has `bridgeSessionId` (answer ok) → prompt rule → typist → `running` set. Then `typist.prompt('/remote-control', stillClear)`, then poll every 250 ms (`POLL_MS`, private) until the field, a missing entry, or the timeout. `try/catch/finally` as in `Quitter.quit`.

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run packages/service/src/connect.test.ts`
Expected: PASS, every test listed in Step 1.

- [ ] **Step 5: Commit**

```bash
git add packages/service/src/connect.ts packages/service/src/connect.test.ts
git commit -m "feat(service): Remote Control connect sequence (#15)"
```

### Task 2: The route and its wiring

**Files:**
- Modify: `packages/service/src/http.ts` (`ServerDeps`, the session route regex, a `remote` branch next to `quit`)
- Modify: `packages/service/src/cli.ts` (next to `quitter: new Quitter({…})`)
- Test: `packages/service/src/http.test.ts` (a `describe('remote route')` next to `describe('quit route')`)

**Interfaces:**
- Consumes: `Connector`, `ConnectDeps` from Task 1.
- Produces: `ServerDeps.connector?: Pick<Connector, 'connect'>`; `POST /api/sessions/:key/remote` answering a `JumpResult` with status 200.

- [ ] **Step 1: Write the failing tests**, mirroring the four quit-route tests with a `connect` mock:

  - `refuses a request without the control headers`: status 403, `connect` not called.
  - `returns the connector's result`: mock resolves `{ ok: false, reason: 'already connecting' }` → status 200 and that body; called with `KEY`.
  - `without a connector`: `{ ok: false, reason: 'no control route for this session' }`.
  - `does not mark the session seen; GET is not a connect`: after an ok POST the view's seen state is unchanged; `GET …/remote` is not routed to `connect`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run packages/service/src/http.test.ts -t "remote route"`
Expected: FAIL (404 or `connect` never called).

- [ ] **Step 3: Implement.** Add `remote` to the route regex; the branch is the quit branch with `deps.connector.connect(key)`, including the `res.destroyed || res.writableEnded` guard. In `cli.ts` build `new Connector({ view, entry, typistFor, sleep, now })` from the same sources the `Quitter` there uses (`entry` is `store.entry`).

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run packages/service && npm run build`
Expected: all service tests PASS; build succeeds.

- [ ] **Step 5: Commit**

```bash
git add packages/service/src/http.ts packages/service/src/cli.ts packages/service/src/http.test.ts
git commit -m "feat(service): route that connects a session to Remote Control (#15)"
```

### Task 3: The panel button

**Files:**
- Modify: `packages/web/src/api.ts`
- Modify: `packages/web/src/Panel.tsx` (the `panel-meta` span that holds the `remote-link`, and the failure line)
- Modify: `packages/web/src/theme.css`
- Modify: `README.md` (one line where the Remote Control link is described)
- Test: `packages/web/src/Panel.test.tsx` (a `describe('Remote Control')` next to `describe('Quit session')`; add `connectRemote` to the `api` mock)

**Interfaces:**
- Consumes: the route from Task 2.
- Produces: `export const connectRemote = (key: string): Promise<JumpResult> => control(key, 'remote', {});` in `api.ts`.

- [ ] **Step 1: Write the failing tests:**

  - `shows no Remote Control button without a control route` (`control: 'none'`).
  - `shows the link and no button when remoteUrl is set`.
  - `is disabled, with the title, while blocked` (`state: 'blocked'`) and `while asks are pending`: `disabled === true`, `title === 'Answer the pending request first'`.
  - `is enabled while working`.
  - `a click posts once and shows Connecting…`: with a never-resolving mock, two clicks → `connectRemote` called once with the key; `Connecting…` is shown; the button is gone.
  - `a refusal shows the reason and brings the button back`: mock resolves `{ ok: false, reason: 'Remote Control did not connect. Finish in the terminal.' }` → text in a `role="alert"` element; button back and enabled.
  - `Connecting… stays after ok until remoteUrl arrives, then the link shows`: resolve ok → still `Connecting…`; rerender with `remoteUrl` → link `Open on claude.ai`, no `Connecting…`.
  - `a failure is cleared by the next click`.
  - `a pending connect does not carry to another session`: rerender with a different `view.key` the way `Board` does (check whether `Board.tsx` keys `<Panel>` by session; if it does, render with that key) → the button for the new session, no `Connecting…`; resolving the old request with a failure shows no alert.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run packages/web/src/Panel.test.tsx -t "Remote Control"`
Expected: FAIL, no element with text `Remote Control`.

- [ ] **Step 3: Implement.** State in `Panel`: `remote: 'off' | 'pending' | 'sent'` and `remoteFailure?: string`. Where the `remote-link` anchor is rendered: `view.remoteUrl` → the link (unchanged); else `remote !== 'off'` → `<span class="remote-pending">Connecting…</span>`; else `view.control !== 'none'` → `<button class="remotebtn">Remote Control</button>`, disabled by the prompt rule. Click: guard on a ref (not state) against a second click, clear both failures, post; a refusal sets `remote` to `'off'` and `remoteFailure`; ok sets `'sent'`. `remoteFailure` renders in the same `<div class="failure" role="alert">` style as `quitFailure`, and the quit and jump buttons clear it as they clear `quitFailure`. If `Panel` is not remounted per session, reset the state in an effect on `view.key` and ignore answers for an old key.

  Styling: `.remotebtn` quiet like `.remote-link` (same font size, dim until hover); `.remote-pending` dim.

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run && npm run build`
Expected: whole suite PASS; build succeeds.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/api.ts packages/web/src/Panel.tsx packages/web/src/Panel.test.tsx packages/web/src/theme.css README.md
git commit -m "feat(web): Remote Control button in the side panel (#15)"
```

## To verify by hand (Ben, from the branch)

From the spec: connect an idle and a working tmux session; connect a VS Code terminal session; click in two tabs at once.
