import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DecoderHost, type Child, type SessionEvents } from './decoderhost.js';

class FakeChild implements Child {
  sent: any[] = [];
  killed = false;
  private handlers: Record<string, Array<(m?: any) => void>> = { message: [], exit: [] };
  send(m: unknown): void { this.sent.push(m); }
  on(ev: 'message' | 'exit', h: (m?: any) => void): void { this.handlers[ev].push(h); }
  kill(): void { this.killed = true; this.emit('exit'); }
  emit(ev: 'message' | 'exit', m?: any): void { for (const h of this.handlers[ev]) h(m); }
}

let children: FakeChild[];
let loadFailures: string[];
let host: DecoderHost;
beforeEach(() => {
  vi.useFakeTimers();
  children = []; loadFailures = [];
  host = new DecoderHost({
    spawn: () => { const c = new FakeChild(); children.push(c); return c; },
    idleMs: 300_000, setTimer: setTimeout, clearTimer: clearTimeout,
    onLoadFailure: r => loadFailures.push(r),
  });
});
afterEach(() => vi.useRealTimers());

function events() {
  const log: string[] = [];
  const ev: SessionEvents = {
    onPartial: t => log.push(`partial ${t}`), onFinal: t => log.push(`final ${t}`), onFailure: r => log.push(`failure ${r}`),
  };
  return { ev, log };
}
const pcm = (v: number): Float32Array => new Float32Array([v]);

test('the first session starts the child; a second one at the same time is refused', () => {
  const s = host.open(events().ev);
  expect(s).toBeDefined();
  expect(children).toHaveLength(1);
  expect(host.busy()).toBe(true);
  expect(host.open(events().ev)).toBeUndefined();
  expect(children).toHaveLength(1);
});

test('audio sent while the model loads is held and delivered in order', () => {
  const s = host.open(events().ev)!;
  s.audio(pcm(1)); s.audio(pcm(2)); s.end();
  expect(children[0].sent).toEqual([]);
  children[0].emit('message', { t: 'ready' });
  expect(children[0].sent).toEqual([{ t: 'open' }, { t: 'audio', pcm: pcm(1) }, { t: 'audio', pcm: pcm(2) }, { t: 'end' }]);
  s.audio(pcm(3));
  expect(children[0].sent.at(-1)).toEqual({ t: 'audio', pcm: pcm(3) });
});

test('partials and the final reach the session, and the final frees the host', () => {
  const { ev, log } = events();
  host.open(ev);
  children[0].emit('message', { t: 'ready' });
  children[0].emit('message', { t: 'partial', text: 'a' });
  children[0].emit('message', { t: 'final', text: 'a b' });
  expect(log).toEqual(['partial a', 'final a b']);
  expect(host.busy()).toBe(false);
  expect(host.open(events().ev)).toBeDefined();
  expect(children).toHaveLength(1); // the loaded child is reused
  expect(children[0].sent.at(-1)).toEqual({ t: 'open' });
});

test('the child is stopped after the idle time, and not if a session opens first', () => {
  host.open(events().ev);
  children[0].emit('message', { t: 'ready' });
  children[0].emit('message', { t: 'final', text: '' });
  vi.advanceTimersByTime(299_000);
  expect(children[0].killed).toBe(false);
  host.open(events().ev);
  vi.advanceTimersByTime(600_000);
  expect(children[0].killed).toBe(false);
  children[0].emit('message', { t: 'final', text: '' });
  vi.advanceTimersByTime(300_000);
  expect(children[0].killed).toBe(true);
  host.open(events().ev);
  expect(children).toHaveLength(2);
});

test('a model that does not load fails the session and is reported', () => {
  const { ev, log } = events();
  host.open(ev);
  children[0].emit('message', { t: 'fault', reason: 'tokens.txt is missing' });
  children[0].emit('exit');
  expect(log).toEqual(['failure tokens.txt is missing']);
  expect(loadFailures).toEqual(['tokens.txt is missing']);
  expect(host.busy()).toBe(false);
});

test('a child that exits before it is ready, saying nothing, is a load failure', () => {
  const { ev, log } = events();
  host.open(ev);
  children[0].emit('exit');
  expect(log).toEqual(['failure Nemotron could not be started']);
  expect(loadFailures).toEqual(['Nemotron could not be started']);
});

test('a child that dies during a session fails it, and the next session starts a new one', () => {
  const { ev, log } = events();
  host.open(ev);
  children[0].emit('message', { t: 'ready' });
  children[0].emit('exit');
  expect(log).toEqual(['failure Nemotron stopped unexpectedly']);
  expect(loadFailures).toEqual([]);
  host.open(events().ev);
  expect(children).toHaveLength(2);
});

test('stop kills the child and fails the open session', () => {
  const { ev, log } = events();
  host.open(ev);
  children[0].emit('message', { t: 'ready' });
  host.stop();
  expect(children[0].killed).toBe(true);
  expect(log).toEqual(['failure Nemotron was stopped']);
  expect(host.busy()).toBe(false);
});

test('drop frees the host at once and tells the child to discard the stream', () => {
  const { ev, log } = events();
  const s = host.open(ev)!;
  children[0].emit('message', { t: 'ready' });
  s.drop();
  expect(children[0].sent.at(-1)).toEqual({ t: 'drop' });
  expect(host.busy()).toBe(false);
  children[0].emit('message', { t: 'partial', text: 'late' });
  expect(log).toEqual([]);
  s.audio(pcm(1)); s.end(); // a dropped session says nothing more
  expect(children[0].sent.at(-1)).toEqual({ t: 'drop' });
});

test('a session dropped while the model loads sends nothing when it is ready', () => {
  const s = host.open(events().ev)!;
  s.audio(pcm(1));
  s.drop();
  children[0].emit('message', { t: 'ready' });
  expect(children[0].sent).toEqual([]);
  vi.advanceTimersByTime(300_000);
  expect(children[0].killed).toBe(true);
});

test('what the child said about a dropped session never reaches the next one', () => {
  const s = host.open(events().ev)!;
  children[0].emit('message', { t: 'ready' });
  s.end();
  s.drop();
  const { ev, log } = events();
  host.open(ev);
  children[0].emit('message', { t: 'final', text: 'old words' }); // sent before the child saw the drop
  expect(log).toEqual([]);
  expect(host.busy()).toBe(true);
  children[0].emit('message', { t: 'dropped' });
  children[0].emit('message', { t: 'partial', text: 'new' });
  expect(log).toEqual(['partial new']);
});
