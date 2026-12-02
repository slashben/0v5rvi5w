import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RegistryEntry } from './registry.js';
import { SeenFile } from './seen.js';
import type { AskView } from '@0v5rvi5w/core';
import { Store } from './store.js';
import { hashColor } from './colors.js';

let dir: string;
let seenPath: string;
let entries: RegistryEntry[];
let clock: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'store-'));
  seenPath = join(dir, 'state', 'seen.json');
  entries = [];
  clock = 100_000;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
  pid: 11, sessionId: 's-11', cwd: '/w/proj', kind: 'interactive', status: 'idle',
  statusUpdatedAt: 1000, configDir: dir, ...over,
});
const mk = () => new Store({ scan: () => entries, seen: new SeenFile(seenPath), now: () => clock });
const transcript = (sessionId: string, atMs: number, text = 'done') => {
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
  writeFileSync(join(dir, 'projects', 'p', `${sessionId}.jsonl`), JSON.stringify({
    type: 'assistant', uuid: 'a1', timestamp: new Date(atMs).toISOString(),
    message: { content: [{ type: 'text', text }] },
  }) + '\n');
};
const hook = (name: string, extra: Record<string, unknown> = {}, sid = 's-11') =>
  ({ session_id: sid, hook_event_name: name, ...extra }) as any;

test('session appears from registry, disappears when entry goes away', () => {
  const s = mk();
  entries = [entry()];
  s.refresh();
  expect(s.views()).toHaveLength(1);
  expect(s.views()[0]).toMatchObject({ key: '11', name: 'proj', folder: 'proj', state: 'idle', column: 'idle' });
  entries = [];
  s.refresh();
  expect(s.views()).toEqual([]);
});

test('workspace colors: sessions in one workspace share a color, different workspaces never do', () => {
  // Two workspace paths whose hashes collide.
  const paths: string[] = [];
  for (let i = 0; paths.length < 2; i++) if (hashColor(`/w/${i}`) === hashColor('/w/0')) paths.push(`/w/${i}`);
  entries = [
    entry({ pid: 1, sessionId: 's-1', cwd: paths[0] }),
    entry({ pid: 2, sessionId: 's-2', cwd: paths[0] }),
    entry({ pid: 3, sessionId: 's-3', cwd: paths[1] }),
  ];
  const s = mk();
  s.refresh();
  const color = (key: string) => s.views().find(v => v.key === key)!.color;
  expect(color('1')).toBe(color('2'));
  expect(color('3')).not.toBe(color('1'));
  expect(s.views().some(v => v.colorShared)).toBe(false);
  const kept = color('3');
  entries = entries.slice(2);
  s.refresh();
  expect(color('3')).toBe(kept);
});

test('first run: already-finished sessions are idle, not done-unseen', () => {
  transcript('s-11', 5000);
  entries = [entry()];
  const s = mk();
  s.refresh();
  expect(s.views()[0].state).toBe('idle');
  expect(JSON.parse(readFileSync(seenPath, 'utf8'))).toHaveProperty('s-11');
});

test('second run: idle session finished after its seenAt is done-unseen', () => {
  mkdirSync(join(dir, 'state'));
  writeFileSync(seenPath, JSON.stringify({ 's-11': 4000 }));
  transcript('s-11', 5000, 'all finished');
  entries = [entry()];
  const s = mk();
  s.refresh();
  expect(s.views()[0]).toMatchObject({ state: 'done-unseen', column: 'waiting', line: 'all finished', since: 5000 });
});

test('hook for unknown session returns false and adds nothing', () => {
  const s = mk();
  expect(s.hook(hook('UserPromptSubmit', {}, 'zzz'), clock)).toBe(false);
  expect(s.hook(hook('UserPromptSubmit', {}, 'zzz'), clock, 999)).toBe(false);
  expect(s.views()).toEqual([]);
});

test('hook falls back to a known pid', () => {
  entries = [entry()];
  const s = mk();
  s.refresh();
  expect(s.hook(hook('UserPromptSubmit', {}, 'other-id'), clock, 11)).toBe(true);
  expect(s.views()[0]).toMatchObject({ state: 'working', hooked: true });
});

