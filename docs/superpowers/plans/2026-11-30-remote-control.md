# Remote Control (phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Answer permission prompts and questions, send prompts and interrupt a session from the dashboard's side panel.

**Architecture:** A blocking `PermissionRequest` hook (`ask.sh`) posts to a new `/ask` route that holds the request until the panel answers or the request is resolved elsewhere. Prompts and interrupt are typed into the session's terminal through a `Typist`: tmux when the session runs in a tmux pane, the VS Code extension when it runs in a VS Code terminal. Pure decision logic lives in `core`; holding, routing and typing in `service`; buttons and the prompt box in `web`.

**Tech Stack:** TypeScript, Node (npm workspaces), Vitest, `node:http` + `ws`, Preact, tmux ≥ 3.2 (optional at runtime), POSIX `sh` + `curl`.

**Spec:** `docs/superpowers/specs/2026-11-30-remote-control-design.md` (read its "Findings" section; it settles the open verification items). Phase 1 spec: `docs/superpowers/specs/2026-11-30-0v5rvi5w-design.md`.

## Global Constraints

- A session must never behave worse because the dashboard exists: `ask.sh` always exits 0, prints a decision only on HTTP 200, and returns within about 0.5 s when the service is unreachable.
- The dashboard never answers something the user did not click. No auto-approve.
- No new runtime dependencies.
- tmux is optional. Nothing may require it; a missing `tmux` binary means route `none`/`vscode`, never an error at startup.
- Phase 1 state logic (`packages/core/src/state.ts`, `reduce`) is not forked or changed.
- One hook entry per event stays the rule; the other nine events keep `hook.sh`, `async: true`, `timeout: 5`.
- Control routes (`answer`, `prompt`, `interrupt`) require: `Origin` present and equal to the service's own origin; header `X-0v5rvi5w: 1`; `Content-Type: application/json`. `/ask` and `/hook` keep the phase 1 check.
- The installer never creates a shell alias and never changes what plain `claude` does.
- Commits: no `Co-Authored-By`, no AI attribution. Example names in tests and docs are generic (`workspace-alpha`, `api-refactor`); no real workspace or session names.
- Run the focused test file while iterating; `npm test` (repo root) once before each commit. Existing 190 tests stay green.

## Review Focus

1. **A second service start or restart while requests are held.** `ask.sh` sees the connection drop; it must print nothing, exit 0, and must NOT spool the event (it was already applied). Only "could not connect" (curl exit 7) spools. → Task 3.
2. **Prompt text containing escape sequences or the paste-end marker.** A pasted prompt containing `ESC[201~` must not break out of the paste and run as keys. All ESC bytes are stripped before typing. → Task 4.
3. **Two answers to the same request** (double click, or panel and terminal at once). The second `answer` gets `{ok:false, reason:'request no longer pending'}`, never a 500 and never a second write to the held response. → Tasks 2, 3.
4. **`0v5rvi5w claude` when a tmux server is already running under another config dir.** The new session must get this shell's `CLAUDE_CONFIG_DIR` and working directory, not the server's. → Task 7.
5. **An old VS Code extension still connected after upgrade.** It ignores `type` frames; the prompt must fail with `VS Code did not respond` within 1 s, not hang. → Task 5.

---

### Task 1: Core ask types and decision builder

**Files:**
- Create: `packages/core/src/ask.ts`, `packages/core/src/ask.test.ts`
- Modify: `packages/core/src/types.ts` (add `permission_suggestions?: unknown[]` to `HookPayload`), `packages/core/src/index.ts` (export `./ask.js`)

**Interfaces:**
- Produces:

```ts
export type ControlRoute = 'tmux' | 'vscode' | 'none';
export interface AskQuestion { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] }
export interface AskView {
  id: string; kind: 'permission' | 'question'; tool: string; summary: string;
  input: Record<string, unknown>; questions?: AskQuestion[];
  suggestions: { index: number; label: string }[]; agentId?: string; at: number;
}
export interface Answer { askId: string; behavior: 'allow' | 'deny'; suggestion?: number; message?: string; answers?: Record<string, string> }
export type Decision = { ok: true; body: object } | { ok: false; reason: string };
/** false for ExitPlanMode (never held); true otherwise. */
export function holdable(p: HookPayload): boolean;
export function toAskView(id: string, p: HookPayload, at: number): AskView;
export function buildDecision(p: HookPayload, a: Answer): Decision;
```

- `toAskView`: `kind` is `'question'` when `tool_name === 'AskUserQuestion'`, else `'permission'`. `summary` is `describeTool(tool_name, tool_input)`. `questions` is `tool_input.questions` when it is an array of objects with a string `question` and an `options` array; malformed entries are dropped. `suggestions` lists only entries of `permission_suggestions` whose `type` is `addRules` or `addDirectories`, with `index` = position in the original array and a label: `Always allow <toolName>(<ruleContent>)` per rule joined with `, ` for `addRules`; a rule without `ruleContent` is labelled `Always allow <toolName>`; `Always allow access to <dir>` for `addDirectories`.
- `buildDecision` returns the exact shapes from the spec section 1 "Decisions returned". Failures (`ok:false`): `suggestion` not an offered index → `'unknown suggestion'`; question with `behavior:'allow'` and any question lacking a non-empty string answer → `'missing answer'`; `message` or an answer longer than 10 000 chars → `'too long'`.

- [ ] **Step 1: Write failing tests** in `ask.test.ts`:

