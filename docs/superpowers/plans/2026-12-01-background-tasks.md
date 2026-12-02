# Background Tasks on the Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show on the board and in the side panel that a session is waiting on background work it launched, and keep it in Working while background agents run.

**Architecture:** The pure reducer in `packages/core` keeps a list of background tasks per session: added from the launch call's `PostToolUse` response, removed by a task notification (from the `UserPromptSubmit` hook or from lines appended to the transcript), by `TaskStop`, or by a stale guard. The store in `packages/service` reads appended transcript lines and agent output-file times on its existing poll, and publishes `background` and `held` on the session view. The web box shows a badge and a held style; the panel lists the tasks.

**Tech Stack:** TypeScript, npm workspaces (`core`, `service`, `web`), Preact, vitest (+ jsdom and @testing-library/preact in `web`).

**Spec:** `docs/superpowers/specs/2026-12-01-background-tasks-design.md`

## Global Constraints

- Work in this worktree (`.worktrees/background-tasks`, branch `feat/background-tasks`). Never touch the main checkout.
- Commit with `git commit -s`. No `Co-Authored-By` line and no AI attribution in commits.
- The `State` type does not change. "Held" is derived.
- Agents (and only agents, see Task 1) hold a session. Commands and monitors count in the badge only.
- Launches whose hook event carries `agent_id` are not tracked.
- Read the launch from `tool_response`, never from `tool_input.run_in_background`.
- `BG_AGENT_STALE_MS` = 30 minutes. Monitor grace past `expiresAt` = 1 minute. Commands and persistent monitors have no timeout.
- The reducer stays pure: no file access in `packages/core`.
- Exact copy: badge `⧗ N`; line `Waiting on 1 background agent` / `Waiting on N background agents`.
- Run one test file with `npx vitest run <path>` from the repo root; the whole suite with `npm test`; types with `npm run build`.

## Review Focus

1. A notification for a task that is not tracked (launched before a service restart, or already removed): ignored, nothing else changes.
2. The same end reported twice (hook and transcript), or the same launch event delivered twice: one task, one removal, no error.
3. A transcript read that lands mid-write (last line has no newline yet): the partial line is not consumed and is read whole next time.
4. A transcript that got shorter than the stored offset, or disappeared: no crash, the offset restarts at the new size.
5. A `tool_response` that is not the expected object (a string, `null`, an array), and a command label of many lines or thousands of characters: no task for the former; for the latter the label is the first line, cut to 80 characters.

Each has a test in the task that owns the code (Tasks 2, 3, 4).

---

### Task 1: Notification parsing and launch detection (core helpers)

**Files:**
- Create: `packages/core/src/background.ts`
- Create: `packages/core/src/background.test.ts`
- Modify: `packages/core/src/types.ts` (new types, `HookPayload.tool_response`)
- Modify: `packages/core/src/index.ts` (export `./background.js`)
- Create: `docs/superpowers/plans/2026-12-01-background-tasks-payloads.md` (what Step 1 found)

**Interfaces:**
- Produces (in `types.ts`):
  ```ts
  export type BgKind = 'agent' | 'command' | 'monitor';
  export interface BgTask {
    id: string; kind: BgKind; label: string; agentType?: string; startedAt: number;
    activity?: string; lastEventAt?: number; outputFile?: string; expiresAt?: number;
  }
  // HookPayload gains: tool_response?: unknown;
  // Tracked gains:     background?: BgTask[];
  ```
- Produces (in `background.ts`):
  ```ts
  export const BG_AGENT_STALE_MS = 30 * 60_000;
  export const BG_MONITOR_GRACE_MS = 60_000;
  export const BG_LABEL_MAX = 80;
  export function parseTaskNotification(text: string): { id: string; status?: string } | undefined;
  export function launchOf(p: HookPayload, at: number): BgTask | undefined;
  export function stopTargetOf(p: HookPayload): string | undefined;
  export function heldByBackground(s: Tracked): boolean;
  export function holdLine(tasks: BgTask[]): string;
  export function dropStale(tasks: BgTask[], at: number, blockedAgentId?: string): BgTask[];
  ```

- [ ] **Step 1: Capture the unverified payloads**

The dashboard service logs every hook of this session to `~/.local/state/0v5rvi5w/events.jsonl` as `{at, event}`; the session's transcript path is in each event's `transcript_path`.

1. Launch a background command (`sleep 300`, background), then stop it with the task-stop tool. In `events.jsonl` find the stop call's `PostToolUse`: record the tool name and the input field that holds the task id. In the transcript, look for a `queue-operation` `enqueue` line for that task id and record its `<status>` if there is one.
2. Start a monitor with a 5 second timeout on a command that prints nothing (`sleep 60`). Record whether a notification with a `<status>` follows the timeout.
3. Do not launch a workflow.

