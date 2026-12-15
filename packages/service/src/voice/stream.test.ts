import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Session, SessionEvents } from './decoderhost.js';
import type { NemotronState } from './installer.js';
import { VoiceSocket } from './stream.js';

class FakeWs {
  sent: string[] = [];
  closed = 0;
  private handlers: Record<string, Array<(...a: any[]) => void>> = {};
  send(m: string): void { this.sent.push(m); }
  close(): void { this.closed += 1; this.emit('close'); }
  on(ev: string, h: (...a: any[]) => void): this { (this.handlers[ev] ??= []).push(h); return this; }
  emit(ev: string, ...a: any[]): void { for (const h of this.handlers[ev] ?? []) h(...a); }
  binary(samples: number[]): void { this.emit('message', Buffer.from(new Float32Array(samples).buffer), true); }
  text(t: string): void { this.emit('message', Buffer.from(t), false); }
}

let state: NemotronState;
let log: string[];
let heard: Float32Array[];
let ev: SessionEvents | undefined;
let free: boolean;
let sock: VoiceSocket;
beforeEach(() => {
  vi.useFakeTimers();
  state = { state: 'installed', bytes: 1 };
  log = []; heard = []; ev = undefined; free = true;
  const session: Session = {
    audio: pcm => { heard.push(pcm); }, end: () => { log.push('end'); }, drop: () => { log.push('drop'); },
  };
  sock = new VoiceSocket({
    host: { open: e => { if (!free) return undefined; ev = e; return session; } },
    state: () => state, maxMs: 600_000, setTimer: setTimeout, clearTimer: clearTimeout,
  });
});
afterEach(() => vi.useRealTimers());
const attach = (): FakeWs => { const ws = new FakeWs(); sock.attach(ws as any); return ws; };

test.each([
  [{ state: 'absent' }],
  [{ state: 'adding', step: 'model', received: 1, total: 2 }],
  [{ state: 'failed', reason: 'x', installed: true }],
] as Array<[NemotronState]>)('without an installed engine the socket says so and closes (%j)', s => {
  state = s;
  const ws = attach();
  expect(ws.sent).toEqual(['{"failure":"Nemotron is not installed"}']);
  expect(ws.closed).toBe(1);
  expect(ev).toBeUndefined();
});

test('a second dictation at the same time is refused', () => {
  free = false;
  const ws = attach();
  expect(ws.sent).toEqual(['{"failure":"Dictation is already in use in another tab"}']);
  expect(ws.closed).toBe(1);
});

test('audio frames reach the decoder as samples', () => {
  const ws = attach();
  ws.binary([0.5, -0.25, 0]);
  expect(heard).toHaveLength(1);
  expect(Array.from(heard[0])).toEqual([0.5, -0.25, 0]);
});

test('partials are passed on; the final is sent and the socket closed', () => {
  const ws = attach();
  ev!.onPartial('a');
  ws.text('end');
  expect(log).toEqual(['end']);
  ev!.onFinal('a b');
  expect(ws.sent).toEqual(['{"partial":"a"}', '{"final":"a b"}']);
  expect(ws.closed).toBe(1);
  expect(log).toEqual(['end']); // a finished session is not dropped
});

test('a failure is sent and the socket closed', () => {
  const ws = attach();
  ev!.onFailure('Nemotron stopped unexpectedly');
  expect(ws.sent).toEqual(['{"failure":"Nemotron stopped unexpectedly"}']);
  expect(ws.closed).toBe(1);
  expect(log).toEqual([]);
});

test.each([
  ['a frame that is not whole samples', (ws: FakeWs) => ws.emit('message', Buffer.alloc(6), true)],
  ['a frame longer than one second', (ws: FakeWs) => ws.emit('message', Buffer.alloc(64004), true)],
  ['an unknown text frame', (ws: FakeWs) => ws.text('hello')],
])('%s closes the socket and drops the session', (_n, send) => {
  const ws = attach();
  send(ws);
  expect(ws.closed).toBe(1);
  expect(log).toEqual(['drop']);
  expect(heard).toEqual([]);
});

test('a page that goes away in the middle frees the decoder, once', () => {
  const ws = attach();
  ws.binary([0.1]);
  ws.emit('close');
  ws.emit('close');
  expect(log).toEqual(['drop']);
});

test('a page that goes away after asking for the end still frees the decoder', () => {
  const ws = attach();
  ws.text('end');
  ws.emit('close');
  expect(log).toEqual(['end', 'drop']);
});

test('a dictation is ended for the page after ten minutes', () => {
  const ws = attach();
  vi.advanceTimersByTime(599_999);
  expect(log).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(log).toEqual(['end']);
  ws.binary([0.1]); // audio after the end is not fed
  ws.text('end');
  expect(heard).toEqual([]);
  expect(log).toEqual(['end']);
});

test('nothing is sent to a socket that is closed, and its timer is cleared', () => {
  const ws = attach();
  ws.emit('close');
  ev!.onPartial('late');
  ev!.onFinal('late');
  expect(ws.sent).toEqual([]);
  vi.advanceTimersByTime(600_000);
  expect(log).toEqual(['drop']);
});