```ts
const perm = { session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash',
  tool_input: { command: 'npm run migrate' },
  permission_suggestions: [
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run migrate' }], behavior: 'allow', destination: 'localSettings' },
  ] };
const q = { session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which fruit?', header: 'Fruit', multiSelect: false,
    options: [{ label: 'Apple' }, { label: 'Banana' }] }] } };

it('offers only rule and directory suggestions, keeping original indexes', () => {
  expect(toAskView('a1', perm, 5).suggestions).toEqual([{ index: 1, label: 'Always allow Bash(npm run migrate)' }]);
});
it('builds allow', () => {
  expect(buildDecision(perm, { askId: 'a1', behavior: 'allow' })).toEqual({ ok: true, body:
    { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } } });
});
it('builds always-allow with the chosen suggestion', () => {
  const d = buildDecision(perm, { askId: 'a1', behavior: 'allow', suggestion: 1 });
  expect((d as any).body.hookSpecificOutput.decision.updatedPermissions).toEqual([perm.permission_suggestions[1]]);
});
it('refuses a setMode suggestion', () => {
  expect(buildDecision(perm, { askId: 'a1', behavior: 'allow', suggestion: 0 })).toEqual({ ok: false, reason: 'unknown suggestion' });
});
it('builds deny with message', () => {
  expect((buildDecision(perm, { askId: 'a1', behavior: 'deny', message: 'not now' }) as any).body.hookSpecificOutput.decision)
    .toEqual({ behavior: 'deny', message: 'not now' });
});
it('builds a question answer', () => {
  expect((buildDecision(q, { askId: 'a1', behavior: 'allow', answers: { 'Which fruit?': 'Banana' } }) as any).body.hookSpecificOutput.decision)
    .toEqual({ behavior: 'allow', updatedInput: { questions: q.tool_input.questions, answers: { 'Which fruit?': 'Banana' } } });
});
it('requires an answer per question', () => {
  expect(buildDecision(q, { askId: 'a1', behavior: 'allow', answers: {} })).toEqual({ ok: false, reason: 'missing answer' });
});
it('does not hold plan approval', () => {
  expect(holdable({ ...perm, tool_name: 'ExitPlanMode' })).toBe(false);
  expect(holdable(perm)).toBe(true);
});
it('marks questions and drops malformed ones', () => {
  expect(toAskView('a1', q, 5).kind).toBe('question');
  expect(toAskView('a1', { ...q, tool_input: { questions: [{ nope: 1 }] } }, 5).questions).toEqual([]);
});
```