Write the findings (payload excerpts, one line each on what follows) to `docs/superpowers/plans/2026-12-01-background-tasks-payloads.md`.

Rulings fixed by this plan:
- **Workflows are left out** (no kind, no rule): a launch cannot be captured without the user opting into a workflow, and without a payload even the launch cannot be recognized. The README says so (Task 5).
- `stopTargetOf` returns the id from the field found in 1. If the stop tool cannot be captured, `stopTargetOf` reads `tool_input.task_id` for `tool_name === 'TaskStop'` and the payloads file says it is unverified.

- [ ] **Step 2: Write the failing tests** in `packages/core/src/background.test.ts`

```ts
const note = (id: string, status?: string) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n` +
  (status ? `<status>${status}</status>\n` : '<event>review-landed</event>\n') + '<summary>x</summary>\n</task-notification>';
const post = (tool: string, input: Record<string, unknown>, resp: unknown, extra = {}): HookPayload =>
  ({ session_id: 's', hook_event_name: 'PostToolUse', tool_name: tool, tool_input: input, tool_response: resp, ...extra });

test('parseTaskNotification: id and status', () => {
  expect(parseTaskNotification(note('b1', 'completed'))).toEqual({ id: 'b1', status: 'completed' });
  expect(parseTaskNotification(note('b1', 'failed'))).toEqual({ id: 'b1', status: 'failed' });
});
test('parseTaskNotification: a monitor event has no status', () => {
  expect(parseTaskNotification(note('m1'))).toEqual({ id: 'm1' });
});
test('parseTaskNotification: other text', () => {
  expect(parseTaskNotification('hello')).toBeUndefined();
  expect(parseTaskNotification('<agent-message from="a1">hi</agent-message>')).toBeUndefined();
  expect(parseTaskNotification('please explain <task-id>x</task-id>')).toBeUndefined(); // no wrapper at the start
});
test('launchOf: background command', () => {
  expect(launchOf(post('Bash', { command: 'npm run dev', description: 'Dev server' }, { stdout: '', backgroundTaskId: 'b7' }), 5))
    .toEqual({ id: 'b7', kind: 'command', label: 'Dev server', startedAt: 5 });
  expect(launchOf(post('Bash', { command: 'npm run dev' }, { backgroundTaskId: 'b7' }), 5)?.label).toBe('npm run dev');
});
test('launchOf: background agent', () => {
  expect(launchOf(post('Agent', { description: 'Review branch', subagent_type: 'general-purpose' },
    { isAsync: true, status: 'async_launched', agentId: 'a76', outputFile: '/t/a76.output' }), 5))
    .toEqual({ id: 'a76', kind: 'agent', label: 'Review branch', agentType: 'general-purpose', startedAt: 5, lastEventAt: 5, outputFile: '/t/a76.output' });
});
test('launchOf: monitor with and without a timeout', () => {
  expect(launchOf(post('Monitor', { description: 'CI checks' }, { taskId: 'm1', timeoutMs: 600000, persistent: false }), 5))
    .toEqual({ id: 'm1', kind: 'monitor', label: 'CI checks', startedAt: 5, expiresAt: 600005 });
  expect(launchOf(post('Monitor', { description: 'Logs' }, { taskId: 'm2', persistent: true, timeoutMs: 600000 }), 5)?.expiresAt).toBeUndefined();
});
test('launchOf: not a launch', () => {
  expect(launchOf(post('Bash', { command: 'ls' }, { stdout: 'a' }), 5)).toBeUndefined();              // foreground
  expect(launchOf(post('Agent', { description: 'x' }, { status: 'completed', agentId: 'a1' }), 5)).toBeUndefined(); // foreground agent
  expect(launchOf(post('Bash', {}, { backgroundTaskId: 'b7' }, { agent_id: 'a1' }), 5)).toBeUndefined(); // launched by a subagent
  expect(launchOf({ ...post('Bash', {}, { backgroundTaskId: 'b7' }), hook_event_name: 'PreToolUse' }, 5)).toBeUndefined();
});
test('review focus 5: odd responses give no task; long labels are cut', () => {
  for (const r of ['text', null, [], 7, { backgroundTaskId: 3 }, { isAsync: true }]) {
    expect(launchOf(post('Bash', { command: 'x' }, r), 5)).toBeUndefined();
    expect(launchOf(post('Agent', { description: 'x' }, r), 5)).toBeUndefined();
  }
  const t = launchOf(post('Bash', { command: 'a'.repeat(500) + '\nsecond' }, { backgroundTaskId: 'b' }), 5)!;
  expect(t.label).toHaveLength(BG_LABEL_MAX);
  expect(launchOf(post('Bash', { command: '\n  first\nsecond' }, { backgroundTaskId: 'b' }), 5)!.label).toBe('first');
});
test('heldByBackground: turn over and an agent runs', () => {
  const agent: BgTask = { id: 'a', kind: 'agent', label: 'x', startedAt: 0 };
  const cmd: BgTask = { id: 'b', kind: 'command', label: 'x', startedAt: 0 };
  const s = (state: State, background: BgTask[]) => ({ ...initial(0), state, background });
  expect(heldByBackground(s('done-unseen', [agent]))).toBe(true);
  expect(heldByBackground(s('idle', [cmd, agent]))).toBe(true);
  expect(heldByBackground(s('idle', [cmd]))).toBe(false);
  expect(heldByBackground(s('working', [agent]))).toBe(false);
  expect(heldByBackground(s('blocked', [agent]))).toBe(false);
  expect(heldByBackground(initial(0))).toBe(false);
});
test('holdLine counts agents only', () => {
  const a = (id: string): BgTask => ({ id, kind: 'agent', label: 'x', startedAt: 0 });
  expect(holdLine([a('1'), { id: 'c', kind: 'command', label: 'x', startedAt: 0 }])).toBe('Waiting on 1 background agent');
  expect(holdLine([a('1'), a('2')])).toBe('Waiting on 2 background agents');
});
test('dropStale', () => {
  const agent = (lastEventAt?: number): BgTask => ({ id: 'a', kind: 'agent', label: 'x', startedAt: 1000, lastEventAt });
  expect(dropStale([agent(1000)], 1000 + BG_AGENT_STALE_MS)).toHaveLength(1);
  expect(dropStale([agent(1000)], 1001 + BG_AGENT_STALE_MS)).toHaveLength(0);
  expect(dropStale([agent()], 1001 + BG_AGENT_STALE_MS)).toHaveLength(0);            // falls back to startedAt
  expect(dropStale([agent(1000)], 1001 + BG_AGENT_STALE_MS, 'a')).toHaveLength(1);   // blocked on this agent
  expect(dropStale([agent(1000)], 1001 + BG_AGENT_STALE_MS, 'other')).toHaveLength(0);
  const mon: BgTask = { id: 'm', kind: 'monitor', label: 'x', startedAt: 0, expiresAt: 5000 };
  expect(dropStale([mon], 5000 + BG_MONITOR_GRACE_MS)).toHaveLength(1);
  expect(dropStale([mon], 5001 + BG_MONITOR_GRACE_MS)).toHaveLength(0);
  const forever: BgTask[] = [{ id: 'c', kind: 'command', label: 'x', startedAt: 0 }, { id: 'p', kind: 'monitor', label: 'x', startedAt: 0 }];
  expect(dropStale(forever, 1e12)).toBe(forever);                                     // same array when nothing drops
});
```

Add a `stopTargetOf` test with the payload shape captured in Step 1 (a stop call gives the id; any other tool, or an event with `agent_id`, gives `undefined`).

- [ ] **Step 3: Run to verify it fails**

Run: `npx vitest run packages/core/src/background.test.ts`
Expected: FAIL, `background.js` cannot be resolved.

- [ ] **Step 4: Add the types to `types.ts`, implement `background.ts`, export it from `index.ts`**

- `parseTaskNotification` accepts only text that starts (after whitespace) with `<task-notification>`.
- `launchOf` returns a task only for `hook_event_name === 'PostToolUse'` without `agent_id`; ids must be non-empty strings. The label is the first non-empty trimmed line of the description (else of the command), cut to `BG_LABEL_MAX`; with neither, the tool name.
- `dropStale` returns the same array when nothing is dropped.

- [ ] **Step 5: Run to verify it passes**

Run: `npx vitest run packages/core/src/background.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/core/src docs/superpowers/plans/2026-12-01-background-tasks-payloads.md
git commit -s -m "feat(core): recognize background task launches and notifications (#13)"
```

---

### Task 2: Reducer tracks background tasks

**Files:**
- Modify: `packages/core/src/state.ts`
- Modify: `packages/core/src/types.ts` (`Ev`)
- Test: `packages/core/src/state.test.ts`

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces (in `Ev`):
  ```ts
  | { t: 'bg-ended'; at: number; ids: string[] }   // ends read from the transcript
  | { t: 'bg-alive'; at: number; ids: string[] }   // an agent's output file changed
  ```
  `Tracked.background` is `undefined` or a non-empty array, never `[]`.

- [ ] **Step 1: Write the failing tests** (append to `state.test.ts`; `hook` and `run` exist there)

```ts
const NOTE = (id: string, status = 'completed') =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>`;
const agentLaunch = (id: string, at: number) => hook('PostToolUse', at, { tool_name: 'Agent',
  tool_input: { description: 'Review', subagent_type: 'general-purpose' }, tool_response: { isAsync: true, agentId: id } });
const cmdLaunch = (id: string, at: number) => hook('PostToolUse', at, { tool_name: 'Bash',
  tool_input: { command: 'npm run dev' }, tool_response: { backgroundTaskId: id } });
const ids = (s: Tracked) => (s.background ?? []).map(t => t.id);

test('background: a launch is tracked and survives the end of the turn', () => {
  const s = run(hook('UserPromptSubmit', 10), agentLaunch('a1', 20), cmdLaunch('b1', 30), hook('Stop', 40));
  expect(ids(s)).toEqual(['a1', 'b1']);
  expect(s.state).toBe('done-unseen');
  expect(heldByBackground(s)).toBe(true);
});
test('background: the notification hook removes the task and starts the turn', () => {
  const s = run(hook('UserPromptSubmit', 10), cmdLaunch('b1', 30), hook('Stop', 40), hook('UserPromptSubmit', 50, { prompt: NOTE('b1') }));
  expect(s.background).toBeUndefined();
  expect(s).toMatchObject({ state: 'working', turnStartedAt: 50 });
});
test('background: a monitor event (no status) removes nothing', () => {
  const s = run(cmdLaunch('m1', 30), hook('UserPromptSubmit', 50, { prompt: '<task-notification>\n<task-id>m1</task-id>\n<event>x</event>\n</task-notification>' }));
  expect(ids(s)).toEqual(['m1']);
});
test('background: bg-ended removes the listed tasks', () => {
  const s = run(agentLaunch('a1', 20), agentLaunch('a2', 21), hook('Stop', 40));
  const one = reduce(s, { t: 'bg-ended', at: 50, ids: ['a1'] });
  expect(ids(one)).toEqual(['a2']);
  expect(heldByBackground(one)).toBe(true);
  const none = reduce(one, { t: 'bg-ended', at: 60, ids: ['a2'] });
  expect(none.background).toBeUndefined();
  expect(none.state).toBe('done-unseen');      // the hold ends; the real state shows
});
test('review focus 1: an end for an untracked task changes nothing', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40));
  expect(reduce(s, { t: 'bg-ended', at: 50, ids: ['zz'] })).toBe(s);
  expect(reduce(initial(0), { t: 'bg-ended', at: 50, ids: ['zz'] }).background).toBeUndefined();
});
test('review focus 2: duplicate launch and duplicate end', () => {
  const s = run(agentLaunch('a1', 20), agentLaunch('a1', 21), hook('Stop', 40));
  expect(ids(s)).toEqual(['a1']);
  const ended = reduce(reduce(s, { t: 'bg-ended', at: 50, ids: ['a1'] }), hook('UserPromptSubmit', 51, { prompt: NOTE('a1') }));
  expect(ended.background).toBeUndefined();
});
test('background: the stop tool removes its task', () => {
  // build the event from the payload captured in Task 1 and assert ids(s) no longer has the task
});
test('background: agent events update its activity and never start a turn', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40),
    hook('PreToolUse', 60, { tool_name: 'Read', tool_input: { file_path: '/x/store.ts' }, agent_id: 'a1' }),
    hook('PostToolUse', 70, { tool_name: 'Read', agent_id: 'a1' }));
  expect(s.state).toBe('done-unseen');
  expect(s.background![0]).toMatchObject({ lastEventAt: 70 });
  expect(s.background![0].activity).toContain('store.ts');
});
test('background: bg-alive refreshes lastEventAt', () => {
  const s = reduce(run(agentLaunch('a1', 20)), { t: 'bg-alive', at: 900, ids: ['a1', 'zz'] });
  expect(s.background![0].lastEventAt).toBe(900);
});
test('background: a silent agent is dropped on tick after 30 minutes, a command never', () => {
  const s = run(agentLaunch('a1', 20), cmdLaunch('b1', 30), hook('Stop', 40));
  expect(ids(reduce(s, { t: 'tick', at: 20 + BG_AGENT_STALE_MS }))).toEqual(['a1', 'b1']);
  expect(ids(reduce(s, { t: 'tick', at: 21 + BG_AGENT_STALE_MS }))).toEqual(['b1']);
});
test('background: an agent the session is blocked on is not dropped', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40),
    hook('PermissionRequest', 50, { tool_name: 'Bash', tool_input: { command: 'x' }, agent_id: 'a1' }));
  expect(s.state).toBe('blocked');
  expect(ids(reduce(s, { t: 'tick', at: 51 + BG_AGENT_STALE_MS }))).toEqual(['a1']);
});
test('background: a new turn while an agent runs keeps the task, and the hold returns after it', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40), hook('UserPromptSubmit', 50, { prompt: 'hi' }));
  expect(s.state).toBe('working'); expect(heldByBackground(s)).toBe(false); expect(ids(s)).toEqual(['a1']);
  expect(heldByBackground(reduce(s, hook('Stop', 60)))).toBe(true);
});
test('background: a launch by a subagent is not tracked', () => {
  const s = run(hook('PostToolUse', 20, { tool_name: 'Bash', tool_input: {}, tool_response: { backgroundTaskId: 'b' }, agent_id: 'a9' }));
  expect(s.background).toBeUndefined();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/core/src/state.test.ts`
