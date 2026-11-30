import { expect, it } from 'vitest';
import { Asks } from './asks.js';
import { reconcileAsks } from './asktick.js';

const pr = (over = {}) => ({ session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' }, ...over }) as any;
type S = { key: string; sessionId: string; state: 'working' | 'blocked' | 'done-unseen' | 'idle' };
const storeOf = (sessions: S[]) => ({
  keys: () => new Set(sessions.map(s => s.key)),
  views: () => sessions.map(s => ({ key: s.key, state: s.state })) as any,
  entry: (k: string) => { const s = sessions.find(x => x.key === k); return s ? { sessionId: s.sessionId } as any : undefined; },
});

it('releases held asks of sessions that went idle or done-unseen; keeps blocked and working ones', async () => {
  const a = new Asks();
  const idle = a.hold('1', pr()); const unseen = a.hold('2', pr()); a.hold('3', pr()); a.hold('4', pr());
  reconcileAsks(a, storeOf([
    { key: '1', sessionId: 's1', state: 'idle' }, { key: '2', sessionId: 's2', state: 'done-unseen' },
    { key: '3', sessionId: 's3', state: 'blocked' }, { key: '4', sessionId: 's4', state: 'working' },
  ]));
  expect([await idle.done, await unseen.done]).toEqual([{ status: 204 }, { status: 204 }]);
  expect(a.views('3')).toHaveLength(1);
  expect(a.views('4')).toHaveLength(1);
});

it('releases asks of sessions that are gone', async () => {
  const a = new Asks(); const h = a.hold('9', pr());
  reconcileAsks(a, storeOf([]));
  expect(await h.done).toEqual({ status: 204 });
});

it('M3: releases asks held for an earlier session id of the same key', async () => {
  const a = new Asks();
  const old = a.hold('1', pr(), 's-old'); a.hold('1', pr({ agent_id: 'sub' }), 's-new');
  reconcileAsks(a, storeOf([{ key: '1', sessionId: 's-new', state: 'blocked' }]));
  expect(await old.done).toEqual({ status: 204 });
  expect(a.views('1').map(v => v.agentId)).toEqual(['sub']);
});