- [ ] **Step 2:** Run `npx vitest run packages/core/src/ask.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `ask.ts` and the two small modifications.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** `npm test`, then commit `core: ask view and decision builder`.

---

### Task 2: Holding requests (`Asks`) and publishing them with sessions

**Files:**
- Create: `packages/service/src/asks.ts`, `packages/service/src/asks.test.ts`
- Modify: `packages/service/src/store.ts`, `packages/service/src/store.test.ts`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces:

```ts
// asks.ts
export const ASK_HOLD_MS = 24 * 60 * 60 * 1000;
export type AskOutcome = { status: 200; body: object } | { status: 204 };
export class Asks {
  constructor(now?: () => number);
  /** Registers a held request. `done` resolves exactly once. Releases older asks of the same session and agent. */
  hold(sessionKey: string, p: HookPayload): { id: string; done: Promise<AskOutcome> };
  /** Resolves the ask with a decision. */
  answer(sessionKey: string, a: Answer): { ok: true } | { ok: false; reason: string };
  /** Resolves with no decision (204). Unknown id is a no-op. */
  release(id: string): void;
  /** Applies the release rules for a hook event that reached this session. */
  onHook(sessionKey: string, p: HookPayload): void;
  /** Releases asks of sessions not in `liveKeys`. */
  prune(liveKeys: Set<string>): void;
  releaseAll(): void;
  views(sessionKey: string): AskView[];           // arrival order
  onChange(fn: () => void): () => void;
}
// store.ts additions
export interface SessionView { /* existing */ control: ControlRoute; asks: AskView[] }
export interface StoreDeps { /* existing */ asks?: (key: string) => AskView[]; control?: (entry: RegistryEntry) => ControlRoute }
class Store {
  /** Key of the session a hook belongs to, with the same refresh-and-retry and pid fallback as hook(). */
  resolveKey(sessionId: string, pid?: number): string | undefined;
  /** Re-publishes views if they changed (called when asks or routes change). */
  touch(): void;
  /** Keys of live sessions. */
  keys(): Set<string>;
}
```

- Release rules in `onHook` (agent = `p.agent_id`, `undefined` for the main agent):
  - `PostToolUse` / `PostToolUseFailure`: release asks with the same agent, `tool_name` and `inputKey(tool_input)`.
  - `UserPromptSubmit`, `Stop`, `StopFailure`, `SessionEnd`: release every ask of the session.
  - `PermissionRequest` is handled by `hold` (same session + same agent → older ones released).
  - Anything else: nothing.
- `answer`: unknown or already resolved `askId`, or an ask of another session → `{ok:false, reason:'request no longer pending'}`; otherwise `buildDecision`; on `ok:false` the ask stays pending and the reason is returned.
- Each hold gets a timer of `ASK_HOLD_MS` that releases it; timers are cleared on resolve and `unref()`ed.
- `Store.view` fills `control` from `deps.control?.(entry) ?? 'none'` and `asks` from `deps.asks?.(key) ?? []`. `notify`'s signature already serializes views, so `touch()` is `notify()`.

- [ ] **Step 1: Write failing tests** in `asks.test.ts` (use `vi.useFakeTimers()` for the timeout case):

```ts
const pr = (over = {}) => ({ session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' }, ...over });
it('answer resolves with 200 and the decision', async () => {
  const a = new Asks(); const h = a.hold('1', pr());
  expect(a.answer('1', { askId: h.id, behavior: 'allow' })).toEqual({ ok: true });
  expect(await h.done).toEqual({ status: 200, body: { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } } });
  expect(a.views('1')).toEqual([]);
});
it('a second answer fails', () => {
  const a = new Asks(); const h = a.hold('1', pr()); a.answer('1', { askId: h.id, behavior: 'allow' });
  expect(a.answer('1', { askId: h.id, behavior: 'deny' })).toEqual({ ok: false, reason: 'request no longer pending' });
});
it('an answer for another session fails', () => {
  const a = new Asks(); const h = a.hold('1', pr());
  expect(a.answer('2', { askId: h.id, behavior: 'allow' }).ok).toBe(false);
});
it('a failed decision keeps the ask pending', () => {
  const a = new Asks(); const h = a.hold('1', pr());
  expect(a.answer('1', { askId: h.id, behavior: 'allow', suggestion: 9 })).toEqual({ ok: false, reason: 'unknown suggestion' });
  expect(a.views('1')).toHaveLength(1);
});
it('matching PostToolUse releases with 204; a different input does not', async () => {
  const a = new Asks(); const h = a.hold('1', pr());
  a.onHook('1', { ...pr({ tool_input: { command: 'pwd' } }), hook_event_name: 'PostToolUse' });
  expect(a.views('1')).toHaveLength(1);
  a.onHook('1', { ...pr(), hook_event_name: 'PostToolUse' });
  expect(await h.done).toEqual({ status: 204 });
});
it.each(['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd'])('%s releases all asks of the session', async ev => {
  const a = new Asks(); const h1 = a.hold('1', pr()); const h2 = a.hold('1', pr({ agent_id: 'sub' })); const other = a.hold('2', pr());
  a.onHook('1', { session_id: 's', hook_event_name: ev });
  expect([await h1.done, await h2.done]).toEqual([{ status: 204 }, { status: 204 }]);
  expect(a.views('2')).toHaveLength(1); void other;
});
it('a new request from the same agent replaces the old one; another agent is kept', async () => {
  const a = new Asks(); const h1 = a.hold('1', pr()); a.hold('1', pr({ agent_id: 'sub' })); a.hold('1', pr({ tool_input: { command: 'pwd' } }));
  expect(await h1.done).toEqual({ status: 204 });
  expect(a.views('1').map(v => v.agentId)).toEqual(['sub', undefined]);
});
it('prune releases asks of dead sessions', async () => {
  const a = new Asks(); const h = a.hold('1', pr()); a.prune(new Set(['2']));
  expect(await h.done).toEqual({ status: 204 });
});
it('releases after ASK_HOLD_MS', async () => {
  vi.useFakeTimers(); const a = new Asks(); const h = a.hold('1', pr());
  vi.advanceTimersByTime(ASK_HOLD_MS); expect(await h.done).toEqual({ status: 204 }); vi.useRealTimers();
});
it('notifies on hold, answer and release', () => {
  const a = new Asks(); const fn = vi.fn(); a.onChange(fn);
  const h = a.hold('1', pr()); a.release(h.id); a.release(h.id);
  expect(fn).toHaveBeenCalledTimes(2);
});
```

Add to `store.test.ts` (using that file's existing store fixture helper):

```ts
it('publishes control and asks from deps, and touch() notifies when they change', () => {
  let asks: AskView[] = [];
  const store = /* fixture with one session, plus */ ({ asks: () => asks, control: () => 'tmux' as const });
  expect(store.views()[0]).toMatchObject({ control: 'tmux', asks: [] });
  const fn = vi.fn(); store.onChange(fn);
  asks = [{ id: 'a1', kind: 'permission', tool: 'Bash', summary: 'ls', input: {}, suggestions: [], at: 1 }];
  store.touch(); store.touch();
  expect(fn).toHaveBeenCalledTimes(1);
});
it('defaults to control none and no asks', () => { /* fixture without the deps */ expect(store.views()[0]).toMatchObject({ control: 'none', asks: [] }); });
it('resolveKey finds by session id, falls back to pid, and is undefined otherwise', () => { /* 'sess-1'→key; ('nope', pid)→key; ('nope')→undefined */ });
```

- [ ] **Step 2:** Run `npx vitest run packages/service/src/asks.test.ts packages/service/src/store.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `Asks`; add `resolveKey`, `touch`, `keys`, and the two view fields to `Store` (refactor `hook()` to use the same lookup as `resolveKey`).
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** `npm test`, commit `service: hold permission requests and publish them`.

---

### Task 3: `/ask` and `/answer` routes, control guard, `ask.sh`

**Files:**
- Create: `packages/service/assets/ask.sh`, `packages/service/src/install/ask.test.ts`
- Modify: `packages/service/src/http.ts`, `packages/service/src/http.test.ts`

**Interfaces:**
- Consumes: `Asks` (Task 2), `holdable` (Task 1), `Store.resolveKey`.
- Produces:
  - `ServerDeps` gains `asks?: Asks`.
  - `applyHook(...)` additionally calls `deps.asks?.onHook(key, p)` when the store resolves a key (this covers `/hook` and the spool replay).
  - `export function controlAllowed(req: IncomingMessage, port: number): boolean` — the three control-route conditions from Global Constraints; accepted origins are exactly `http://127.0.0.1:<port>` and `http://localhost:<port>`.
  - `POST /ask?ppid=N`: body parsed and validated like `/hook`. Always applies the event via `applyHook` (so state and `events.jsonl` behave as before). Responds 204 at once when the body is invalid, no session key resolves, `deps.asks` is absent, or `!holdable(p)`. Otherwise holds; if the client closes first, `asks.release(id)`; on outcome writes 200 + JSON body, or 204.
  - `POST /api/sessions/:key/answer`: 403 unless `controlAllowed`; body `Answer`; invalid JSON or shape → `{ok:false, reason:'bad request'}` (HTTP 200, like jump); else the result of `asks.answer(key, body)`; on `ok` also `store.markSeen(key)`.
- `ask.sh` (full text, since the exit-code handling is the point):

```sh
#!/bin/sh
# 0v5rvi5w: hold a permission request for the dashboard. Never affects the session.
exec 2>/dev/null
payload=$(cat)
dir="${XDG_STATE_HOME:-$HOME/.local/state}/0v5rvi5w"
out=$(printf '%s' "$payload" | curl -s --connect-timeout 0.5 -m 86400 -w '\n%{http_code}' \
  -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:__PORT__/ask?ppid=$PPID" 2>/dev/null)
rc=$?
if [ "$rc" -eq 7 ]; then
  # Service not running: keep the event for later, as hook.sh does.
  umask 077
  mkdir -p "$dir" 2>/dev/null
  spool="$dir/spool.jsonl"
  size=$(stat -c %s "$spool" 2>/dev/null || echo 0)
  [ "$size" -ge 1048576 ] && printf '' > "$spool" 2>/dev/null
  printf '{"at":%s,"event":%s}\n' "$(date +%s%3N)" "$(printf '%s' "$payload" | tr -d '\n')" >> "$spool" 2>/dev/null
elif [ "$rc" -eq 0 ] && [ "$(printf '%s' "$out" | tail -n 1)" = 200 ]; then
  printf '%s' "$out" | sed '$d'
fi
exit 0
```

- [ ] **Step 1: Write failing tests.** In `http.test.ts` (follow the file's existing server fixture; `ctl` = headers `{origin: 'http://127.0.0.1:<port>', 'x-0v5rvi5w': '1', 'content-type': 'application/json'}`):

```ts
it('/ask holds until answered and returns the decision', async () => {
  const pending = fetch(`${url}/ask`, { method: 'POST', body: JSON.stringify(permPayload) });
  await vi.waitFor(() => expect(asks.views(key)).toHaveLength(1));
  const r = await post(`/api/sessions/${key}/answer`, { askId: asks.views(key)[0].id, behavior: 'allow' }, ctl);
  expect(await r.json()).toEqual({ ok: true });
  const res = await pending;
  expect(res.status).toBe(200);
  expect((await res.json()).hookSpecificOutput.decision.behavior).toBe('allow');
});
it('/ask returns 204 when the tool then runs', async () => { /* hold, POST /hook PostToolUse same input → 204 */ });
it('/ask returns 204 at once for ExitPlanMode, an unknown session, and bad JSON', async () => { /* three requests, each 204, asks stay empty */ });
it('/ask still records the PermissionRequest in the store', async () => { /* view.state === 'blocked' while held */ });
it('releases the ask when the hook client disconnects', async () => { /* AbortController.abort(); waitFor views empty */ });
it('a second answer reports the request is gone', async () => { /* → {ok:false, reason:'request no longer pending'} */ });
it.each([
  ['no origin', { 'x-0v5rvi5w': '1', 'content-type': 'application/json' }],
  ['other local origin', { origin: 'http://127.0.0.1:9', 'x-0v5rvi5w': '1', 'content-type': 'application/json' }],
  ['missing header', { origin: OWN, 'content-type': 'application/json' }],
  ['form content type', { origin: OWN, 'x-0v5rvi5w': '1', 'content-type': 'application/x-www-form-urlencoded' }],
])('answer is refused with 403: %s', async (_n, headers) => { /* status 403, ask still pending */ });
it('answer marks the session seen', async () => { /* spy on store.markSeen */ });
```

In `install/ask.test.ts` (follow `hook.test.ts`: write the asset with `__PORT__` replaced into a temp dir, run it with `sh`, a throwaway `node:http` server as the service, `XDG_STATE_HOME` in the temp dir):

```ts
it('prints the body on 200 and exits 0', ...);            // stdout === '{"x":1}'
it('prints nothing on 204 and exits 0', ...);
it('prints nothing on 500 and exits 0', ...);
it('service down: exits 0 within 2 s, prints nothing, spools the event', ...);   // port with no listener
it('connection dropped mid-hold: exits 0, prints nothing, does NOT spool', ...); // server destroys the socket after receiving
it('sends ppid and the payload unchanged', ...);
```

- [ ] **Step 2:** Run `npx vitest run packages/service/src/http.test.ts packages/service/src/install/ask.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Add `ask.sh`; implement the routes and `controlAllowed` in `http.ts`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** `npm test`, commit `service: /ask hold route, answer route, ask.sh`.

---

### Task 4: Control routes, tmux typing, `/prompt` and `/interrupt`

**Files:**
- Create: `packages/service/src/tmux.ts`, `packages/service/src/tmux.test.ts`, `packages/service/src/control.ts`, `packages/service/src/control.test.ts`
- Modify: `packages/service/src/proctree.ts` (+ test), `packages/service/src/http.ts` (+ test)

**Interfaces:**
- Produces:

```ts
// proctree.ts
/** Controlling terminal of pid as a device path, e.g. '/dev/pts/7'; undefined when none or not a pts. */
export function ttyOf(pid: number): string | undefined;   // /proc/<pid>/stat field 7; major 136 → /dev/pts/<minor>
export function parseTtyNr(ttyNr: number): string | undefined;

// tmux.ts
export type Run = (cmd: string, args: string[], input?: string) => Promise<{ stdout: string }>;
export const SUBMIT_DELAY_MS = 150;
export const MAX_PROMPT = 100_000;
/** Strips ESC bytes, normalizes \r\n to \n, trims trailing newlines. */
export function cleanPrompt(text: string): string;
export class TmuxPanes {
  constructor(tmuxPath: string, run?: Run);
  /** Reloads `list-panes -a -F '#{pane_tty} #{pane_id}'`; any failure leaves the map empty. */
  refresh(): Promise<void>;
  paneForTty(tty: string): string | undefined;
}
export function tmuxTypist(tmuxPath: string, pane: string, run?: Run, sleep?: (ms: number) => Promise<void>): Typist;

// control.ts
export interface Typist { prompt(text: string): Promise<JumpResult>; interrupt(): Promise<JumpResult> }
export interface ControlDeps { store: Store; panes: TmuxPanes; tmuxPath: string; hub: ExtHub; ancestors: typeof ancestors; ttyOf: typeof ttyOf; run?: Run }
export class Control {
  constructor(deps: ControlDeps);
  routeOf(entry: RegistryEntry): ControlRoute;       // 'bg' kind → 'none'; tmux pane for ttyOf(pid) → 'tmux'; hub.windowForPid([pid, ...ancestors]) → 'vscode'; else 'none'
  typistFor(key: string): Typist | undefined;        // undefined for 'none' or unknown key
}
```

- `tmuxTypist.prompt`: `load-buffer -b 0v5rvi5w -` with the cleaned text on stdin; `paste-buffer -p -d -b 0v5rvi5w -t <pane>`; wait `SUBMIT_DELAY_MS`; `send-keys -t <pane> Enter`. `interrupt`: `send-keys -t <pane> Escape`. Any rejected `run` → `{ok:false, reason:'tmux command failed'}`.
- `Control.typistFor` returns the tmux typist for `tmux`; for `vscode` a typist that returns `{ok:false, reason:'VS Code typing not available'}` (Task 5 replaces it).
- HTTP: `ServerDeps` gains `control?: Pick<Control, 'typistFor'>`.
  - `POST /api/sessions/:key/prompt` body `{text: string}` and `POST …/interrupt` body `{}`; both 403 unless `controlAllowed`.
  - Failure reasons (HTTP 200, `{ok:false, reason}`): `'bad request'` (not JSON / `text` not a string); `'empty prompt'` (cleaned text empty); `'prompt too long'` (> `MAX_PROMPT`); `'session not found'`; `'answer the pending request first'` (prompt only, when `store` view has `asks.length > 0` or `state === 'blocked'`); `'no control route for this session'` (`typistFor` undefined); `'session is not working'` (interrupt only, state ≠ `working`).
  - On `ok` both call `store.markSeen(key)`.

- [ ] **Step 1: Write failing tests.**

`proctree.test.ts`: `parseTtyNr(34823) === '/dev/pts/7'` (34823 = 136<<8 | 7); `parseTtyNr(0) === undefined`; `parseTtyNr(1025) === undefined` (major 4).

`tmux.test.ts` with a recording fake `run`:

```ts
it('cleanPrompt strips ESC and the paste-end marker', () => {
  expect(cleanPrompt('a\x1b[201~b\r\nc\n\n')).toBe('a[201~b\nc');
});
it('prompt pastes bracketed then presses Enter', async () => {
  const r = await tmuxTypist('/bin/tmux', '%3', run, async () => {}).prompt('hi\nthere');
  expect(r).toEqual({ ok: true });
  expect(calls).toEqual([
    ['/bin/tmux', ['load-buffer', '-b', '0v5rvi5w', '-'], 'hi\nthere'],
    ['/bin/tmux', ['paste-buffer', '-p', '-d', '-b', '0v5rvi5w', '-t', '%3'], undefined],
    ['/bin/tmux', ['send-keys', '-t', '%3', 'Enter'], undefined],
  ]);
});
it('interrupt sends Escape', ...);                       // ['send-keys','-t','%3','Escape']
it('a failing tmux command gives a reason', ...);        // {ok:false, reason:'tmux command failed'}
it('panes: parses list output; missing tmux gives an empty map', async () => {
  // stdout '/dev/pts/7 %3\n/dev/pts/9 %4\n' → paneForTty('/dev/pts/9') === '%4'; rejected run → undefined
});
it('real tmux: typed text reaches the pane', async () => {   // skipped when `tmux` is not on PATH
  // start `tmux -L ovtest new-session -d -s t 'cat > <tmpfile>'`, typist with run bound to `-L ovtest`,
  // prompt('hello\nworld'), wait, file content === 'hello\nworld\n'; kill the test server in afterEach
});
```

`control.test.ts` with fakes: tmux pane present → `'tmux'`; no pane but hub window → `'vscode'`; both → `'tmux'`; neither → `'none'`; `kind: 'bg'` → `'none'`; `typistFor('missing') === undefined`.

`http.test.ts`: one test per failure reason above; prompt success calls the fake typist with the cleaned text and marks seen; interrupt success; both routes 403 without the control headers.

- [ ] **Step 2:** Run `npx vitest run packages/service/src/tmux.test.ts packages/service/src/control.test.ts packages/service/src/proctree.test.ts packages/service/src/http.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. The real `Run` uses `execFile` and writes `input` to the child's stdin.
- [ ] **Step 4:** Same command. Expected: PASS (the real-tmux test runs on this machine; tmux 3.8 is installed).
- [ ] **Step 5:** `npm test`, commit `service: control routes, tmux typing, prompt and interrupt`.

---

### Task 5: VS Code typing

**Files:**
- Modify: `packages/vscode-ext/src/protocol.ts` (+ test), `packages/vscode-ext/src/extension.ts`, `packages/vscode-ext/package.json` (version `0.0.2`), `packages/service/src/exthub.ts` (+ new `exthub.test.ts` cases or file), `packages/service/src/control.ts` (+ test)

**Interfaces:**
- Wire frames: service → extension `{type:'type', id, pid, text}`; extension → service `{type:'typed', id, ok}`.
- Produces:

```ts
// protocol.ts
export interface TypeRequest { id: string; pid: number; text: string }
export function parseType(raw: string): TypeRequest | undefined;      // text must be a string of 1..200_000 chars
export const typedReply = (id: string, ok: boolean) => string;
// exthub.ts
/** Sends raw text to the terminal owning one of `pids`; false on no window, no reply within 1 s, or ok:false. */
type(pids: number[], text: string): Promise<boolean>;
// control.ts
export function vscodeTypist(hub: ExtHub, pids: number[], sleep?: (ms: number) => Promise<void>): Typist;
```

- Extension: on a `type` frame, find the terminal by `processId` exactly as `show` does and call `terminal.sendText(req.text, false)`; reply `typed` with whether a terminal was found. It does not focus or reveal the terminal.
- `vscodeTypist.prompt`: `hub.type(pids, '\x1b[200~' + cleanPrompt(text) + '\x1b[201~')`, wait `SUBMIT_DELAY_MS`, `hub.type(pids, '\r')`. `interrupt`: `hub.type(pids, '\x1b')`. A false result → `{ok:false, reason:'VS Code did not respond'}`.
- `ExtHub`: generalize the `pending` map so `shown` and `typed` replies both resolve by id; `Control.typistFor` now returns `vscodeTypist` for route `vscode` with `pids = [pid, ...ancestors(pid)]`.

- [ ] **Step 1: Write failing tests.**

```ts
// protocol.test.ts
it('parses a type frame', () => expect(parseType('{"type":"type","id":"a","pid":5,"text":"x"}')).toEqual({ id: 'a', pid: 5, text: 'x' }));
it.each(['{"type":"type","id":"a","pid":5}', '{"type":"type","id":"a","pid":5,"text":""}', '{"type":"show","id":"a","pid":5}', 'nope'])
  ('rejects %s', raw => expect(parseType(raw)).toBeUndefined());
it('typedReply', () => expect(JSON.parse(typedReply('a', true))).toEqual({ type: 'typed', id: 'a', ok: true }));

// exthub test (real ws client against a hub on an ephemeral http server, as jump.test/ext tests do)
it('type() sends a frame and resolves true on typed ok', ...);
it('type() resolves false when the extension never replies (old version)', ...);   // within ~1 s; use fake timers
it('type() resolves false when no window owns the pid', ...);

// control.test.ts
it('vscode prompt sends a bracketed paste, then carriage return', async () => {
  // fake hub.type records texts → ['\x1b[200~hi\x1b[201~', '\r']
});
it('vscode interrupt sends ESC', ...);
it('a false from the hub gives "VS Code did not respond"', ...);
```

- [ ] **Step 2:** Run `npx vitest run packages/vscode-ext packages/service/src/exthub.test.ts packages/service/src/control.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement; then `npm run build -w packages/vscode-ext && npm run package -w packages/vscode-ext` and confirm `packages/vscode-ext/0v5rvi5w-0.0.2.vsix` exists (remove the 0.0.1 vsix so the installer's "latest" pick is unambiguous).
- [ ] **Step 4:** Same test command. Expected: PASS.
- [ ] **Step 5:** `npm test`, commit `vscode typing route`.

---

### Task 6: Panel controls

**Files:**
- Create: `packages/web/src/AskCard.tsx`, `packages/web/src/AskCard.test.tsx`, `packages/web/src/PromptBox.tsx`, `packages/web/src/PromptBox.test.tsx`
- Modify: `packages/web/src/api.ts`, `packages/web/src/Panel.tsx` (+ test), `packages/web/src/theme.css`, any test fixture building a `SessionView` (add `control: 'none', asks: []`)

**Interfaces:**
- Consumes: `SessionView.control`, `SessionView.asks`, `AskView`, `Answer`, the three routes.
- Produces in `api.ts` (each returns `JumpResult`; network failure → `{ok:false, reason:'service unreachable'}`; all send the three control headers — `Origin` is added by the browser, so set `X-0v5rvi5w: 1` and `Content-Type: application/json`):

```ts
export function answerAsk(key: string, a: Answer): Promise<JumpResult>;
export function sendPrompt(key: string, text: string): Promise<JumpResult>;
export function interrupt(key: string): Promise<JumpResult>;
```

- `AskCard({ sessionKey, ask })`:
  - permission: heading `Permission: <tool>`, the `summary` line, expandable JSON input (same pattern as `ToolLine`), buttons `Allow`, one per suggestion (its label), `Deny`. `Deny` reveals an optional message field and a `Confirm deny` button.
  - question: per question the header and text; options as toggle buttons (single-select: one active; multi-select: several) with descriptions; a free-text field `Other…` that, when non-empty, replaces the selection for that question. One question, single-select, no free text typed: clicking an option submits at once. Otherwise a `Submit` button, enabled when every question has an answer. Multi-select labels are joined with `', '`. A `Dismiss` button sends `behavior:'deny'`.
  - While a request is in flight the buttons are disabled; a failure reason shows inline under the card.
- `PromptBox({ view })`:
  - `control === 'none'`: no textarea; the text `No remote input for this terminal. Start the session with "0v5rvi5w claude" or in a VS Code terminal.` (the panel's existing jump button stays).
  - Otherwise a textarea, `Send`, and `■` (label `Interrupt`). Enter sends, Shift+Enter inserts a newline. The textarea and `Send` are disabled with the hint `Answer the request above first.` when `view.asks.length > 0 || view.state === 'blocked'`. `■` is enabled only when `view.state === 'working'`. The box clears on success and keeps the text on failure; the failure reason shows inline. Footer line `control: <route>`.
- `Panel`: renders one `AskCard` per `view.asks` entry above a `PromptBox`, both below the transcript scroller (they do not scroll away). The existing `waiting-line` stays for blocked sessions without asks.
- Styling: phase 1 Matrix tokens in `theme.css`; primary button = `Allow`/`Send`, `Deny` visually distinct.

- [ ] **Step 1: Write failing tests** (Preact Testing Library as in `Panel.test.tsx`, `vi.mock('./api')`):

```ts
// AskCard.test.tsx
it('Allow sends an allow answer', ...);                         // answerAsk('k', {askId:'a1', behavior:'allow'})
it('a suggestion button sends its index', ...);                 // {askId:'a1', behavior:'allow', suggestion: 1}
it('Deny needs confirm and carries the message', ...);          // {askId:'a1', behavior:'deny', message:'not now'}
it('single question, single select: clicking an option submits it', ...);   // answers {'Which fruit?':'Banana'}
it('multi-select joins labels with ", " on Submit', ...);       // {'Toppings?':'Cheese, Olives'}
it('free text replaces the selection', ...);
it('Submit is disabled until every question is answered', ...);
it('shows the failure reason and re-enables the buttons', ...); // answerAsk resolves {ok:false, reason:'request no longer pending'}
// PromptBox.test.tsx
it('Enter sends and clears; Shift+Enter does not send', ...);
it('keeps the text and shows the reason on failure', ...);
it('is disabled with a hint while a request is pending', ...);
it('interrupt is enabled only while working', ...);
it('control none shows the explanation and no textarea', ...);
// Panel.test.tsx
it('renders an AskCard per ask and the prompt box', ...);
```

- [ ] **Step 2:** Run `npx vitest run packages/web`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command. Expected: PASS. Then `npm run build -w packages/web` succeeds.
- [ ] **Step 5:** `npm test`, commit `web: answer cards and prompt box in the panel`.

---

### Task 7: `0v5rvi5w claude` wrapper

**Files:**
- Create: `packages/service/src/wrap.ts`, `packages/service/src/wrap.test.ts`
- Modify: `packages/service/src/cli.ts`

**Interfaces:**
- Produces:

```ts
export interface WrapPlan { cmd: string; args: string[] }   // one process to spawn with stdio inherited
/**
 * tmuxPath undefined (not installed) or env.TMUX set → { cmd: 'claude', args: claudeArgs }.
 * Otherwise a single tmux invocation that creates session `0v5-<pid>` in `cwd`, runs
 * `claude <claudeArgs>` in it without a shell, and attaches.
 */
export function planWrap(claudeArgs: string[], env: NodeJS.ProcessEnv, cwd: string, tmuxPath: string | undefined, pid: number): WrapPlan;
export function findOnPath(name: string, pathEnv?: string): string | undefined;
```

- Requirements for the tmux plan:
  - Options apply to that session only (`set-option -t`), never `-g`: `mouse on`, `status off`, `history-limit 50000`. The history limit must be in effect for the pane that runs `claude` (it is read when a pane is created, so the pane must be created after the option is set).
  - Every env var whose name starts with `CLAUDE_` or `ANTHROPIC_` is passed to the session with `-e NAME=value`; the working directory with `-c <cwd>`.
  - Arguments reach `claude` unchanged, including ones with spaces or quotes.
  - The tmux session ends when `claude` exits (no leftover shell or window).
- `cli.ts`: `0v5rvi5w claude [args…]` → `planWrap(process.argv.slice(3), process.env, process.cwd(), findOnPath('tmux'), process.pid)`, spawn with `stdio: 'inherit'`, exit with the child's exit code. When tmux is missing print `0v5rvi5w: tmux not found, running claude directly` to stderr first. Update the usage line to `usage: 0v5rvi5w serve | claude [args…] | install [--dry-run] | uninstall [--dry-run]`.

- [ ] **Step 1: Write failing tests** in `wrap.test.ts`:

```ts
it('runs claude directly when already inside tmux', () => {
  expect(planWrap(['--resume'], { TMUX: '/tmp/tmux-1/default,1,0' }, '/w', '/bin/tmux', 7)).toEqual({ cmd: 'claude', args: ['--resume'] });
});
it('runs claude directly when tmux is missing', () => {
  expect(planWrap(['-c'], {}, '/w', undefined, 7)).toEqual({ cmd: 'claude', args: ['-c'] });
});
it('plans one tmux command with session name, cwd and forwarded env', () => {
  const p = planWrap(['--model', 'x y'], { CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_X: '1', HOME: '/h' }, '/w', '/bin/tmux', 7);
  expect(p.cmd).toBe('/bin/tmux');
  expect(p.args).toEqual(expect.arrayContaining(['0v5-7', '/w', 'CLAUDE_CONFIG_DIR=/c', 'ANTHROPIC_X=1', 'x y']));
  expect(p.args.join(' ')).not.toContain('HOME=');
  expect(p.args).not.toContain('-g');
});
describe('real tmux', () => {   // skipped when tmux is not on PATH; uses `-L ovtest` by prefixing plan.args, a stub `claude` script first on PATH, detached (replace the final attach)
  it('the pane running claude has history-limit 50000, mouse on, status off', ...);
  it('passes arguments with spaces unchanged and CLAUDE_CONFIG_DIR to the process', ...);   // stub writes "$@" and $CLAUDE_CONFIG_DIR to a file
  it('the session is gone after claude exits', ...);
  it('uses this shell\'s CLAUDE_CONFIG_DIR even when the server was started with another', ...);
});
```

To keep the real-tmux tests possible, `planWrap` output must stay valid when the test inserts `-L ovtest` after `cmd` and drops the trailing attach; structure the args so attach is the last `;`-separated command.

- [ ] **Step 2:** Run `npx vitest run packages/service/src/wrap.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `wrap.ts` and the CLI command.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** `npm test`, commit `cli: 0v5rvi5w claude runs Claude Code inside tmux`.

---

### Task 8: Wiring, install, uninstall, README

**Files:**
- Modify: `packages/service/src/cli.ts`, `packages/service/src/install/settings.ts` (+ test), `packages/service/src/install/install.ts` (+ test), `README.md`, `docs/superpowers/specs/2026-11-30-remote-control-design.md` (status line → `implemented`)

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `settings.ts`: `addHooks(settings, command, askCommand)`; `PermissionRequest` gets exactly one group of ours: `{ hooks: [{ type: 'command', command: askCommand, timeout: 86400 }] }` (no `async`). `MARKERS = ['0v5rvi5w/hook.sh', '0v5rvi5w/ask.sh']`; a group is ours when a command includes either. `removeHooks` removes both kinds.
  - `install.ts`: writes `ask.sh` next to `hook.sh` (mode 0755, `__PORT__` replaced) and emits `write <path>`; passes both commands to `addHooks`; adds `Environment="OVERVIEW_TMUX=<path>"` to the unit's `[Service]` section when `opts.tmuxPath ?? findOnPath('tmux')` is defined, and emits `tmux found at <path>` or `tmux not found: prompts will work only in VS Code terminals`. `InstallOpts` gains `tmuxPath?: string | null` (`null` = force "not found" in tests). `uninstall` leaves `ask.sh` as the same no-op stub as `hook.sh`.
  - `cli.ts serve`: `const tmuxPath = process.env.OVERVIEW_TMUX ?? findOnPath('tmux') ?? 'tmux'`; builds `Asks`, `TmuxPanes`, `Control`; passes `asks: k => asks.views(k)` and `control: e => control.routeOf(e)` to the `Store`, and `asks`, `control` to `createServer`; `asks.onChange(() => store.touch())`; in the 1 s tick: `asks.prune(store.keys())`, and every second tick `void panes.refresh().then(() => store.touch())`; on `SIGTERM`/`SIGINT`: `asks.releaseAll()`, close the server, exit 0.
  - README: a "Control from the panel" section: what the buttons do; the routes table (tmux / VS Code / none); `0v5rvi5w claude [args]` with an optional alias example (`alias claude='0v5rvi5w claude'`) marked as the user's choice; the note that plan approval and bypass-mode questions are answered in the terminal; re-run `install` to upgrade.

- [ ] **Step 1: Write failing tests.**

```ts
// settings.test.ts
it('PermissionRequest uses the blocking ask command; other events keep the async hook', () => {
  const out = addHooks({}, '/x/0v5rvi5w/hook.sh', '/x/0v5rvi5w/ask.sh');
  expect(out.hooks.PermissionRequest).toEqual([{ hooks: [{ type: 'command', command: '/x/0v5rvi5w/ask.sh', timeout: 86400 }] }]);
  expect(out.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: '/x/0v5rvi5w/hook.sh', async: true, timeout: 5 }] }]);
});
it('upgrading replaces the phase 1 PermissionRequest entry and keeps foreign groups', ...);   // start from addHooks output of phase 1 shape + a foreign group
it('removeHooks removes both kinds', ...);
// install.test.ts
it('writes ask.sh with the port and mode 0755', ...);
it('dry run lists ask.sh and writes nothing', ...);
it('records the tmux path in the unit; reports when tmux is missing', ...);   // tmuxPath: '/opt/tmux' → unit contains Environment="OVERVIEW_TMUX=/opt/tmux"; tmuxPath: null → no line, warning emitted
it('uninstall leaves ask.sh as a no-op stub and removes its hook entry', ...);
```

- [ ] **Step 2:** Run `npx vitest run packages/service/src/install`. Expected: FAIL.
- [ ] **Step 3:** Implement settings, install, uninstall, the `serve` wiring and the README section.
- [ ] **Step 4:** `npm test` → all pass. `npm run build` → succeeds. `node packages/service/dist/cli.js install --dry-run` → lists `ask.sh`, both settings files, the 0.0.2 vsix and the tmux line, and changes nothing.
- [ ] **Step 5:** Commit `install: ask hook, tmux path, wiring; README`.

**Do not run the real `install`.** It changes the user's settings and restarts the live service; that happens after the final review, with Ben's go-ahead, followed by the manual acceptance list in the spec ("Testing"). If acceptance step 6 (VS Code typing) fails, stop and ask Ben; do not substitute another mechanism.