Expected: the new tests FAIL (no `background` on the result; `bg-ended` is not an event); the existing ones pass.

- [ ] **Step 3: Implement in `state.ts`**

- In `reduce`, for a hook event: first apply the background rules to the list (add from `launchOf`; remove for `stopTargetOf`; remove for a `UserPromptSubmit` prompt that parses to a notification with a status; for `PreToolUse`/`PostToolUse`/`PostToolUseFailure` with an `agent_id` equal to a tracked id set `lastEventAt`, and on `PreToolUse` also `activity` via `describe`). Then run `reduceHook` as today on the result. The existing state rules do not change.
- `bg-ended`: remove the ids; return the same object when none matched.
- `bg-alive`: set `lastEventAt` for matching ids.
- `tick`: `dropStale(list, at, s.state === 'blocked' ? s.blocked?.agentId : undefined)`, for hooked and unhooked sessions alike, then the existing reconcile.
- Keep `background` `undefined` when the list is empty.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/core`
Expected: PASS, all files.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src
git commit -s -m "feat(core): track background tasks per session in the reducer (#13)"
```

---

### Task 3: Service reads ends and signs of life, and publishes them

**Files:**
- Create: `packages/service/src/bgwatch.ts`
- Create: `packages/service/src/bgwatch.test.ts`
- Modify: `packages/service/src/store.ts` (`Rec`, `hook`, `refresh`, `SessionView`, `view`)
- Test: `packages/service/src/store.test.ts`

