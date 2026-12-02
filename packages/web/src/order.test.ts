// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SessionView } from '@0v5rvi5w/service/store';
import { grouped, ordered } from './order';

const v = (key: string, o: Partial<SessionView>): SessionView => ({
  key, name: key, cwd: '/w/' + key, folder: key, kind: 'interactive', state: 'working', column: 'working',
  hooked: true, line: '', since: 0, stateSince: 0, rev: 0, control: 'none', asks: [], awaitingAnswer: false, color: 0, background: [], held: false, ...o,
});
const keys = (l: SessionView[]) => l.map(x => x.key);

describe('ordered', () => {
  it('waiting puts blocked first, then done-unseen, oldest first', () => {
    const l = [
      v('d2', { state: 'done-unseen', column: 'waiting', since: 20 }),
      v('b2', { state: 'blocked', column: 'waiting', since: 50 }),
      v('d1', { state: 'done-unseen', column: 'waiting', since: 10 }),
      v('b1', { state: 'blocked', column: 'waiting', since: 40 }),
      v('w', {}),
    ];
    expect(keys(ordered(l, 'waiting'))).toEqual(['b1', 'b2', 'd1', 'd2']);
  });
  it('working is longest-running first', () => {
    const l = [v('a', { since: 30 }), v('b', { since: 10 }), v('c', { since: 20 })];
    expect(keys(ordered(l, 'working'))).toEqual(['b', 'c', 'a']);
  });
  it('idle is most recent first', () => {
    const l = [v('a', { state: 'idle', column: 'idle', since: 10 }), v('b', { state: 'idle', column: 'idle', since: 30 })];
    expect(keys(ordered(l, 'idle'))).toEqual(['b', 'a']);
  });
});

describe('grouped', () => {
  it('orders frames by their top box and keeps inner order', () => {
    const mk = (key: string, cwd: string, since: number) => v(key, { cwd, folder: cwd.split('/').pop()!, since });
    const l = [mk('a1', '/p/a', 30), mk('b1', '/p/b', 10), mk('a2', '/p/a', 20), mk('b2', '/p/b', 40)];
    const g = grouped(l, 'working');
    expect(g.map(x => x.folder)).toEqual(['b', 'a']);
    expect(g.map(x => keys(x.items))).toEqual([['b1', 'b2'], ['a2', 'a1']]);
    expect(g[0].cwd).toBe('/p/b');
  });
});
