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