**Interfaces:**
- Consumes: `Ev` `bg-ended` / `bg-alive`, `heldByBackground`, `holdLine`, `parseTaskNotification`, `BgTask`.
- Produces (in `bgwatch.ts`):
  ```ts
  /** Whole lines appended since `offset`; the returned offset is where the next read starts. */
  export function readAppended(path: string, offset: number): { lines: string[]; offset: number };
  /** Task ids of the notifications with a status among transcript lines. */
  export function endedIds(lines: string[]): string[];
  export const sizeOf: (path: string) => number;   // 0 when missing
  export const mtimeOf: (path: string) => number;  // 0 when missing
  ```
- Produces (on `SessionView`, both required):
  ```ts
  background: BgTaskView[];   // [] when none
  held: boolean;
  export interface BgTaskView { id: string; kind: BgKind; label: string; agentType?: string; startedAt: number; activity?: string }
  ```

- [ ] **Step 1: Write the failing tests for `bgwatch.ts`**

```ts
const line = (op: string, content: string) => JSON.stringify({ type: 'queue-operation', operation: op, content });
const NOTE = (id: string, status?: string) => `<task-notification>\n<task-id>${id}</task-id>\n${status ? `<status>${status}</status>\n` : ''}</task-notification>`;

test('endedIds: enqueued notifications with a status', () => {
  expect(endedIds([
    line('enqueue', NOTE('a1', 'completed')), line('remove', NOTE('a1', 'completed')),
    line('enqueue', NOTE('m1')),                                  // monitor event
    line('enqueue', NOTE('b2', 'failed')),
    JSON.stringify({ type: 'user', message: { content: NOTE('zz', 'completed') } }),
    'not json', '',
  ])).toEqual(['a1', 'b2']);
});
test('readAppended: only what was added since the offset', () => {
  writeFileSync(f, 'one\ntwo\n');
  expect(readAppended(f, 0)).toEqual({ lines: ['one', 'two'], offset: 8 });
  appendFileSync(f, 'three\n');
  expect(readAppended(f, 8)).toEqual({ lines: ['three'], offset: 14 });
  expect(readAppended(f, 14)).toEqual({ lines: [], offset: 14 });
});
test('review focus 3: a partial last line waits for its newline', () => {
  writeFileSync(f, 'one\ntw');
  expect(readAppended(f, 0)).toEqual({ lines: ['one'], offset: 4 });
  appendFileSync(f, 'o\n');
  expect(readAppended(f, 4)).toEqual({ lines: ['two'], offset: 8 });
});
test('review focus 4: a shorter or missing file restarts the offset', () => {
  writeFileSync(f, 'ab\n');
  expect(readAppended(f, 500)).toEqual({ lines: [], offset: 3 });
  expect(readAppended(join(dir, 'missing'), 500)).toEqual({ lines: [], offset: 0 });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/service/src/bgwatch.test.ts`