test('permission hook → view.column waiting, blockedKind permission, line is the tool description', () => {
  entries = [entry({ status: 'busy' })];
  const s = mk();
  s.refresh();
  s.hook(hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls -la' } }), clock);
  const v = s.views()[0];
  expect(v.column).toBe('waiting');
  expect(v.blockedKind).toBe('permission');
  expect(v.line).toContain('ls -la');
});

test('Stop then markSeen → idle, and persists across a new Store on the same seen file', () => {
  entries = [entry({ status: 'busy', statusUpdatedAt: 2000 })];
  const s = mk();
  s.refresh();
  clock += 10;
  s.hook(hook('Stop', { last_assistant_message: 'finished it' }), clock);
  expect(s.views()[0]).toMatchObject({ state: 'done-unseen', line: 'finished it' });
  clock += 10;
  s.markSeen('11');
  expect(s.views()[0].state).toBe('idle');
  entries = [entry({ status: 'idle', statusUpdatedAt: 2500 })];
  const s2 = mk();
  s2.refresh();
  expect(s2.views()[0].state).toBe('idle');
});

test('B1: SessionEnd matched only by pid fallback does not remove the session', () => {
  entries = [entry()];
  const s = mk();
  s.refresh();
  expect(s.hook(hook('SessionEnd', {}, 'other-id'), clock, 11)).toBe(false);
  expect(s.views()).toHaveLength(1);
});

test('B2: hook for a session not yet scanned triggers one refresh and is applied', () => {
  const s = mk();
  entries = [entry()];
  expect(s.hook(hook('UserPromptSubmit'), clock)).toBe(true);
  expect(s.views()[0]).toMatchObject({ state: 'working', hooked: true });
});

test('B5: a first run with zero sessions still creates seen.json (0600), so the next start is not a first run', () => {
  const s = mk();
  s.refresh();
  expect(statSync(seenPath).mode & 0o777).toBe(0o600);
  expect(new SeenFile(seenPath).firstRun).toBe(false);
});

test('B5: hooks with an unchanged transcript_path keep the transcript cache', () => {
  const t = join(dir, 't.jsonl');
  writeFileSync(t, '');
  const tail = vi.fn(() => []);
  entries = [entry()];
  const s = new Store({ scan: () => entries, seen: new SeenFile(seenPath), now: () => clock, tail });
  s.refresh();
  s.hook(hook('UserPromptSubmit', { transcript_path: t }), clock);
  s.transcript('11');
  const n = tail.mock.calls.length;
  s.hook(hook('PreToolUse', { transcript_path: t, tool_name: 'Read' }), clock);
  s.transcript('11');
  expect(tail.mock.calls.length).toBe(n);
  const t2 = join(dir, 't2.jsonl');
  writeFileSync(t2, '');
  s.hook(hook('PreToolUse', { transcript_path: t2, tool_name: 'Read' }), clock);
  s.transcript('11');
  expect(tail.mock.calls.length).toBe(n + 1);
});

test('SessionEnd removes the session immediately', () => {
  entries = [entry()];
  const s = mk();
  s.refresh();
  expect(s.hook(hook('SessionEnd'), clock)).toBe(true);
  expect(s.views()).toEqual([]);
});

test('killed session: entry gone on next refresh → removed', () => {
  entries = [entry({ status: 'busy' })];
  const s = mk();
  s.refresh();
  entries = [];
  s.refresh();
  expect(s.views()).toEqual([]);
  expect(s.entry('11')).toBeUndefined();
});

test('service restart mid-turn: registry busy → working', () => {
  entries = [entry({ status: 'busy', statusUpdatedAt: 7000 })];
  const s = mk();
  s.refresh();
  expect(s.views()[0]).toMatchObject({ state: 'working', column: 'working', hooked: false, line: 'Thinking…', since: 7000 });
});

test('unhooked working session shows the last tool from the transcript', () => {
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
  writeFileSync(join(dir, 'projects', 'p', 's-11.jsonl'), JSON.stringify({
    type: 'assistant', uuid: 'a1', timestamp: new Date(1).toISOString(),
    message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'make build' } }] },
  }) + '\n');
  entries = [entry({ status: 'busy' })];
  const s = mk();
  s.refresh();
  expect(s.views()[0].line).toContain('make build');
  expect(s.views()[0].rev).toBeGreaterThan(0);
  expect(s.transcript('11')).toHaveLength(1);
  expect(s.entry('11')?.transcriptPath).toBe(join(dir, 'projects', 'p', 's-11.jsonl'));
});

test('sessionId change keeps the box', () => {
  entries = [entry({ status: 'busy' })];
  const s = mk();
  s.refresh();
  s.hook(hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }), clock);
  const before = s.views()[0];
  entries = [entry({ status: 'busy', sessionId: 's-new' })];
  s.refresh();
  expect(s.views()).toHaveLength(1);
  expect(s.views()[0]).toMatchObject({ key: '11', state: 'working', hooked: true, stateSince: before.stateSince });
  expect(s.entry('11')?.sessionId).toBe('s-new');
});

