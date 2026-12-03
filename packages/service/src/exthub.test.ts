import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { ExtHub, focusSeenDue } from './exthub.js';
import { createServer } from './http.js';

let server: http.Server;
let hub: ExtHub;
let port: number;
let clock = 1000;
const clients: WebSocket[] = [];

beforeEach(async () => {
  clock = 1000;
  hub = new ExtHub(() => clock);
  server = createServer({
    store: {} as never, config: {} as never,
    onUpgrade: (req, socket, head) => hub.handleUpgrade(req, socket, head),
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  vi.useRealTimers();
  for (const c of clients.splice(0)) c.terminate();
  server.closeAllConnections();
  await new Promise<void>(r => server.close(() => r()));
});

async function connect(state: object, path = '/ext'): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  clients.push(ws);
  await new Promise<void>((res, rej) => { ws.on('open', () => res()); ws.on('error', rej); });
  send(ws, state);
  await settle();
  return ws;
}
const send = (ws: WebSocket, s: object) => ws.send(JSON.stringify({ type: 'state', ...s }));
const settle = () => new Promise<void>(r => setTimeout(r, 30));
const st = (o: object = {}) => ({ workspaceName: 'w', terminalPids: [10, 11], activePid: 10, focused: true, ...o });

describe('ExtHub', () => {
  it('a connected window is found by terminal pid', async () => {
    await connect(st());
    expect(hub.windowForPid([99, 11])?.workspaceName).toBe('w');
    expect(hub.windowForPid([99])).toBeUndefined();
  });

  it('show sends a show frame and resolves ok when the client replies shown', async () => {
    const ws = await connect(st());
    ws.on('message', d => {
      const m = JSON.parse(String(d));
      expect(m).toMatchObject({ type: 'show', pid: 11 });
      ws.send(JSON.stringify({ type: 'shown', id: m.id, ok: true }));
    });
    expect(await hub.show([11])).toEqual({ ok: true, workspaceName: 'w' });
  });

  it('the workspace path is kept when it is a sensible string and returned by show', async () => {
    const ws = await connect(st({ workspacePath: '/w/proj' }));
    expect(hub.windowForPid([11])?.workspacePath).toBe('/w/proj');
    ws.on('message', d => ws.send(JSON.stringify({ type: 'shown', id: JSON.parse(String(d)).id, ok: true })));
    expect(await hub.show([11])).toEqual({ ok: true, workspaceName: 'w', workspacePath: '/w/proj' });
    for (const bad of [7, '', 'x'.repeat(4097), null, ['/w']]) {
      send(ws, st({ workspacePath: bad }));
      await settle();
      expect(hub.windowForPid([11])?.workspacePath, String(bad).slice(0, 10)).toBeUndefined();
    }
    expect('workspacePath' in (await hub.show([11]))).toBe(false);
  });

  it('show resolves {ok:false} after 1000 ms with no reply', async () => {
    await connect(st());
    vi.useFakeTimers();
    const p = hub.show([11]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toMatchObject({ ok: false });
  });

  it('show resolves {ok:false} when no window hosts the pid', async () => {
    expect(await hub.show([5])).toEqual({ ok: false });
  });

  it('type() sends a frame and resolves true on typed ok', async () => {
    const ws = await connect(st());
    ws.on('message', d => {
      const m = JSON.parse(String(d));
      expect(m).toMatchObject({ type: 'type', pid: 11, text: 'hi' });
      ws.send(JSON.stringify({ type: 'typed', id: m.id, ok: true }));
    });
    expect(await hub.type([11], 'hi')).toBe(true);
  });

  it('type() resolves false when the client replies ok:false', async () => {
    const ws = await connect(st());
    ws.on('message', d => ws.send(JSON.stringify({ type: 'typed', id: JSON.parse(String(d)).id, ok: false })));
    expect(await hub.type([11], 'hi')).toBe(false);
  });

  it('type() resolves false when the extension never replies (old version)', async () => {
    await connect(st());
    vi.useFakeTimers();
    const p = hub.type([11], 'hi');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe(false);
  });

  it('type() resolves false when no window owns the pid', async () => {
    expect(await hub.type([5], 'hi')).toBe(false);
  });

  it('window disappears on socket close', async () => {
    const ws = await connect(st());
    ws.close();
    await settle();
    expect(hub.windowForPid([10])).toBeUndefined();
  });

  it('focusedPidSince tracks the focused window and resets since when the active terminal changes', async () => {
    const ws = await connect(st());
    expect(hub.focusedPidSince()).toEqual({ pid: 10, since: 1000 });
    clock = 2000;
    send(ws, st());
    await settle();
    expect(hub.focusedPidSince()).toEqual({ pid: 10, since: 1000 });
    clock = 3000;
    send(ws, st({ activePid: 11 }));
    await settle();
    expect(hub.focusedPidSince()).toEqual({ pid: 11, since: 3000 });
    send(ws, st({ activePid: 11, focused: false }));
    await settle();
    expect(hub.focusedPidSince()).toBeUndefined();
  });

  it('focusSeenDue honours the 2000 ms threshold from the later timestamp', () => {
    expect(focusSeenDue(1000, 500, 2999)).toBe(false);
    expect(focusSeenDue(1000, 500, 3000)).toBe(true);
    expect(focusSeenDue(1000, 4000, 5999)).toBe(false);
  });

  it('upgrade with Host: evil.example is refused', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ext`, { headers: { Host: 'evil.example' } });
    clients.push(ws);
    await expect(new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); })).rejects.toBeDefined();
  });

  it('upgrade on another path is refused', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/other`);
    clients.push(ws);
    await expect(new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); })).rejects.toBeDefined();
  });
});
