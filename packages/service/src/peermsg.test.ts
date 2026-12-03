import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { canMessage, NO_KEY, REFUSED, sendPeerMessage, UNREACHABLE } from './peermsg.js';
import type { RegistryEntry } from './registry.js';

const fast = { timeoutMs: 300, settleMs: 50 };
let dir: string, sock: string, server: net.Server | undefined;
let lines: string[], connections: number;

// Unix socket paths are limited to about 100 bytes, so the socket is under /tmp, not os.tmpdir().
beforeEach(() => {
  dir = mkdtempSync('/tmp/0v5-');
  mkdirSync(join(dir, 'sessions'));
  sock = join(dir, 's.sock');
  lines = []; connections = 0; server = undefined;
});
afterEach(async () => {
  if (server) await new Promise<void>(r => server!.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for a session's socket. `dropAfterFirstLine` closes the connection as a session does on a bad token. */
function listen(opts: { dropAfterFirstLine?: boolean } = {}): Promise<void> {
  server = net.createServer(c => {
    connections++;
    let buf = '';
    c.setEncoding('utf8');
    c.on('error', () => {});
    c.on('data', d => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) !== -1) {
        lines.push(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (opts.dropAfterFirstLine) { c.destroy(); return; }
      }
    });
  });
  return new Promise(r => server!.listen(sock, () => r()));
}
const key = (body: unknown = { peerToken: 'ab12', procStart: 'Thu Dec  3 06:34:43 2026' }) =>
  writeFileSync(join(dir, 'sessions', '11.abc.key'), JSON.stringify(body));
const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
  pid: 11, sessionId: 's-11', cwd: '/w/alpha', kind: 'interactive', status: 'idle', statusUpdatedAt: 1,
  configDir: dir, procStart: 'Thu Dec 3 06:34:43 2026', messagingSocketPath: sock, peerProtocol: 1, hasPeerKey: true, ...over,
});

test('sends the auth line, then the user line', async () => {
  await listen(); key();
  expect(await sendPeerMessage(entry(), 'hello', fast)).toEqual({ ok: true });
  expect(lines.map(l => JSON.parse(l))).toEqual([
    { type: 'auth', token: 'ab12' },
    { type: 'user', message: { content: 'hello' }, from: '0v5rvi5w', session_id: 's-11' },
  ]);
});

test('a newline in the text stays inside one line', async () => {
  await listen(); key();
  expect(await sendPeerMessage(entry(), 'a\nb', fast)).toEqual({ ok: true });
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[1]).message.content).toBe('a\nb');
});

test('no key file: NO_KEY, nothing connects', async () => {
  await listen();
  expect(await sendPeerMessage(entry(), 'hello', fast)).toEqual({ ok: false, reason: NO_KEY });
  expect(connections).toBe(0);
});

test('a key file without a token, or not JSON: NO_KEY', async () => {
  await listen();
  key({ procStart: 'x' });
  expect(await sendPeerMessage(entry(), 'hello', fast)).toEqual({ ok: false, reason: NO_KEY });
  writeFileSync(join(dir, 'sessions', '11.abc.key'), '{"peerTok');
  expect(await sendPeerMessage(entry(), 'hello', fast)).toEqual({ ok: false, reason: NO_KEY });
  expect(connections).toBe(0);
});

test('key procStart differs from the entry: UNREACHABLE, nothing connects', async () => {
  await listen(); key({ peerToken: 'ab12', procStart: 'Wed Dec  2 01:00:00 2026' });
  expect(await sendPeerMessage(entry(), 'hello', fast)).toEqual({ ok: false, reason: UNREACHABLE });
  expect(connections).toBe(0);
});

test('session closes after the auth line: REFUSED', async () => {
  await listen({ dropAfterFirstLine: true }); key();
  expect(await sendPeerMessage(entry(), 'hello', fast)).toEqual({ ok: false, reason: REFUSED });
});

test('socket file with no listener: UNREACHABLE within the time box', async () => {
  key(); writeFileSync(sock, '');
  const t0 = Date.now();
  expect(await sendPeerMessage(entry(), 'hello', fast)).toEqual({ ok: false, reason: UNREACHABLE });
  expect(Date.now() - t0).toBeLessThan(1000);
});

test('no socket path on the entry: UNREACHABLE', async () => {
  key();
  expect(await sendPeerMessage(entry({ messagingSocketPath: undefined }), 'hello', fast)).toEqual({ ok: false, reason: UNREACHABLE });
});

test('the token is in no result', async () => {
  key({ peerToken: 'ab12', procStart: 'other' });
  const a = await sendPeerMessage(entry(), 'hello', fast);
  key(); writeFileSync(sock, '');
  const b = await sendPeerMessage(entry(), 'hello', fast);
  expect(JSON.stringify([a, b])).not.toContain('ab12');
});

test('canMessage: needs protocol 1, a socket path and a key', () => {
  expect(canMessage(entry())).toBe(true);
  expect(canMessage(entry({ peerProtocol: 2 }))).toBe(false);
  expect(canMessage(entry({ peerProtocol: undefined }))).toBe(false);
  expect(canMessage(entry({ messagingSocketPath: undefined }))).toBe(false);
  expect(canMessage(entry({ hasPeerKey: false }))).toBe(false);
});

test('a key whose procStart is a number is compared like the registry does: a different one is stale', async () => {
  await listen(); key({ peerToken: 'ab12', procStart: 999 });
  expect(await sendPeerMessage(entry({ procStart: '500' }), 'hello', fast)).toEqual({ ok: false, reason: UNREACHABLE });
  expect(connections).toBe(0);
});

test('a key whose numeric procStart equals the entry is used', async () => {
  await listen(); key({ peerToken: 'ab12', procStart: 500 });
  expect(await sendPeerMessage(entry({ procStart: '500' }), 'hello', fast)).toEqual({ ok: true });
});
