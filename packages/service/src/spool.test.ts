import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drainSpoolIfPending, logEvent, replaySpool } from './spool.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'spool-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('replaySpool applies valid lines in order, skips a bad line, leaves the file empty', () => {
  const p = join(dir, 'spool.jsonl');
  const ev = (n: number) => JSON.stringify({ at: n, event: { session_id: 's', hook_event_name: `E${n}` } });
  writeFileSync(p, [ev(1), 'not json', JSON.stringify({ at: 'x' }), ev(2)].join('\n') + '\n');
  const seen: Array<[string, number]> = [];
  const n = replaySpool(p, (e, at) => seen.push([e.hook_event_name as string, at]));
  expect(n).toBe(2);
  expect(seen).toEqual([['E1', 1], ['E2', 2]]);
  expect(readFileSync(p, 'utf8')).toBe('');
});

test('replaySpool on a missing file returns 0', () => {
  expect(replaySpool(join(dir, 'nope.jsonl'), () => { throw new Error('no'); })).toBe(0);
});

test('logEvent appends and rotates at 5 MB', () => {
  const p = join(dir, 'events.jsonl');
  logEvent(p, { session_id: 's', hook_event_name: 'A' } as any, 1);
  expect(JSON.parse(readFileSync(p, 'utf8').trim())).toEqual({ at: 1, event: { session_id: 's', hook_event_name: 'A' } });
  writeFileSync(p, 'x'.repeat(5 * 1024 * 1024 + 1));
  logEvent(p, { session_id: 's', hook_event_name: 'B' } as any, 2);
  expect(statSync(`${p}.1`).size).toBe(5 * 1024 * 1024 + 1);
  expect(readFileSync(p, 'utf8').trim().split('\n')).toHaveLength(1);
  expect(existsSync(p)).toBe(true);
});

test('B3: drainSpoolIfPending replays only a non-empty spool', () => {
  const p = join(dir, 'spool.jsonl');
  const apply = vi.fn();
  expect(drainSpoolIfPending(join(dir, 'nope.jsonl'), apply)).toBe(0);
  writeFileSync(p, '');
  expect(drainSpoolIfPending(p, apply)).toBe(0);
  expect(apply).not.toHaveBeenCalled();
  writeFileSync(p, JSON.stringify({ at: 5, event: { session_id: 's', hook_event_name: 'Stop' } }) + '\n');
  expect(drainSpoolIfPending(p, apply)).toBe(1);
  expect(apply).toHaveBeenCalledWith({ session_id: 's', hook_event_name: 'Stop' }, 5);
  expect(readFileSync(p, 'utf8')).toBe('');
});

test('B5: logEvent creates events.jsonl with mode 0600', () => {
  const p = join(dir, 'events.jsonl');
  logEvent(p, { session_id: 's', hook_event_name: 'A' } as any, 1);
  expect(statSync(p).mode & 0o777).toBe(0o600);
});
