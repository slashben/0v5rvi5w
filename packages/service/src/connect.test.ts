import { expect, test } from 'vitest';
import { CONNECT_TIMEOUT_MS, Connector, NOT_CONNECTED } from './connect.js';
import type { JumpResult } from './http.js';
import type { SessionView } from './store.js';

const OK: JumpResult = { ok: true };
const PENDING = { ok: false, reason: 'answer the pending request first' };
const NOT_FOUND = { ok: false, reason: 'session not found' };
const PASTE = 'paste:/remote-control';

type V = { state: SessionView['state']; asks: unknown[] };
/** A fake session, typist and clock. `sleep` advances the clock and runs whatever was scheduled with `at`. */
function world(view: V = { state: 'idle', asks: [] }) {
  const w = {
    view: view as V | undefined,
    entry: {} as { bridgeSessionId?: string } | undefined,
    typist: true, t: 0, busy: new Set<string>(),
    keys: [] as string[], sleeps: [] as number[], clears: [] as boolean[],
    results: {} as Record<string, JumpResult | Error>,
    on: {} as Record<string, () => void>,
    timers: [] as { at: number; fn: () => void }[],
    at(ms: number, fn: () => void) { w.timers.push({ at: w.t + ms, fn }); },
  };
  const c = new Connector({
    busy: w.busy,
    view: () => w.view as SessionView | undefined,
    entry: () => w.entry,
    typistFor: () => (w.typist ? {
      interrupt: async () => OK,
      clearInput: async () => OK,
      prompt: async (text, stillClear) => {
        const name = `paste:${text}`;
        w.keys.push(name);
        w.on[name]?.();
        w.clears.push(stillClear());
        const r = w.results[name] ?? OK;
        if (r instanceof Error) throw r;
        return r;
      },
    } : undefined),
    sleep: async ms => {
      w.sleeps.push(ms);
      w.t += ms;
      for (const tm of w.timers.filter(x => x.at <= w.t)) { w.timers.splice(w.timers.indexOf(tm), 1); tm.fn(); }
    },
    now: () => w.t,
  });
  return { w, c };
}
/** The registry shows the session connected `ms` after the command is typed. */
const connectsAfter = (w: ReturnType<typeof world>['w'], ms = 500) => {
  w.on[PASTE] = () => w.at(ms, () => { w.entry!.bridgeSessionId = 'session_abc'; });
};

test('types /remote-control once and answers ok when the field appears', async () => {
  const { w, c } = world();
  connectsAfter(w);
  expect(await c.connect('7')).toEqual(OK);
  expect(w.keys).toEqual([PASTE]);
  expect(w.clears).toEqual([true]);
});

test('works while a turn is working', async () => {
  const { w, c } = world({ state: 'working', asks: [] });
  connectsAfter(w);
  expect(await c.connect('7')).toEqual(OK);
  expect(w.keys).toEqual([PASTE]);
});

test('already connected answers ok and types nothing', async () => {
  const { w, c } = world();
  w.entry = { bridgeSessionId: 'session_abc' };
  expect(await c.connect('7')).toEqual(OK);
  expect(w.keys).toEqual([]);
});

test('session not found without a view', async () => {
  const { w, c } = world();
  w.view = undefined;
  expect(await c.connect('7')).toEqual(NOT_FOUND);
});

test('session not found without a registry entry', async () => {
  const { w, c } = world();
  w.entry = undefined;
  expect(await c.connect('7')).toEqual(NOT_FOUND);
});

test('refuses while blocked', async () => {
  const { w, c } = world({ state: 'blocked', asks: [] });
  expect(await c.connect('7')).toEqual(PENDING);
  expect(w.keys).toEqual([]);
});

test('refuses with asks', async () => {
  const { w, c } = world({ state: 'working', asks: [{}] });
  expect(await c.connect('7')).toEqual(PENDING);
  expect(w.keys).toEqual([]);
});

test('no control route for this session', async () => {
  const { w, c } = world();
  w.typist = false;
  expect(await c.connect('7')).toEqual({ ok: false, reason: 'no control route for this session' });
});

test("passes the typist's failure on", async () => {
  const { w, c } = world();
  w.results[PASTE] = { ok: false, reason: 'x' };
  expect(await c.connect('7')).toEqual({ ok: false, reason: 'x' });
  expect(w.sleeps).toEqual([]);
});

test('stillClear is false once the session is blocked', async () => {
  const { w, c } = world();
  w.on[PASTE] = () => { w.view!.state = 'blocked'; };
  w.results[PASTE] = { ok: false, reason: 'not submitted' };
  await c.connect('7');
  expect(w.clears).toEqual([false]);
});

test('times out with the message', async () => {
  const { w, c } = world();
  expect(await c.connect('7')).toEqual({ ok: false, reason: NOT_CONNECTED });
  expect(NOT_CONNECTED).toBe('Remote Control did not connect. Finish in the terminal.');
  expect(w.t).toBe(CONNECT_TIMEOUT_MS);
  expect(CONNECT_TIMEOUT_MS).toBe(10_000);
});

test('session gone while waiting', async () => {
  const { w, c } = world();
  w.on[PASTE] = () => w.at(500, () => { w.entry = undefined; });
  expect(await c.connect('7')).toEqual(NOT_FOUND);
  expect(w.t).toBeLessThan(CONNECT_TIMEOUT_MS);
});

test('a second connect for the same key is refused while one runs, and accepted afterwards', async () => {
  const { w, c } = world();
  let second: Promise<JumpResult> | undefined;
  // During the wait for the registry, not during the paste.
  w.on[PASTE] = () => w.at(500, () => { second ??= c.connect('7'); });
  expect(await c.connect('7')).toEqual({ ok: false, reason: NOT_CONNECTED });
  expect(await second).toEqual({ ok: false, reason: 'already connecting' });
  expect(w.keys).toEqual([PASTE]);
  await c.connect('7');
  expect(w.keys).toEqual([PASTE, PASTE]);
});

test('a throwing typist answers connect failed and releases the guard', async () => {
  const { w, c } = world();
  w.results[PASTE] = new Error('tmux gone');
  expect(await c.connect('7')).toEqual({ ok: false, reason: 'connect failed' });
  delete w.results[PASTE];
  connectsAfter(w);
  expect(await c.connect('7')).toEqual(OK);
});

test('a session on the message route is refused and nothing is sent to it', async () => {
  const { w, c } = world({ state: 'idle', asks: [], control: 'message' } as any);
  expect(await c.connect('k')).toEqual({ ok: false, reason: 'not available for a message route' });
  expect(w.keys).toEqual([]);
});

test('refused while another command sequence (a quit) runs for the session; nothing is typed', async () => {
  const { w, c } = world();
  w.busy.add('7');
  expect(await c.connect('7')).toEqual({ ok: false, reason: 'the session is quitting' });
  expect(w.keys).toEqual([]);
  expect(w.busy.has('7')).toBe(true);
});

test('marks the session busy from the paste to the end of the wait, then releases it', async () => {
  const { w, c } = world();
  const seen: boolean[] = [];
  w.on[PASTE] = () => { seen.push(w.busy.has('7')); w.at(500, () => { seen.push(w.busy.has('7')); w.entry!.bridgeSessionId = 's'; }); };
  expect(await c.connect('7')).toEqual(OK);
  expect(seen).toEqual([true, true]);
  expect(w.busy.has('7')).toBe(false);
});