Expected: FAIL, `bgwatch.js` cannot be resolved.

- [ ] **Step 3: Implement `bgwatch.ts`**

`readAppended` splits on `\n`, decodes UTF-8 from whole lines only (cut at the last newline byte before decoding), and never throws.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/service/src/bgwatch.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing store tests** (append to `store.test.ts`; `mk`, `entry`, `hook`, `transcript`, `clock`, `dir` exist there)

```ts
const tpath = (sid = 's-11') => join(dir, 'projects', 'p', `${sid}.jsonl`);
const agentLaunch = (id: string, outputFile?: string) => hook('PostToolUse', { tool_name: 'Agent',
  tool_input: { description: 'Review branch', subagent_type: 'general-purpose' }, tool_response: { isAsync: true, agentId: id, outputFile } });
const cmdLaunch = (id: string) => hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm run dev' }, tool_response: { backgroundTaskId: id } });
const enqueue = (id: string, status = 'completed') => JSON.stringify({ type: 'queue-operation', operation: 'enqueue',
  content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>` }) + '\n';
const held = () => { const s = mk(); entries = [entry()]; transcript('s-11', 500); s.refresh();
  s.hook(hook('UserPromptSubmit'), clock); s.hook(agentLaunch('a1'), clock); s.hook(hook('Stop', { last_assistant_message: 'Launched.' }), clock += 10); return s; };

