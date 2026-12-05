import { expect, test } from 'vitest';
import { makeTick, panesDue, panesWatched } from './tick.js';

test('each step refreshes, then works with a running count', async () => {
  const seen: number[] = [];
  const tick = makeTick(async () => {}, n => { seen.push(n); }, () => {});
  await tick(); await tick();
  expect(seen).toEqual([1, 2]);
});

test('a step that comes while one is running does nothing', async () => {
  const seen: number[] = [];
  let refreshes = 0;
  let release = (): void => {};
  const tick = makeTick(() => { refreshes++; return new Promise<void>(r => { release = r; }); }, n => { seen.push(n); }, () => {});
  const first = tick();
  await tick();
  expect(refreshes).toBe(1);
  expect(seen).toEqual([]);
  release(); await first;
  expect(seen).toEqual([1]);
  const next = tick(); release(); await next;
  expect(refreshes).toBe(2);
  expect(seen).toEqual([1, 2]);
});

test('a failed refresh is reported and the work still runs', async () => {
  const seen: number[] = []; const errors: unknown[] = [];
  const tick = makeTick(async () => { throw new Error('no ps'); }, n => { seen.push(n); }, e => { errors.push(e); });
  await tick();
  expect(seen).toEqual([1]);
  expect(errors).toHaveLength(1);
});

test('failing work is reported and the next step still runs', async () => {
  const seen: number[] = []; const errors: unknown[] = [];
  const tick = makeTick(async () => {}, n => { seen.push(n); if (n === 1) throw new Error('boom'); }, e => { errors.push(e); });
  await tick(); await tick();
  expect(seen).toEqual([1, 2]);
  expect(errors).toHaveLength(1);
});

test('panes are due every 2 steps while something reads them and every 10 otherwise', () => {
  const due = (watched: boolean) => Array.from({ length: 20 }, (_, i) => i + 1).filter(n => panesDue(n, watched));
  expect(due(true)).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  expect(due(false)).toEqual([10, 20]);
});

test('panes are watched with a tab open, or when a focused editor window could mark an unseen session as seen', () => {
  expect(panesWatched(1, false, false)).toBe(true);
  expect(panesWatched(3, true, true)).toBe(true);
  // "Seen on focus" decides by which tmux client shows which session: that must not be 10 s old.
  expect(panesWatched(0, true, true)).toBe(true);
  expect(panesWatched(0, true, false)).toBe(false);
  expect(panesWatched(0, false, true)).toBe(false);
  expect(panesWatched(0, false, false)).toBe(false);
});