test('onChange fires once per effective change, not on no-op ticks', () => {
  entries = [entry({ status: 'busy' })];
  const s = mk();
  const fn = vi.fn();
  s.onChange(fn);
  s.refresh();
  expect(fn).toHaveBeenCalledTimes(1);
  s.refresh(); s.refresh();
  expect(fn).toHaveBeenCalledTimes(1);
  s.hook(hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'x' } }), clock);
  expect(fn).toHaveBeenCalledTimes(2);
  const fn2 = vi.fn();
  s.onChange(fn2)();
  entries = [];
  s.refresh();
  expect(fn).toHaveBeenCalledTimes(3);
  expect(fn2).not.toHaveBeenCalled();
});

test('review focus 5: name and cwd with spaces and quotes survive into the view unchanged', () => {
  const cwd = `/w/my "odd" dir's`;
  entries = [entry({ name: `na"me 'x'`, cwd })];
  const s = mk();
  s.refresh();
  expect(s.views()[0]).toMatchObject({ name: `na"me 'x'`, cwd, folder: `my "odd" dir's` });
});

test('hook transcript_path overrides the globbed path', () => {
  entries = [entry()];
  const s = mk();
  s.refresh();
  s.hook(hook('UserPromptSubmit', { transcript_path: '/elsewhere/t.jsonl' }), clock);
  expect(s.entry('11')?.transcriptPath).toBe('/elsewhere/t.jsonl');
});

test('first-run baseline applies only to the initial sweep: later finished session is done-unseen', () => {
  transcript('s-11', 5000);
  entries = [entry()];
  const s = mk();
  s.refresh();
  expect(s.views()[0].state).toBe('idle');
  transcript('s-22', 6000, 'late finish');
  entries = [entry(), entry({ pid: 22, sessionId: 's-22' })];
  s.refresh();
  expect(s.views().find(v => v.key === '22')).toMatchObject({ state: 'done-unseen', line: 'late finish' });
});

test('refresh tolerates one session failing to be added', () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const s = new Store({
    scan: () => entries, seen: new SeenFile(seenPath), now: () => clock,
    tail: p => { if (p.includes('s-bad')) throw new Error('boom'); return []; },
  });
  transcript('s-bad', 5000);
  transcript('s-ok', 5000);
  entries = [entry({ pid: 11, sessionId: 's-bad' }), entry({ pid: 12, sessionId: 's-ok' })];
  s.refresh();
  expect(s.views().map(v => v.key)).toEqual(['12']);
  expect(err).toHaveBeenCalled();
  err.mockRestore();
});

test('publishes control and asks from deps, and touch() notifies when they change', () => {
  let asks: AskView[] = [];
  entries = [entry()];
  const s = new Store({ scan: () => entries, seen: new SeenFile(seenPath), now: () => clock, asks: () => asks, control: () => 'tmux' as const });
  s.refresh();
  expect(s.views()[0]).toMatchObject({ control: 'tmux', asks: [] });
  const fn = vi.fn(); s.onChange(fn);
  asks = [{ id: 'a1', kind: 'permission', tool: 'Bash', summary: 'ls', input: {}, suggestions: [], at: 1 }];
  s.touch(); s.touch();
  expect(fn).toHaveBeenCalledTimes(1);
  expect(s.views()[0].asks).toEqual(asks);
});

test('defaults to control none and no asks', () => {
  entries = [entry()];
  const s = mk(); s.refresh();
  expect(s.views()[0]).toMatchObject({ control: 'none', asks: [] });
});

test('resolveKey finds by session id, falls back to pid, and is undefined otherwise', () => {
  entries = [entry()];
  const s = mk(); s.refresh();
  expect(s.resolveKey('s-11')).toBe('11');
  expect(s.resolveKey('nope', 11)).toBe('11');
  expect(s.resolveKey('nope')).toBeUndefined();
  expect(s.keys()).toEqual(new Set(['11']));
});

test('resolveKey refreshes to find a session that started since the last scan', () => {
  const s = mk(); s.refresh();
  entries = [entry({ pid: 12, sessionId: 's-12' })];
  expect(s.resolveKey('s-12')).toBe('12');
});