test('background: no tasks gives an empty list and no hold', () => {
  const s = mk(); entries = [entry()]; s.refresh();
  expect(s.views()[0]).toMatchObject({ background: [], held: false });
});
test('background: a session waiting on an agent is held in Working', () => {
  const v = held().views()[0];
  expect(v).toMatchObject({ state: 'done-unseen', column: 'working', held: true, line: 'Waiting on 1 background agent', since: clock });
  expect(v.background).toEqual([{ id: 'a1', kind: 'agent', label: 'Review branch', agentType: 'general-purpose', startedAt: clock - 10 }]);
});
test('background: a command only counts in the badge', () => {
  const s = mk(); entries = [entry()]; s.refresh();
  s.hook(hook('UserPromptSubmit'), clock); s.hook(cmdLaunch('b1'), clock); s.hook(hook('Stop', { last_assistant_message: 'Up.' }), clock);
  expect(s.views()[0]).toMatchObject({ column: 'waiting', held: false, line: 'Up.' });
  expect(s.views()[0].background).toHaveLength(1);
});
test('background: an end appended to the transcript releases the hold on the next refresh', () => {
  const s = held();
  appendFileSync(tpath(), enqueue('a1'));
  s.refresh();
  expect(s.views()[0]).toMatchObject({ background: [], held: false, column: 'waiting', state: 'done-unseen', line: 'Launched.' });
});
test('background: lines written before the launch are not read as ends', () => {
  const s = mk(); entries = [entry()]; transcript('s-11', 500);
  appendFileSync(tpath(), enqueue('a1'));          // an older run of the same id
  s.refresh(); s.hook(agentLaunch('a1'), clock); s.refresh();
  expect(s.views()[0].background).toHaveLength(1);
});
test('background: a growing output file keeps a silent agent alive', () => {
  const out = join(dir, 'a1.output'); writeFileSync(out, 'x');
  const s = mk(); entries = [entry()]; transcript('s-11', 500); s.refresh();
  s.hook(agentLaunch('a1', out), clock); s.refresh();
  clock += 29 * 60_000; utimesSync(out, new Date(clock), new Date(clock)); s.refresh();
  clock += 29 * 60_000; s.refresh();
  expect(s.views()[0].background).toHaveLength(1);   // 58 min since launch, 29 since the last write
  clock += 2 * 60_000; s.refresh();
  expect(s.views()[0].background).toHaveLength(0);
});
test('review focus 4: a transcript that disappears while tasks run does not break the refresh', () => {
  const s = held(); rmSync(tpath());
  expect(() => s.refresh()).not.toThrow();
  expect(s.views()[0].held).toBe(true);
});
test('background: opening a held session marks it seen like a finished one', () => {
  const s = held(); s.markSeen('11');
  expect(s.views()[0]).toMatchObject({ state: 'idle', column: 'working', held: true });
});
```

- [ ] **Step 6: Run to verify it fails**

Run: `npx vitest run packages/service/src/store.test.ts`
Expected: the new tests FAIL (`background` / `held` missing on the view); the existing ones pass.

- [ ] **Step 7: Implement in `store.ts`**

- `Rec` gains `bg?: { offset: number; mtimes: Map<string, number> }`.
- In `hook()`, right after the reduce: if the session now has tasks and `rec.bg` is unset, set it with `offset = sizeOf(transcript path)` (0 when the path is unknown). If it has no tasks, clear `rec.bg`.
- In `refresh()`, for each existing record with tasks, before the tick: `readAppended` from `rec.bg.offset` (store the new offset), feed `bg-ended` when `endedIds` is not empty; for each agent with an `outputFile`, compare `mtimeOf` with the remembered one (the first look only remembers) and feed `bg-alive` for the changed ones. Clear `rec.bg` when the list empties. A session id change on the record (`rec.path` reset) also resets `rec.bg`.
- In `view()`: `background` (the six view fields only), `held = heldByBackground(t)`; when held, `column: 'working'`, `line: holdLine(t.background)`, `since: t.lastTurnEndedAt ?? t.stateSince`. `state` is unchanged.

- [ ] **Step 8: Run to verify it passes**

Run: `npx vitest run packages/service`
Expected: PASS, all files. Other service tests that build a `SessionView` literal may need the two new fields; `npm run build` shows them.

- [ ] **Step 9: Commit**

```bash
git add packages/service/src
git commit -s -m "feat(service): publish background tasks and hold sessions that wait on agents (#13)"
```

---

### Task 4: Badge and held style on the box

**Files:**
- Modify: `packages/web/src/Box.tsx`, `packages/web/src/format.ts`, `packages/web/src/theme.css`
- Test: `packages/web/src/Box.test.tsx`, `packages/web/src/format.test.ts` (create if absent)
- Modify: every web test fixture that builds a `SessionView` (add `background: [], held: false`)

**Interfaces:**
- Consumes: `SessionView.background`, `SessionView.held`, `BgTaskView`.
- Produces (in `format.ts`):
  ```ts
  /** One tooltip line per task: "general-purpose: Review branch", "command: npm run dev", "monitor: CI checks". */
  export function bgTitle(tasks: BgTaskView[]): string;   // lines joined with '\n'; an agent without a type uses "agent"
  ```

- [ ] **Step 1: Write the failing tests**

```ts
// Box.test.tsx
const agent = { id: 'a1', kind: 'agent' as const, label: 'Review branch', agentType: 'general-purpose', startedAt: 0 };
const cmd = { id: 'b1', kind: 'command' as const, label: 'npm run dev', startedAt: 0 };
describe('Box background tasks', () => {
  it('no badge without tasks', () => {
    expect(box(view).querySelector('.bg')).toBeNull();
  });
  it('badge counts all kinds and lists them in the tooltip', () => {
    const el = box({ ...view, background: [agent, cmd] }).querySelector('.box-top .bg')!;
    expect(el.textContent).toBe('⧗ 2');
    expect(el.getAttribute('title')).toBe('general-purpose: Review branch\ncommand: npm run dev');
    expect(el.getAttribute('aria-label')).toBe('2 background tasks');
  });
  it('a held box is marked and shows the waiting line with the time since the turn ended', () => {
    const c = box({ ...view, state: 'done-unseen', column: 'working', held: true, background: [agent],
      line: 'Waiting on 1 background agent', since: -65_000 });
    expect(c.querySelector('.box')!.classList.contains('held')).toBe(true);
    expect(c.querySelector('.line')!.firstChild!.textContent).toBe('Waiting on 1 background agent · 1m');
  });
  it('a box with only a command is not marked held', () => {
    expect(box({ ...view, background: [cmd] }).querySelector('.box')!.classList.contains('held')).toBe(false);
  });
});
```

The `· 1m` text is `ago(65_000)`; check `ago` in `format.ts` and use its real output for 65 seconds.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/web/src/Box.test.tsx`
Expected: FAIL, no `.bg` element (after adding the two fields to the fixture so it compiles).

