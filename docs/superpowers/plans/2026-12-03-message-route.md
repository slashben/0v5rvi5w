# Message Route and Desktop Jump Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A session with no tmux or VS Code route can be sent a "message to session" from the panel, and jump opens a Claude Desktop session in the app.

**Architecture:** The registry reader keeps the session's messaging socket, protocol version, entrypoint and Desktop id. A new sender writes two JSON lines to that socket; `Control` offers it as a third route, `message`, behind the existing `Typist` interface, so `http.ts` is unchanged. The macOS jump gets a first branch for Desktop sessions: raise the app, then open its session link.

**Tech Stack:** TypeScript, Node `net`/`fs`, Preact, vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-03-message-route-design.md`

## Global Constraints

- Branch `feat/message-route`, worktree `.worktrees/message-route`. Do not push, merge or run `install`.
- Commits: `git commit -s`, conventional style, no `Co-Authored-By`, no AI attribution.
- Run `npx vitest run <file> --exclude '.worktrees/**'` while iterating; `npm test` and `npm run build` before each commit.
- The peer token never appears in a log line, an error text, a `JumpResult.reason`, the API or the page.
- Every failure of a send or a jump is a `{ ok: false, reason }`; nothing throws to the caller.
- Registry values are untrusted: a socket path is used only if absolute, ends in `.sock` and has no NUL; a Desktop id only if it matches `^local_[A-Za-z0-9-]{1,64}$`.
- Processes are spawned with argument arrays, never through a shell.
- Tests use temp directories and a fake socket server; no real sessions. Unix socket paths are limited to about 100 bytes: make test sockets under `mkdtempSync('/tmp/0v5-')`, not `os.tmpdir()`.
- Test and doc examples use generic names (`/w/alpha`, `s-11`).
- Exact values: sender label `0v5rvi5w`; protocol version `1`; Desktop entrypoint `claude-desktop`; bundle id `com.anthropic.claudefordesktop`; link `claude://code/continue?session=<hostSessionId>`.

## Review Focus

1. **Stale key file for a reused pid.** The key file's `procStart` differs from the entry's: expect "the session could not be reached", nothing sent. (Task 2)
2. **Session closes the connection after the auth line** (wrong token, changed protocol): expect "the session refused the message", not success. (Task 2)
3. **Socket file exists but nothing listens** (session just died): expect a reason within the time box, no hang. (Task 2)
4. **Text with newlines.** A newline inside the text must not split the frame: the line is one `JSON.stringify` output. (Task 2)
5. **Desktop session when tmux is missing.** It must not show the "install tmux" hint; a plain-terminal session on the message route must. (Tasks 3 and 5)

---

### Task 1: Registry keeps the messaging and Desktop fields

**Files:**
- Modify: `packages/service/src/registry.ts`
- Test: `packages/service/src/registry.test.ts`

**Interfaces:**
- Produces, on `RegistryEntry`:
  - `messagingSocketPath?: string` (only when absolute, ends in `.sock`, no NUL)
  - `peerProtocol?: number`
  - `entrypoint?: string`
  - `hostSessionId?: string` (only when it matches `^local_[A-Za-z0-9-]{1,64}$`)
  - `hasPeerKey: boolean` (a file `<pid>.<anything>.key` is in the same `sessions` folder; taken from the directory listing `scanRegistry` already reads)

- [ ] **Step 1: Write the failing tests** in `registry.test.ts`, following the file's existing temp-dir helper:

```ts
test('keeps the messaging socket, protocol, entrypoint and Desktop id', () => {
  // write 11.json with messagingSocketPath '/tmp/cc-socks/11.sock', peerProtocol 1,
  // entrypoint 'claude-desktop', hostSessionId 'local_ab-12', and a file '11.abc.key'
  expect(e.messagingSocketPath).toBe('/tmp/cc-socks/11.sock');
  expect(e.peerProtocol).toBe(1);
  expect(e.entrypoint).toBe('claude-desktop');
  expect(e.hostSessionId).toBe('local_ab-12');
  expect(e.hasPeerKey).toBe(true);
});
test('drops a relative or non-.sock socket path and a malformed Desktop id; no key file means hasPeerKey false', () => {
  // messagingSocketPath 'cc/11.sock', then '/tmp/x.txt'; hostSessionId 'local_a/../b'; a key file '111.abc.key' only
  expect(e.messagingSocketPath).toBeUndefined();
  expect(e.hostSessionId).toBeUndefined();
  expect(e.hasPeerKey).toBe(false);
});
```

