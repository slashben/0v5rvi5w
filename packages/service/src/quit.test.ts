import { expect, test } from 'vitest';
import type { JumpResult } from './http.js';
import { processAlive, Quitter } from './quit.js';
import type { SessionView } from './store.js';

const OK: JumpResult = { ok: true };
const STILL_WORKING = { ok: false, reason: 'the session did not stop working' };
const PENDING = { ok: false, reason: 'answer the pending request first' };
const STILL_RUNNING = { ok: false, reason: '/quit was sent, but the session is still running' };

type V = Pick<SessionView, 'state' | 'awaitingAnswer'>;
/** A fake session, typist and clock. `sleep` advances the clock and runs whatever was scheduled with `at`. */
function world(view: V = { state: 'idle', awaitingAnswer: false }, status = 'idle') {
  const w = {
    view: view as V | undefined,
    entry: { pid: 7, procStart: '100', status } as { pid: number; procStart?: string; status: string } | undefined,
    alive: true, typist: true, t: 0, busy: new Set<string>(),
    keys: [] as string[], sleeps: [] as number[], clears: [] as boolean[],
    results: {} as Record<string, JumpResult | Error>,
    on: {} as Record<string, () => void>,
    timers: [] as { at: number; fn: () => void }[],
    at(ms: number, fn: () => void) { w.timers.push({ at: w.t + ms, fn }); },
  };
  const call = (name: string): JumpResult => {
    w.keys.push(name);
    w.on[name]?.();
    const r = w.results[name] ?? OK;
    if (r instanceof Error) throw r;
    return r;
  };
  const q = new Quitter({
    busy: w.busy,
    view: () => w.view as SessionView | undefined,
    entry: () => w.entry,
    typistFor: () => (w.typist ? {
      interrupt: async () => call('interrupt'),
      clearInput: async () => call('clear'),
      prompt: async (text, stillClear) => { w.clears.push(stillClear()); return call(`paste:${text}`); },
    } : undefined),
    alive: (pid, procStart) => { expect([pid, procStart]).toEqual([7, '100']); return w.alive; },
    sleep: async ms => {
      w.sleeps.push(ms);
      w.t += ms;
      for (const tm of w.timers.filter(x => x.at <= w.t)) { w.timers.splice(w.timers.indexOf(tm), 1); tm.fn(); }
    },
    now: () => w.t,
  });
  return { w, q };
}
/** The process exits `ms` after /quit is typed. */
const exitsAfterQuit = (w: ReturnType<typeof world>['w'], ms = 500) => { w.on['paste:/quit'] = () => w.at(ms, () => { w.alive = false; }); };
/** The registry says idle `ms` after the interrupt. */
const idleAfterInterrupt = (w: ReturnType<typeof world>['w'], ms = 1000) => { w.on.interrupt = () => w.at(ms, () => { w.entry!.status = 'idle'; }); };

test('idle: clears, types /quit, ok once the process is gone; no interrupt', async () => {
  const { w, q } = world();
  exitsAfterQuit(w);
  expect(await q.quit('7')).toEqual(OK);
  expect(w.keys).toEqual(['clear', 'paste:/quit']);
  expect(w.sleeps[0]).toBe(1500); // the pause between Ctrl+C and the paste
  expect(w.clears).toEqual([true]);
});

test('working: interrupt first, waits for registry idle, then clear and /quit', async () => {
  const { w, q } = world({ state: 'working', awaitingAnswer: false }, 'busy');
  idleAfterInterrupt(w, 1000);
  w.on.clear = () => { expect(w.t).toBeGreaterThanOrEqual(1000); };
  exitsAfterQuit(w);
  expect(await q.quit('7')).toEqual(OK);
  expect(w.keys).toEqual(['interrupt', 'clear', 'paste:/quit']);
});

test('blocked with an approved tool running counts as working', async () => {
  const { w, q } = world({ state: 'blocked', awaitingAnswer: false }, 'busy');
  idleAfterInterrupt(w);
  exitsAfterQuit(w);
  expect(await q.quit('7')).toEqual(OK);
  expect(w.keys).toEqual(['interrupt', 'clear', 'paste:/quit']);
  expect(w.clears).toEqual([true]); // the tracked state is still "blocked" here; the registry says idle
});

test('refusals: unknown session, waiting for an answer, no typist', async () => {
  const a = world(); a.w.view = undefined;
  expect(await a.q.quit('7')).toEqual({ ok: false, reason: 'session not found' });
  const b = world(); b.w.entry = undefined;
  expect(await b.q.quit('7')).toEqual({ ok: false, reason: 'session not found' });
  const c = world({ state: 'blocked', awaitingAnswer: true }, 'waiting');
  expect(await c.q.quit('7')).toEqual(PENDING);
  const d = world(); d.w.typist = false;
  expect(await d.q.quit('7')).toEqual({ ok: false, reason: 'no control route for this session' });
  for (const x of [a, b, c, d]) expect(x.w.keys).toEqual([]);
});

test('the session does not go idle within 10 s', async () => {
  const { w, q } = world({ state: 'working', awaitingAnswer: false }, 'busy');
  expect(await q.quit('7')).toEqual(STILL_WORKING);
  expect(w.keys).toEqual(['interrupt']);
  expect(w.t).toBeGreaterThanOrEqual(10_000);
  expect(w.t).toBeLessThan(10_500);
});

test('the session starts waiting for an answer after the interrupt', async () => {
  const { w, q } = world({ state: 'working', awaitingAnswer: false }, 'busy');
  w.on.interrupt = () => w.at(500, () => { w.view = { state: 'blocked', awaitingAnswer: true }; });
  expect(await q.quit('7')).toEqual(PENDING);
  expect(w.keys).toEqual(['interrupt']);
});