- [ ] **Step 3: Implement**

- `bgTitle` in `format.ts`; `boxLine` returns `` `${v.line} · ${ago(now - v.since)}` `` when `v.held`, before the switch.
- `Box.tsx`: class ` held` when `view.held`; in `.box-top`, before the jump button, `<span class="bg" title={bgTitle(...)} aria-label="N background task(s)">⧗ N</span>` when the list is not empty (singular "1 background task").
- `theme.css`: `.box .bg` dim and non-shrinking; `.box.held` quieter than a working box (dimmed text, no working accent), using existing theme variables.
- Add `background: [], held: false` to the other web fixtures.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/web`
Expected: PASS, all files.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src
git commit -s -m "feat(web): background task badge and held style on session boxes (#13)"
```

---

### Task 5: Task list in the panel, spinner while held, README

**Files:**
- Create: `packages/web/src/Background.tsx`, `packages/web/src/Background.test.tsx`
- Modify: `packages/web/src/Panel.tsx`, `packages/web/src/useWorking.ts`, `packages/web/src/theme.css`, `README.md`
- Test: `packages/web/src/Panel.test.tsx`

**Interfaces:**
- Consumes: `BgTaskView`, `elapsed(ms)` from `working.ts`, `Working`, `useWorking`.
- Produces:
  ```tsx
  export function Background({ tasks, now }: { tasks: BgTaskView[]; now: number }): JSX.Element | null;
  ```