- [ ] **Step 2:** Run `npx vitest run packages/service/src/registry.test.ts --exclude '.worktrees/**'`. Expected: the two new tests fail.
- [ ] **Step 3:** Add the fields to `RegistryEntry` and fill them in `scanRegistry`. Other test files build `RegistryEntry` literals; give them `hasPeerKey: false` where the type check asks.
- [ ] **Step 4:** Run the file again, then `npm run build`. Expected: pass.
- [ ] **Step 5:** Commit: `feat(service): registry keeps the messaging socket and Desktop session id`.

### Task 2: The message sender

**Files:**
- Create: `packages/service/src/peermsg.ts`
- Test: `packages/service/src/peermsg.test.ts`

**Interfaces:**
- Consumes: `RegistryEntry` fields from Task 1; `JumpResult` from `./http.js`.
- Produces:

```ts
export const PEER_PROTOCOL = 1;
export const PEER_FROM = '0v5rvi5w';
export const PEER_TIMEOUT_MS = 2000;   // connect and write
export const PEER_SETTLE_MS = 300;     // wait for the session to close a refused connection
export const NO_KEY = 'the session has no message key';
export const UNREACHABLE = 'the session could not be reached';
export const REFUSED = 'the session refused the message';
/** True when the entry can take a message: protocol 1, a socket path and a key file. */
export function canMessage(e: RegistryEntry): boolean;
export function sendPeerMessage(
  e: RegistryEntry, text: string, opts?: { timeoutMs?: number; settleMs?: number },
): Promise<JumpResult>;
```

Behaviour of `sendPeerMessage`: find the one `<pid>.*.key` file in `<configDir>/sessions`; parse `{ peerToken, procStart }`; if the file is missing, unreadable or `peerToken` is not a string, `NO_KEY`; if the entry has a `procStart` and the key's differs under `sameStart`, `UNREACHABLE`. Connect to `messagingSocketPath`; write `JSON.stringify({ type: 'auth', token }) + '\n'`, then `JSON.stringify({ type: 'user', message: { content: text }, from: PEER_FROM, session_id: e.sessionId }) + '\n'`. Connect error or timeout: `UNREACHABLE`. If the peer closes within `settleMs` after the writes: `REFUSED`. Otherwise end the connection and return `{ ok: true }`.

- [ ] **Step 1: Write the failing tests** with a helper that starts a `net` server on `<tmp>/s.sock`, collects lines, and can be told to destroy the connection after the first line:

```ts
test('sends the auth line, then the user line', async () => {
  expect(await sendPeerMessage(entry, 'hello', fast)).toEqual({ ok: true });
  expect(lines.map(l => JSON.parse(l))).toEqual([
    { type: 'auth', token: 'ab12' },
    { type: 'user', message: { content: 'hello' }, from: '0v5rvi5w', session_id: 's-11' },
  ]);
});
test('a newline in the text stays inside one line', async () => { /* text 'a\nb' → lines.length 2, content 'a\nb' */ });
test('no key file: NO_KEY, nothing connects', async () => { /* connections === 0 */ });
test('key procStart differs from the entry: UNREACHABLE, nothing connects', async () => {});
test('session closes after the auth line: REFUSED', async () => {});
test('socket file with no listener: UNREACHABLE within the time box', async () => {});
test('the token is in no result', async () => { /* JSON.stringify of every result above does not contain 'ab12' */ });
test('canMessage: needs protocol 1, a socket path and a key', () => {});
```

  `fast` is `{ timeoutMs: 300, settleMs: 50 }`.

- [ ] **Step 2:** Run `npx vitest run packages/service/src/peermsg.test.ts --exclude '.worktrees/**'`. Expected: fail, module not found.
- [ ] **Step 3:** Implement `peermsg.ts` to the interface above.
- [ ] **Step 4:** Run the file again. Expected: pass.
- [ ] **Step 5:** Commit: `feat(service): send a message to a session's local socket`.

