// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Handlers } from './dictation';
import { listenNemotron } from './nemotron';

class FakeSocket {
  static last: FakeSocket;
  readyState = 0;
  binaryType = '';
  sent: Array<string | ArrayBuffer> = [];
  closed = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.last = this; }
  send(d: string | ArrayBuffer): void { this.sent.push(d); }
  close(): void { if (this.readyState === 3) return; this.readyState = 3; this.closed += 1; this.onclose?.(); }
  open(): void { this.readyState = 1; this.onopen?.(); }
  say(m: object): void { this.onmessage?.({ data: JSON.stringify(m) }); }
}

let log: string[];
let h: Handlers;
let frame: ((f: Float32Array) => void) | undefined;
let micStopped: number;
let mic: { resolve(): void; reject(name: string): void };
const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function start() {
  const open = (onFrame: (f: Float32Array) => void) => new Promise<{ stop(): void }>((resolve, reject) => {
    frame = onFrame;
    mic = {
      resolve: () => resolve({ stop: () => { micStopped += 1; } }),
      reject: name => reject(Object.assign(new Error(name), { name })),
    };
  });
  return listenNemotron(h, { open, socket: u => new FakeSocket(u) as unknown as WebSocket, url: 'ws://x/api/voice/stream' });
}
const pcm = (v: number): Float32Array => new Float32Array(1600).fill(v);

beforeEach(() => {
  vi.useFakeTimers();
  log = []; frame = undefined; micStopped = 0;
  h = { onPhase: p => log.push(`phase ${p}`), onText: t => log.push(`text ${t}`), onEnd: f => log.push(f === undefined ? 'end' : `end: ${f}`) };
});
afterEach(() => vi.useRealTimers());

it('opens the socket and the microphone together, and listens once the microphone is open', async () => {
  start();
  expect(FakeSocket.last.url).toBe('ws://x/api/voice/stream');
  expect(frame).toBeDefined();
  expect(log).toEqual([]);
  mic.resolve(); await flush();
  expect(log).toEqual(['phase listening']);
});

it('audio captured before the socket is open is sent after it, in order', async () => {
  start();
  mic.resolve(); await flush();
  frame!(pcm(0.1)); frame!(pcm(0.2));
  expect(FakeSocket.last.sent).toEqual([]);
  FakeSocket.last.open();
  frame!(pcm(0.3));
  const sent = FakeSocket.last.sent as ArrayBuffer[];
  expect(sent.map(b => b.byteLength)).toEqual([6400, 6400, 6400]);
  expect(sent.map(b => new Float32Array(b)[0])).toEqual([pcm(0.1)[0], pcm(0.2)[0], pcm(0.3)[0]]);
});

it('partial text is reported as it comes', async () => {
  start(); mic.resolve(); await flush(); FakeSocket.last.open();
  FakeSocket.last.say({ partial: 'a' });
  FakeSocket.last.say({ partial: 'a b' });
  expect(log.slice(1)).toEqual(['text a', 'text a b']);
});

it('stop ends the capture, asks for the end and waits for the final text', async () => {
  const s = start(); mic.resolve(); await flush(); FakeSocket.last.open();
  s.stop();
  expect(micStopped).toBe(1);
  expect(FakeSocket.last.sent.at(-1)).toBe('end');
  expect(log.at(-1)).toBe('phase finishing');
  frame!(pcm(0.5)); // a late frame is not sent after the end
  expect(FakeSocket.last.sent.at(-1)).toBe('end');
  FakeSocket.last.say({ final: 'a b' });
  expect(log.slice(-2)).toEqual(['text a b', 'end']);
  FakeSocket.last.close();
  s.stop(); s.cancel();
  expect(log.filter(l => l.startsWith('end'))).toHaveLength(1);
});

it('stop before the socket is open sends the held audio and then the end', async () => {
  const s = start(); mic.resolve(); await flush();
  frame!(pcm(0.1));
  s.stop();
  FakeSocket.last.open();
  expect(FakeSocket.last.sent).toHaveLength(2);
  expect(FakeSocket.last.sent[1]).toBe('end');
});

it('a failure from the service ends with its reason', async () => {
  start(); mic.resolve(); await flush(); FakeSocket.last.open();
  FakeSocket.last.say({ failure: 'Dictation is already in use in another tab' });
  expect(log.at(-1)).toBe('end: Dictation is already in use in another tab');
  expect(micStopped).toBe(1);
});

it('gives up when nothing arrives for 15 s while finishing; a partial restarts the wait', async () => {
  const s = start(); mic.resolve(); await flush(); FakeSocket.last.open();
  s.stop();
  vi.advanceTimersByTime(10_000);
  FakeSocket.last.say({ partial: 'still' });
  vi.advanceTimersByTime(14_999);
  expect(log.at(-1)).toBe('text still');
  vi.advanceTimersByTime(1);
  expect(log.at(-1)).toBe('end: Nemotron stopped answering');
  expect(FakeSocket.last.closed).toBe(1);
});

it('there is no time limit while still listening', async () => {
  start(); mic.resolve(); await flush(); FakeSocket.last.open();
  vi.advanceTimersByTime(120_000);
  expect(log).toEqual(['phase listening']);
});

it('cancel closes the socket, stops the capture and reports nothing more', async () => {
  const s = start(); mic.resolve(); await flush(); FakeSocket.last.open();
  s.cancel();
  expect(FakeSocket.last.closed).toBe(1);
  expect(micStopped).toBe(1);
  expect(log.at(-1)).toBe('end');
  FakeSocket.last.say({ partial: 'late' });
  frame!(pcm(0.1));
  expect(log.at(-1)).toBe('end');
  expect(log.filter(l => l.startsWith('end'))).toHaveLength(1);
});

it('a refused microphone closes the socket and says how to allow it', async () => {
  start();
  FakeSocket.last.open();
  mic.reject('NotAllowedError'); await flush();
  expect(FakeSocket.last.closed).toBe(1);
  expect(log).toEqual(["end: Microphone access was denied. Allow it for this page in the browser's site settings."]);
});

it('a missing microphone says so', async () => {
  start();
  mic.reject('NotFoundError'); await flush();
  expect(log).toEqual(['end: No microphone was found.']);
});

it('a microphone that opens after a cancel is stopped at once', async () => {
  const s = start();
  s.cancel();
  mic.resolve(); await flush();
  expect(micStopped).toBe(1);
  expect(log).toEqual(['end']);
});

it('a socket that cannot be opened says the service did not answer', async () => {
  start(); mic.resolve(); await flush();
  FakeSocket.last.onerror?.();
  FakeSocket.last.close();
  expect(log.at(-1)).toBe('end: Voice input failed: the service did not answer');
  expect(micStopped).toBe(1);
});

it('a socket that closes with no last word ends quietly', async () => {
  start(); mic.resolve(); await flush(); FakeSocket.last.open();
  FakeSocket.last.close();
  expect(log.at(-1)).toBe('end');
});