- [ ] **Step 1: Write the failing tests**

```tsx
// Background.test.tsx
it('renders nothing without tasks', () => {
  expect(render(<Background tasks={[]} now={0} />).container.firstChild).toBeNull();
});
it('one row per task: label, running time, and the agent activity', () => {
  render(<Background now={75_000} tasks={[
    { id: 'a1', kind: 'agent', label: 'Review branch', agentType: 'general-purpose', startedAt: 0, activity: 'Reading store.ts' },
    { id: 'b1', kind: 'command', label: 'npm run dev', startedAt: 70_000 }]} />);
  const rows = within(screen.getByRole('list', { name: 'Background tasks' })).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain('Review branch');
  expect(rows[0].textContent).toContain('1m 15s');
  expect(rows[0].textContent).toContain('Reading store.ts');
  expect(rows[1].textContent).toContain('npm run dev');
  expect(rows[1].textContent).toContain('5s');
});

// Panel.test.tsx, inside describe('working spinner') (its helpers: live, draw, flush, status, T0)
const agentTask = { id: 'a1', kind: 'agent' as const, label: 'Review branch', startedAt: T0 - 60_000 };
it('held: the spinner shows the waiting line and the task list sits above the prompt box', async () => {
  render(draw({ ...live, state: 'done-unseen', column: 'working', held: true, background: [agentTask],
    line: 'Waiting on 1 background agent', since: T0 - 30_000 }));
  await flush();
  expect(status()?.textContent).toContain('Waiting on 1 background agent');
  expect(status()?.textContent).toContain('30s');
  const list = screen.getByRole('list', { name: 'Background tasks' });
  expect(list.closest('.panel-foot')).not.toBeNull();
  expect(list.compareDocumentPosition(screen.getByRole('textbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it('not held with a background command: the list shows, the spinner does not', async () => {
  render(draw({ ...live, background: [{ id: 'b1', kind: 'command', label: 'npm run dev', startedAt: T0 }] }));
  await flush();
  expect(status()).toBeNull();
  expect(screen.getByRole('list', { name: 'Background tasks' })).toBeTruthy();
});
it('held: no interrupt button, and a prompt can be sent', async () => {
  render(draw({ ...live, state: 'idle', column: 'working', held: true, background: [agentTask], line: 'Waiting on 1 background agent' }));
  await flush();
  expect(screen.queryByLabelText('Interrupt')).toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
});
```

If an idle session shows the interrupt button today, drop that assertion and keep the textbox one: the rule is "as for the underlying state".

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/web/src/Background.test.tsx packages/web/src/Panel.test.tsx`
Expected: FAIL, `Background` cannot be resolved; in the panel, no status element while held.

- [ ] **Step 3: Implement**

- `Background.tsx`: `<ul class="bg-list" aria-label="Background tasks">`, one `<li>` per task: label, `elapsed(now - startedAt)`, and the activity when present.
- `Panel.tsx`: render `<Background tasks={view.background} now={now} />` in `.panel-foot` above the prompt box.
- `useWorking.ts`: `shown` is `{ label: view.line, startedAt: view.since }` also when `view.held` (same branch as `working`).
- `theme.css`: `.bg-list` dim, small, `max-height: 6.5em; overflow-y: auto;`, long labels cut with an ellipsis.
- `README.md`, after the working-spinner paragraph: what the badge and the hold mean; that only background agents hold a session; that commands and monitors only count in the badge and a stopped one may keep its badge until the session ends (adjust to what Task 1 found); that workflows are not tracked; that tasks launched before a service restart are not shown.

- [ ] **Step 4: Run the whole suite and the build**

Run: `npm test && npm run build`
Expected: all tests pass; the build ends without type errors.

- [ ] **Step 5: Check in the real dashboard**

Start this branch's service and web on spare ports (as the earlier branches did, never the user's running instance), launch a background agent from a test session, and confirm: the box moves to Working with the badge and the waiting line when the turn ends, the panel lists the agent with its activity, and the hold clears when it finishes.
Expected: all four observed. If the environment cannot run it, say so in the final message instead of claiming it.

- [ ] **Step 6: Commit**

```bash
git add packages/web/src README.md
git commit -s -m "feat(web): background task list in the side panel (#13)"
```
