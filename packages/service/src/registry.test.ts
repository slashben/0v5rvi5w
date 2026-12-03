import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveProcStart, procStartOf, scanRegistry, transcriptPathFor } from './registry.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'reg-')); mkdirSync(join(dir, 'sessions')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (name: string, body: unknown) =>
  writeFileSync(join(dir, 'sessions', name), typeof body === 'string' ? body : JSON.stringify(body));
const valid = (over: Record<string, unknown> = {}) => ({
  pid: 3, procStart: '77', sessionId: 's-3', cwd: '/w', name: 'n', kind: 'interactive',
  status: 'busy', statusUpdatedAt: 5, ...over,
});

test('returns live entries with configDir set', () => {
  put('3.json', valid());
  const r = scanRegistry([dir], () => '77');
  expect(r).toHaveLength(1);
  expect(r[0]).toMatchObject({ pid: 3, sessionId: 's-3', name: 'n', cwd: '/w', status: 'busy', configDir: dir });
});

test('review focus 3: pid reuse is rejected', () => {
  put('3.json', valid());
  expect(scanRegistry([dir], () => '99')).toEqual([]);
});

test('dead process is rejected', () => {
  put('3.json', valid());
  expect(scanRegistry([dir], () => undefined)).toEqual([]);
});

test('review focus 2: truncated JSON and .key files are skipped', () => {
  put('1.json', '{"pid":1,"sess');
  put('2.abc.key', 'x');
  put('3.json', valid());
  const r = scanRegistry([dir], () => '77');
  expect(r.map(e => e.pid)).toEqual([3]);
});

test('files lacking numeric pid or string sessionId are skipped', () => {
  put('4.json', valid({ pid: '4' }));
  put('5.json', valid({ sessionId: 5 }));
  expect(scanRegistry([dir], () => '77')).toEqual([]);
});

test('reads several config dirs; missing dir is not an error', () => {
  const other = mkdtempSync(join(tmpdir(), 'reg-'));
  try {
    mkdirSync(join(other, 'sessions'));
    put('3.json', valid());
    writeFileSync(join(other, 'sessions', '8.json'), JSON.stringify(valid({ pid: 8, sessionId: 's-8' })));
    const r = scanRegistry([dir, join(dir, 'nope'), other], () => '77');
    expect(r.map(e => e.pid).sort()).toEqual([3, 8]);
    expect(r.find(e => e.pid === 8)!.configDir).toBe(other);
  } finally { rmSync(other, { recursive: true, force: true }); }
});

test.skipIf(process.platform !== 'linux')('procStartOf reads /proc', () => {
  expect(procStartOf(process.pid)).toMatch(/^\d+$/);
  expect(procStartOf(2 ** 22 + 12345)).toBeUndefined();
});

// A /proc/<pid>/stat line: state is field 3, tty_nr field 7, starttime field 22.
const statLine = (state: string, tty: number) =>
  `42 (cla) ude) ${state} 2190 42 40 ${tty} -1 4194304 ${Array(12).fill(0).join(' ')} 45816083 1 2 3`;

test('a stopped process with no controlling terminal is not live', () => {
  expect(liveProcStart(statLine('T', 0))).toBeUndefined();
});

test('running, sleeping and suspended-in-a-terminal processes are live', () => {
  expect(liveProcStart(statLine('S', 34822))).toBe('45816083');
  expect(liveProcStart(statLine('R', 0))).toBe('45816083'); // headless, still running
  expect(liveProcStart(statLine('T', 34822))).toBe('45816083'); // Ctrl+Z: `fg` brings it back
});

test('transcriptPathFor finds the transcript across project dirs', () => {
  mkdirSync(join(dir, 'projects', 'p1'), { recursive: true });
  writeFileSync(join(dir, 'projects', 'p1', 's-3.jsonl'), '');
  put('3.json', valid());
  const [e] = scanRegistry([dir], () => '77');
  expect(transcriptPathFor(e)).toBe(join(dir, 'projects', 'p1', 's-3.jsonl'));
  expect(transcriptPathFor({ ...e, sessionId: 'missing' })).toBeUndefined();
});

test('transcriptPathFor rejects session ids with path characters', () => {
  mkdirSync(join(dir, 'projects', 'p1'), { recursive: true });
  writeFileSync(join(dir, 'projects', 'p1', 's-3.jsonl'), '');
  put('3.json', valid());
  const [e] = scanRegistry([dir], () => '77');
  expect(transcriptPathFor({ ...e, sessionId: '../p1/s-3' })).toBeUndefined();
  expect(transcriptPathFor({ ...e, sessionId: '' })).toBeUndefined();
});

test('bridgeSessionId is kept only when it is a plain session_ id', () => {
  const ids = (v: unknown) => { put('3.json', valid({ bridgeSessionId: v })); return scanRegistry([dir], () => '77')[0].bridgeSessionId; };
  expect(ids('session_01BNx7qgMSqayeTFYw6sc2HT')).toBe('session_01BNx7qgMSqayeTFYw6sc2HT');
  expect(ids(null)).toBeUndefined();
  expect(ids(undefined)).toBeUndefined();
  expect(ids(42)).toBeUndefined();
  expect(ids('session_x/../evil')).toBeUndefined();
  expect(ids('https://evil.example')).toBeUndefined();
  expect(ids('cse_01abc')).toBeUndefined();
});

test('a macOS registry entry matches its process whatever the padding of the date', () => {
  put('720.json', valid({ pid: 720, pidDomain: 'darwin', procStart: 'Wed Dec  2 06:27:35 2026' }));
  const r = scanRegistry([dir], () => 'Wed Dec 2 06:27:35 2026');
  expect(r).toHaveLength(1);
  expect(r[0].procStart).toBe('Wed Dec  2 06:27:35 2026');
  expect(scanRegistry([dir], () => 'Wed Dec 2 06:27:36 2026')).toEqual([]);
});

test('keeps the messaging socket, protocol, entrypoint and Desktop id', () => {
  put('11.json', valid({
    pid: 11, messagingSocketPath: '/tmp/cc-socks/11.sock', peerProtocol: 1,
    entrypoint: 'claude-desktop', hostSessionId: 'local_ab-12',
  }));
  put('11.abc.key', '{}');
  const [e] = scanRegistry([dir], () => '77');
  expect(e.messagingSocketPath).toBe('/tmp/cc-socks/11.sock');
  expect(e.peerProtocol).toBe(1);
  expect(e.entrypoint).toBe('claude-desktop');
  expect(e.hostSessionId).toBe('local_ab-12');
  expect(e.hasPeerKey).toBe(true);
});

test('drops a relative or non-.sock socket path and a malformed Desktop id; no key file means hasPeerKey false', () => {
  put('11.json', valid({ pid: 11, messagingSocketPath: 'cc/11.sock', hostSessionId: 'local_a/../b', peerProtocol: '1' }));
  put('12.json', valid({ pid: 12, messagingSocketPath: '/tmp/x.txt' }));
  put('13.json', valid({ pid: 13, messagingSocketPath: '/tmp/a\0.sock' }));
  put('111.abc.key', '{}');
  const r = scanRegistry([dir], () => '77');
  expect(r).toHaveLength(3);
  for (const e of r) {
    expect(e.messagingSocketPath).toBeUndefined();
    expect(e.hostSessionId).toBeUndefined();
    expect(e.peerProtocol).toBeUndefined();
    expect(e.hasPeerKey).toBe(false);
  }
});