test('F4: awaitingAnswer is true with asks, or when blocked with no panel answer since the block', () => {
  let asks: AskView[] = [];
  let answered: number | undefined;
  entries = [entry()];
  const s = new Store({ scan: () => entries, seen: new SeenFile(seenPath), now: () => clock,
    asks: () => asks, answeredAt: () => answered });
  s.refresh();
  expect(s.views()[0].awaitingAnswer).toBe(false);
  asks = [{ id: 'a1', kind: 'permission', tool: 'Bash', summary: 'ls', input: {}, suggestions: [], at: 1 }];
  expect(s.views()[0].awaitingAnswer).toBe(true);
  asks = [];
  s.hook(hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } }), 200_000);
  expect(s.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: true });
  answered = 199_999;
  expect(s.views()[0].awaitingAnswer).toBe(true);
  answered = 200_000;
  expect(s.views()[0].awaitingAnswer).toBe(false);
  asks = [{ id: 'a2', kind: 'permission', tool: 'Bash', summary: 'ls', input: {}, suggestions: [], at: 1 }];
  expect(s.views()[0].awaitingAnswer).toBe(true);
});

test('F4: without an answeredAt dep a blocked session is awaiting an answer', () => {
  entries = [entry()];
  const s = mk(); s.refresh();
  s.hook(hook('PermissionRequest', { tool_name: 'Bash' }), 200_000);
  expect(s.views()[0].awaitingAnswer).toBe(true);
});

let stamp = 1_000;
/** Writes a one-reply transcript by `model`, with a new mtime each time so the store's cache sees the change. */
const modelTranscript = (sessionId: string, model: string) => {
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
  const path = join(dir, 'projects', 'p', `${sessionId}.jsonl`);
  writeFileSync(path, JSON.stringify({
    type: 'assistant', uuid: 'a1', timestamp: new Date(5000).toISOString(),
    message: { model, content: [{ type: 'text', text: 'done' }] },
  }) + '\n');
  stamp += 10;
  utimesSync(path, stamp, stamp);
};

test('model comes from the transcript when a session is added, whatever its status', () => {
  modelTranscript('s-11', 'claude-opus-5-5');
  const s = mk();
  entries = [entry({ status: 'busy' })];
  s.refresh();
  expect(s.views()[0].model).toBe('claude-opus-5-5');
});
test('model follows the transcript when a turn ends', () => {
  modelTranscript('s-11', 'claude-opus-5-5');
  const s = mk();
  entries = [entry()];
  s.refresh();
  s.hook(hook('UserPromptSubmit'), clock);
  modelTranscript('s-11', 'claude-sonnet-5-5');
  expect(s.views()[0].model).toBe('claude-opus-5-5');
  s.hook(hook('Stop'), clock + 1);
  expect(s.views()[0].model).toBe('claude-sonnet-5-5');
});
test('SessionStart supplies the model before the first reply', () => {
  const s = mk();
  entries = [entry()];
  s.refresh();
  s.hook(hook('SessionStart', { model: 'claude-fable-5-2' }), clock);
  expect(s.views()[0].model).toBe('claude-fable-5-2');
});
test('review focus 3: a session without hooks picks up the model when the registry reports idle', () => {
  modelTranscript('s-11', 'claude-opus-5-5');
  const s = mk();
  entries = [entry({ status: 'busy', statusUpdatedAt: 2000 })];
  s.refresh();
  modelTranscript('s-11', 'claude-haiku-5-5');
  entries = [entry({ status: 'idle', statusUpdatedAt: 3000 })];
  s.refresh();
  expect(s.views()[0]).toMatchObject({ hooked: false, model: 'claude-haiku-5-5' });
});
test('a session with no model source has no model on its view', () => {
  const s = mk();
  entries = [entry()];
  s.refresh();
  expect('model' in s.views()[0]).toBe(false);
});
test('a turn that ends without a reply does not bring back an older transcript model', () => {
  modelTranscript('s-11', 'claude-sonnet-5-5'); // written at t=5000, before the resume below
  const s = mk();
  entries = [entry()];
  s.refresh();
  s.hook(hook('SessionStart', { model: 'claude-opus-5-5' }), clock);
  s.hook(hook('UserPromptSubmit'), clock + 1);
  s.hook(hook('StopFailure'), clock + 2);
  expect(s.views()[0].model).toBe('claude-opus-5-5');
});