test('still alive 10 s after /quit', async () => {
  const { w, q } = world();
  let typedAt = 0;
  w.on['paste:/quit'] = () => { typedAt = w.t; };
  expect(await q.quit('7')).toEqual(STILL_RUNNING);
  expect(w.t - typedAt).toBeGreaterThanOrEqual(10_000);
  expect(w.t - typedAt).toBeLessThan(10_500);
});

test('process gone during the interrupt wait is a success; nothing more is typed', async () => {
  const { w, q } = world({ state: 'working', awaitingAnswer: false }, 'busy');
  w.on.interrupt = () => w.at(500, () => { w.alive = false; w.view = undefined; w.entry = undefined; });
  expect(await q.quit('7')).toEqual(OK);
  expect(w.keys).toEqual(['interrupt']);
});

test('a record missing from the store while the process lives is not a success', async () => {
  const { w, q } = world();
  w.on['paste:/quit'] = () => w.at(250, () => { w.view = undefined; w.entry = undefined; });
  expect(await q.quit('7')).toEqual(STILL_RUNNING);
  const x = world({ state: 'working', awaitingAnswer: false }, 'busy');
  x.w.on.interrupt = () => { x.w.view = undefined; x.w.entry = undefined; };
  expect(await x.q.quit('7')).toEqual(STILL_WORKING);
});

test('a typist failure reason is returned as is, at each of the three calls', async () => {
  const bad = { ok: false, reason: 'tmux pane changed, try again' };
  const a = world({ state: 'working', awaitingAnswer: false }, 'busy'); a.w.results.interrupt = bad;
  expect(await a.q.quit('7')).toEqual(bad);
  expect(a.w.keys).toEqual(['interrupt']);
  const b = world(); b.w.results.clear = bad;
  expect(await b.q.quit('7')).toEqual(bad);
  expect(b.w.keys).toEqual(['clear']);
  const c = world(); c.w.results['paste:/quit'] = bad;
  expect(await c.q.quit('7')).toEqual(bad);
  expect(c.w.t).toBe(1500); // no wait for the end
});

test('stillClear passed to prompt: false when the registry is not idle or the session waits for an answer', async () => {
  const a = world(); a.w.on.clear = () => { a.w.entry!.status = 'busy'; }; exitsAfterQuit(a.w);
  await a.q.quit('7');
  const b = world(); b.w.on.clear = () => { b.w.view = { state: 'blocked', awaitingAnswer: true }; }; exitsAfterQuit(b.w);
  await b.q.quit('7');
  const c = world(); c.w.on.clear = () => { c.w.view = undefined; }; exitsAfterQuit(c.w);
  await c.q.quit('7');
  expect([a.w.clears, b.w.clears, c.w.clears]).toEqual([[false], [false], [false]]);
});

test('a second quit for the same key is refused while one runs, and accepted afterwards', async () => {
  const { w, q } = world();
  exitsAfterQuit(w);
  const first = q.quit('7');
  expect(await q.quit('7')).toEqual({ ok: false, reason: 'already quitting' });
  expect(await first).toEqual(OK);
  w.alive = true; w.keys.length = 0;
  expect(await q.quit('7')).toEqual(OK);
  expect(w.keys).toEqual(['clear', 'paste:/quit']);
});

test('a typist that throws gives "quit failed" and does not leave the key marked', async () => {
  const { w, q } = world();
  w.results.clear = new Error('boom');
  expect(await q.quit('7')).toEqual({ ok: false, reason: 'quit failed' });
  delete w.results.clear;
  exitsAfterQuit(w);
  expect(await q.quit('7')).toEqual(OK);
});

test('processAlive: no such pid, same start time, different start time, unknown start time', () => {
  const alive = processAlive(pid => (pid === 7 ? '100' : undefined));
  expect(alive(8, '100')).toBe(false);
  expect(alive(7, '100')).toBe(true);
  expect(alive(7, '999')).toBe(false); // the pid was reused by another process
  expect(alive(7, undefined)).toBe(true);
  expect(alive(8, undefined)).toBe(false);
});

test('processAlive compares date start times whatever their padding', () => {
  const alive = processAlive(() => 'Wed Dec 2 06:27:35 2026');
  expect(alive(720, 'Wed Dec  2 06:27:35 2026')).toBe(true);
  expect(alive(720, 'Wed Dec  2 06:27:36 2026')).toBe(false);
  expect(processAlive(() => undefined)(720, undefined)).toBe(false);
});

test('a session on the message route is refused and nothing is sent to it', async () => {
  const { w, q } = world({ state: 'idle', awaitingAnswer: false, control: 'message' } as any);
  expect(await q.quit('k')).toEqual({ ok: false, reason: 'not available for a message route' });
  expect(w.keys).toEqual([]);
});

test('refused while Remote Control is being connected for the session; nothing is typed', async () => {
  const { w, q } = world();
  w.busy.add('7');
  expect(await q.quit('7')).toEqual({ ok: false, reason: 'Remote Control is connecting, try again in a moment' });
  expect(w.keys).toEqual([]);
  expect(w.busy.has('7')).toBe(true);
});

test('marks the session busy while it runs, then releases it', async () => {
  const { w, q } = world();
  const seen: boolean[] = [];
  w.on.clear = () => { seen.push(w.busy.has('7')); };
  exitsAfterQuit(w);
  expect(await q.quit('7')).toEqual(OK);
  expect(seen).toEqual([true]);
  expect(w.busy.has('7')).toBe(false);
});