### Task 3: The `message` route in Control

**Files:**
- Modify: `packages/core/src/ask.ts` (`ControlRoute` gains `'message'`)
- Modify: `packages/service/src/control.ts`
- Test: `packages/service/src/control.test.ts`

**Interfaces:**
- Consumes: `canMessage`, `sendPeerMessage` from Task 2.
- Produces:
  - `ControlRoute = 'tmux' | 'vscode' | 'message' | 'none'`
  - `ControlDeps.send?: typeof sendPeerMessage` (tests pass a fake; default is the real one)
  - `export function messageTypist(e: RegistryEntry, send: typeof sendPeerMessage): Typist`: `prompt` returns `NOT_SUBMITTED` when `stillClear()` is false, else `send(e, text)`; `interrupt` and `clearInput` return `{ ok: false, reason: 'not available for a message route' }`.
  - `routeOf`: unchanged order, then `'message'` when `kind !== 'bg'` and `canMessage(entry)`.
  - `hintOf`: `'tmux-missing'` when the route is `none` or `message`, tmux is missing, no ancestor is `code`, and `entry.entrypoint !== 'claude-desktop'`.

- [ ] **Step 1: Write the failing tests** (the file's `make` and `entry` helpers; `msg` is `{ messagingSocketPath: '/tmp/cc-socks/11.sock', peerProtocol: 1, hasPeerKey: true }`):

```ts
test('message route: after tmux and vscode, never for bg, needs protocol 1 and a key', () => {
  expect(make({}).routeOf(entry(msg))).toBe('message');
  expect(make({ pane: '%1' }).routeOf(entry(msg))).toBe('tmux');
  expect(make({ win: true }).routeOf(entry(msg))).toBe('vscode');
  expect(make({}).routeOf(entry({ ...msg, kind: 'bg' }))).toBe('none');
  expect(make({}).routeOf(entry({ ...msg, peerProtocol: 2 }))).toBe('none');
  expect(make({}).routeOf(entry({ ...msg, hasPeerKey: false }))).toBe('none');
});
test('message typist: sends through the sender, holds back when no longer clear, refuses interrupt', async () => {});
test('tmux hint: kept for a plain-terminal message route, not for a Desktop session', () => {
  // tmuxPath: () => undefined
  expect(c.hintOf(entry(msg))).toBe('tmux-missing');
  expect(c.hintOf(entry({ ...msg, entrypoint: 'claude-desktop' }))).toBeUndefined();
});
```

- [ ] **Step 2:** Run `npx vitest run packages/service/src/control.test.ts --exclude '.worktrees/**'`. Expected: the new tests fail.
- [ ] **Step 3:** Implement. `typistFor` returns `messageTypist` for the `message` route.
- [ ] **Step 4:** Run the file, then `npm test` and `npm run build` (the widened type reaches `store.ts`, `http.ts` and the web package). Expected: pass.
- [ ] **Step 5:** Commit: `feat(service): message route for sessions without a terminal route`.

### Task 4: Jump opens a Claude Desktop session (macOS)

**Files:**
- Modify: `packages/service/src/macjump.ts`
- Modify: `packages/service/src/cli.ts` (pass `sleep`)
- Test: `packages/service/src/macjump.test.ts`

**Interfaces:**
- Produces:
  - `export const DESKTOP_BUNDLE_ID = 'com.anthropic.claudefordesktop';`
  - `export const DESKTOP_LINK_DELAY_MS = 1000;`
  - `export function desktopLink(hostSessionId: string): string` → `claude://code/continue?session=<id>`
  - `MacJumpDeps.sleep?: (ms: number) => Promise<void>` (default: a real timer)
- Behaviour: right after the `bg` check, when `e.entrypoint === 'claude-desktop'`: `open(['-b', DESKTOP_BUNDLE_ID])`; if that rejects, `fail('Claude Desktop could not be brought to the front')`. Then, when `e.hostSessionId` is set, sleep `DESKTOP_LINK_DELAY_MS` and `open([desktopLink(id)])`; a rejection there is ignored. Return `{ ok: true }`. The tmux, VS Code and Terminal branches are not reached.

- [ ] **Step 1: Write the failing tests** with the file's existing fake deps (`opened` collects each `open` argument array):

```ts
test('Desktop session: raises the app, then opens the session link', async () => {
  expect(await jump('11')).toEqual({ ok: true });
  expect(opened).toEqual([['-b', 'com.anthropic.claudefordesktop'], ['claude://code/continue?session=local_ab-12']]);
  expect(slept).toEqual([1000]);
});
test('Desktop session without a Desktop id: raises the app only', async () => {});
test('Desktop session: a failing link is still a successful jump', async () => {});
test('Desktop session: the app cannot be raised', async () => {
  expect(await jump('11')).toEqual({ ok: false, reason: 'Claude Desktop could not be brought to the front' });
});
```

- [ ] **Step 2:** Run `npx vitest run packages/service/src/macjump.test.ts --exclude '.worktrees/**'`. Expected: the new tests fail.
- [ ] **Step 3:** Implement, and pass `sleep` from `cli.ts`.
- [ ] **Step 4:** Run the file, then `npm run build`. Expected: pass.
- [ ] **Step 5:** Commit: `feat(service): jump opens a Claude Desktop session in the app`.

### Task 5: Panel and README

**Files:**
- Modify: `packages/web/src/PromptBox.tsx`
- Modify: `packages/web/src/Panel.tsx` (the two `view.control !== 'none'` checks near lines 225 and 235)
- Modify: `README.md` (route table near line 170; jump section; macOS section)
- Test: `packages/web/src/PromptBox.test.tsx`, `packages/web/src/Panel.test.tsx`

**Interfaces:**
- Consumes: `view.control === 'message'`, `view.controlHint`, `view.controlFix`.
- Exact copy:
  - Title above the box: `Message to session`
  - Note: `Arrives as a message from another session, not as a typed prompt. Slash commands do not work.`
  - Placeholder: `type a message…`
  - With `controlHint === 'tmux-missing'`, one more line: `For a full prompt box, install tmux (<controlFix>) and start the session again.`
- Behaviour on the `message` route: no `fetchCommands` call, no slash suggestions, no "unknown command" refusal, no interrupt button; the Send button and the waiting gate work as today. In `Panel.tsx`, "Remote Control" and "Quit session" are shown only for `tmux` and `vscode`.

- [ ] **Step 1: Write the failing tests:**

```tsx
test('message route: titled "Message to session" with the note, no interrupt, no command fetch', () => {});
test('message route: typing "/" shows no suggestions and sends as text', () => {});
test('message route with the tmux hint: shows the install line next to the box', () => {});
test('message route: still gated while the session waits on a request', () => {});
test('Panel: no Quit session or Remote Control button on the message route; Jump stays', () => {});
```

- [ ] **Step 2:** Run `npx vitest run packages/web/src/PromptBox.test.tsx packages/web/src/Panel.test.tsx --exclude '.worktrees/**'`. Expected: the new tests fail.
- [ ] **Step 3:** Implement. Text goes in as text nodes; add styles to `theme.css` only if the title needs one.
- [ ] **Step 4:** README: add a `message` row to the route table ("any session with a messaging socket and no other route, including Claude Desktop sessions"; limits: arrives as a message from another session, no slash commands, no interrupt, quit or Remote Control; undocumented, read from Claude Code 2.1.335); add the Desktop line to the jump section (raises the app and opens the session; the app may ignore the link; macOS only).
- [ ] **Step 5:** Run `npm test` and `npm run build`. Expected: pass.
- [ ] **Step 6:** Commit: `feat(web): "Message to session" box for the message route`.

---

## Hand checks for Ben (after Task 5, on this Mac, from the worktree's `serve`)

Not automated; these are the spec's open points.

1. A Desktop session shows the "Message to session" box; a message arrives and is answered.
2. A message sent while the session is working: is it queued and run after the turn?
3. The board shows Working after a send, and Idle or Finished after the reply.
4. Jump on a Desktop session with another session open in the app and the app in the background: does one click switch, or does it need two? If two, the delay or a second link send needs changing.
5. A plain-terminal session started without tmux shows the message box.