const startHook = (over: Record<string, unknown> = {}) =>
  ({ session_id: 's-11', hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-5', ...over }) as any;

test('a SessionStart that arrives before the session is registered is applied when it appears', () => {
  const s = mk();
  s.refresh();
  expect(s.hook(startHook(), clock)).toBe(false);
  clock += 3000;
  entries = [entry()];
  s.refresh();
  expect(s.views()[0]).toMatchObject({ hooked: true, model: 'claude-opus-5-5' });
});

test('an early SessionStart is matched by pid when the registered session id differs', () => {
  const s = mk();
  s.refresh();
  s.hook(startHook({ session_id: 'other' }), clock, 11);
  entries = [entry()];
  s.refresh();
  expect(s.views()[0].hooked).toBe(true);
});

test('an early SessionStart is forgotten after a minute, and is used only once', () => {
  const s = mk();
  s.refresh();
  s.hook(startHook(), clock);
  clock += 61_000;
  entries = [entry()];
  s.refresh();
  expect(s.views()[0].hooked).toBe(false);

  const t = mk();
  t.refresh();
  t.hook(startHook({ session_id: 'x' }), clock, 11);
  entries = [entry()];
  t.refresh();
  entries = [];
  t.refresh();
  entries = [entry({ sessionId: 's-new' })]; // the pid was reused by a later session
  t.refresh();
  expect(t.views()[0].hooked).toBe(false);
});

test('other early events are not kept', () => {
  const s = mk();
  s.refresh();
  s.hook({ session_id: 's-11', hook_event_name: 'UserPromptSubmit' } as any, clock);
  entries = [entry()];
  s.refresh();
  expect(s.views()[0].hooked).toBe(false);
});

test('remoteUrl follows the registry bridgeSessionId', () => {
  const s = mk();
  entries = [entry()];
  s.refresh();
  expect(s.views()[0]).not.toHaveProperty('remoteUrl');
  let fired = 0; s.onChange(() => fired++);
  entries = [entry({ bridgeSessionId: 'session_abc123' })];
  s.refresh();
  expect(s.views()[0].remoteUrl).toBe('https://claude.ai/code/session_abc123');
  expect(fired).toBe(1);
  entries = [entry()];
  s.refresh();
  expect(s.views()[0]).not.toHaveProperty('remoteUrl');
});

test('sessionIds lists the registry session IDs of tracked sessions', () => {
  entries = [entry({ pid: 1, sessionId: 'a' }), entry({ pid: 2, sessionId: 'b' })];
  const s = mk();
  s.refresh();
  expect(s.sessionIds().sort()).toEqual(['a', 'b']);
});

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
test('background: a change of views is published when a task ends', () => {
  const s = held(); let n = 0; s.onChange(() => n++);
  appendFileSync(tpath(), enqueue('a1'));
  s.refresh();
  expect(n).toBe(1);
});

test('background: a launch applied late (replayed from the spool) still finds an end already in the transcript', () => {
  const s = mk(); entries = [entry()]; transcript('s-11', 500); s.refresh();
  const then = clock - 60_000;
  appendFileSync(tpath(), enqueue('a1'));          // the agent finished while the service was down
  s.hook(hook('UserPromptSubmit'), then); s.hook(agentLaunch('a1'), then); s.hook(hook('Stop', { last_assistant_message: 'Launched.' }), then + 10);
  s.refresh();
  expect(s.views()[0]).toMatchObject({ background: [], held: false, column: 'waiting' });
});

test('a view carries controlHint from the dep, and losing it reaches subscribers on the next refresh', () => {
  let hint: 'tmux-missing' | undefined = 'tmux-missing';
  entries = [entry()];
  const s = new Store({ scan: () => entries, seen: new SeenFile(seenPath), now: () => clock, controlHint: () => hint });
  s.refresh();
  expect(s.views()[0].controlHint).toBe('tmux-missing');
  const fn = vi.fn(); s.onChange(fn);
  hint = undefined;
  s.refresh();
  expect(fn).toHaveBeenCalledTimes(1);
  expect('controlHint' in s.views()[0]).toBe(false);
});

test('a view carries controlFix from the dep only together with a hint', () => {
  let hint: 'tmux-missing' | undefined = 'tmux-missing';
  entries = [entry()];
  const s = new Store({ scan: () => entries, seen: new SeenFile(seenPath), now: () => clock, controlHint: () => hint, controlFix: h => `fix for ${h}` });
  s.refresh();
  expect(s.views()[0].controlFix).toBe('fix for tmux-missing');
  hint = undefined;
  s.refresh();
  expect('controlFix' in s.views()[0]).toBe(false);
  hint = 'tmux-missing';
  const bare = new Store({ scan: () => entries, seen: new SeenFile(seenPath), now: () => clock, controlHint: () => hint });
  bare.refresh();
  expect('controlFix' in bare.views()[0]).toBe(false);
});
