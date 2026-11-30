import { afterEach, expect, it, vi } from 'vitest';
import { Asks, ASK_HOLD_MS } from './asks.js';

afterEach(() => vi.useRealTimers());
const pr = (over = {}) => ({ session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' }, ...over }) as any;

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
it('an unknown id fails', () => {
  expect(new Asks().answer('1', { askId: 'nope', behavior: 'allow' })).toEqual({ ok: false, reason: 'request no longer pending' });
});
it('an answer for another session fails', () => {
  const a = new Asks(); const h = a.hold('1', pr());
  expect(a.answer('2', { askId: h.id, behavior: 'allow' }).ok).toBe(false);
  expect(a.views('1')).toHaveLength(1);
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
it('PostToolUseFailure releases a matching ask; another agent does not', async () => {
  const a = new Asks(); const h = a.hold('1', pr());
  a.onHook('1', { ...pr({ agent_id: 'sub' }), hook_event_name: 'PostToolUseFailure' });
  expect(a.views('1')).toHaveLength(1);
  a.onHook('1', { ...pr(), hook_event_name: 'PostToolUseFailure' });
  expect(await h.done).toEqual({ status: 204 });
});
it.each(['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd'])('%s releases all asks of the session', async ev => {
  const a = new Asks(); const h1 = a.hold('1', pr()); const h2 = a.hold('1', pr({ agent_id: 'sub' })); a.hold('2', pr());
  a.onHook('1', { session_id: 's', hook_event_name: ev });
  expect([await h1.done, await h2.done]).toEqual([{ status: 204 }, { status: 204 }]);
  expect(a.views('2')).toHaveLength(1);
});
it('other events do nothing', () => {
  const a = new Asks(); a.hold('1', pr());
  a.onHook('1', { session_id: 's', hook_event_name: 'PreToolUse' } as any);
  expect(a.views('1')).toHaveLength(1);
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
it('releaseAll releases everything', async () => {
  const a = new Asks(); const h = a.hold('1', pr()); const g = a.hold('2', pr()); a.releaseAll();
  expect([await h.done, await g.done]).toEqual([{ status: 204 }, { status: 204 }]);
});
it('releases after ASK_HOLD_MS', async () => {
  vi.useFakeTimers(); const a = new Asks(); const h = a.hold('1', pr());
  vi.advanceTimersByTime(ASK_HOLD_MS); expect(await h.done).toEqual({ status: 204 });
});
it('answer clears the timer so a late timeout does nothing', async () => {
  vi.useFakeTimers(); const a = new Asks(); const fn = vi.fn(); const h = a.hold('1', pr()); a.onChange(fn);
  a.answer('1', { askId: h.id, behavior: 'allow' }); fn.mockClear();
  vi.advanceTimersByTime(ASK_HOLD_MS); expect(fn).not.toHaveBeenCalled();
  expect((await h.done).status).toBe(200);
});
it('notifies on hold, answer and release', () => {
  const a = new Asks(); const fn = vi.fn(); a.onChange(fn);
  const h = a.hold('1', pr()); a.release(h.id); a.release(h.id);
  expect(fn).toHaveBeenCalledTimes(2);
  const h2 = a.hold('1', pr()); a.answer('1', { askId: h2.id, behavior: 'allow' });
  expect(fn).toHaveBeenCalledTimes(4);
});
it('F2: a PostToolUse for AskUserQuestion releases on tool and agent alone (the input carries the answers)', async () => {
  const a = new Asks();
  const q = pr({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?', options: [] }] } });
  const h = a.hold('1', q);
  a.onHook('1', { ...q, agent_id: 'sub', hook_event_name: 'PostToolUse' });
  expect(a.views('1')).toHaveLength(1);
  a.onHook('1', { ...q, tool_input: { ...q.tool_input, answers: { 'Which?': 'x' } }, hook_event_name: 'PostToolUse' });
  expect(await h.done).toEqual({ status: 204 });
});
it('F2: releaseSession releases every held ask of that session only', async () => {
  const a = new Asks(); const fn = vi.fn(); a.onChange(fn);
  const h1 = a.hold('1', pr()); const h2 = a.hold('1', pr({ agent_id: 'sub' })); a.hold('2', pr());
  fn.mockClear();
  a.releaseSession('1');
  expect([await h1.done, await h2.done]).toEqual([{ status: 204 }, { status: 204 }]);
  expect(a.views('2')).toHaveLength(1);
  expect(fn).toHaveBeenCalledTimes(1);
  a.releaseSession('1');
  expect(fn).toHaveBeenCalledTimes(1);
});
it('F4: answeredAt records the last successful answer per session; cleared by releaseSession and prune', () => {
  let t = 500;
  const a = new Asks(() => t);
  expect(a.answeredAt('1')).toBeUndefined();
  const h = a.hold('1', pr());
  a.answer('1', { askId: h.id, behavior: 'allow', suggestion: 9 });
  expect(a.answeredAt('1')).toBeUndefined();
  t = 700; a.answer('1', { askId: h.id, behavior: 'deny' });
  expect(a.answeredAt('1')).toBe(700);
  a.releaseSession('1');
  expect(a.answeredAt('1')).toBeUndefined();
  const g = a.hold('2', pr()); a.answer('2', { askId: g.id, behavior: 'allow' });
  a.prune(new Set(['2']));
  expect(a.answeredAt('2')).toBe(700);
  a.prune(new Set());
  expect(a.answeredAt('2')).toBeUndefined();
});
it('T9: noteBlocking forgets the panel answer of that session only and notifies when it changed', () => {
  const a = new Asks(() => 700);
  const h = a.hold('1', pr()); a.answer('1', { askId: h.id, behavior: 'allow' });
  const g = a.hold('2', pr()); a.answer('2', { askId: g.id, behavior: 'allow' });
  const fn = vi.fn(); a.onChange(fn);
  a.noteBlocking('1');
  expect(a.answeredAt('1')).toBeUndefined();
  expect(a.answeredAt('2')).toBe(700);
  expect(fn).toHaveBeenCalledTimes(1);
  a.noteBlocking('1');
  expect(fn).toHaveBeenCalledTimes(1);
});
it('T9: an answer does not set the mark when a blocking event of the session is newer than the answered ask', () => {
  const a = new Asks(() => 700);
  a.noteBlocking('1'); const h = a.hold('1', pr());
  a.noteBlocking('1'); // e.g. an unheld ExitPlanMode request, same millisecond
  expect(a.answer('1', { askId: h.id, behavior: 'allow' })).toEqual({ ok: true });
  expect(a.answeredAt('1')).toBeUndefined();
  a.noteBlocking('2'); // another session's events do not matter
  a.noteBlocking('1'); const g = a.hold('1', pr());
  a.noteBlocking('2');
  a.answer('1', { askId: g.id, behavior: 'allow' });
  expect(a.answeredAt('1')).toBe(700);
});
it('T9: a newer held request (subagent) blocks the mark for the older one; answering the newer sets it', () => {
  const a = new Asks(() => 700);
  a.noteBlocking('1'); const main = a.hold('1', pr());
  a.noteBlocking('1'); const sub = a.hold('1', pr({ agent_id: 'sub' }));
  a.answer('1', { askId: main.id, behavior: 'allow' });
  expect(a.answeredAt('1')).toBeUndefined();
  expect(a.views('1')).toHaveLength(1);
  a.answer('1', { askId: sub.id, behavior: 'allow' });
  expect(a.answeredAt('1')).toBe(700);
});
// The blocking record matters only for asks held before it, and releaseSession/prune release those asks;
// deleting the record there is memory hygiene with no behaviour to observe. This pins the behaviour only.
it('T9: after releaseSession or prune, a new ask answered from the panel sets the mark', () => {
  const a = new Asks(() => 700);
  const h = a.hold('1', pr()); a.noteBlocking('1');
  a.releaseSession('1');
  const g = a.hold('1', pr()); a.answer('1', { askId: g.id, behavior: 'allow' });
  expect(a.answeredAt('1')).toBe(700);
  void h;
  const k = a.hold('2', pr()); a.noteBlocking('2');
  a.prune(new Set(['1']));
  const m = a.hold('2', pr()); a.answer('2', { askId: m.id, behavior: 'allow' });
  expect(a.answeredAt('2')).toBe(700);
  void k;
});
it('T9: releaseOtherSessions keeps the blocking record (it may belong to the new session id)', () => {
  const a = new Asks(() => 700);
  a.hold('1', pr(), 'old');
  a.noteBlocking('1'); const h = a.hold('1', pr({ agent_id: 'x' }), 'new');
  a.noteBlocking('1'); // unheld dialog of the new session
  a.releaseOtherSessions('1', 'new');
  a.answer('1', { askId: h.id, behavior: 'allow' });
  expect(a.answeredAt('1')).toBeUndefined();
});
it('F4: the answer time is visible to change listeners', () => {
  const a = new Asks(() => 42); const h = a.hold('1', pr());
  const seen: (number | undefined)[] = [];
  a.onChange(() => seen.push(a.answeredAt('1')));
  a.answer('1', { askId: h.id, behavior: 'allow' });
  expect(seen).toEqual([42]);
});
it('M3: releaseOtherSessions releases asks held for a previous session id of the key', async () => {
  const a = new Asks();
  const old = a.hold('1', pr(), 's-old'); const cur = a.hold('1', pr({ agent_id: 'sub' }), 's-new');
  const g = a.hold('2', pr(), 's-old');
  a.releaseOtherSessions('1', 's-new');
  expect(await old.done).toEqual({ status: 204 });
  expect(a.views('1').map(v => v.id)).toEqual([cur.id]);
  expect(a.views('2').map(v => v.id)).toEqual([g.id]);
});
