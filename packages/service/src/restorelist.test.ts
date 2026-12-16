import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { RESTORE_MAX_AGE_MS, RestoreList } from './restorelist.js';

const T0 = 1_000_000_000_000;
let path: string;
let now: number;
const make = () => new RestoreList(path, () => now);
const ids = (l: RestoreList) => l.entries().map(e => e.sessionId);
const onDisk = () => JSON.parse(readFileSync(path, 'utf8'));

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), 'restorelist-')), 'restore.json');
  now = T0;
});

describe('RestoreList', () => {
  test('adds a new session once', () => {
    const l = make();
    l.observe(['a']);
    l.observe(['a']);
    expect(l.entries()).toEqual([{ sessionId: 'a', lastSeenAt: T0 }]);
  });

  test('refreshes lastSeenAt at most once a minute', () => {
    const l = make();
    l.observe(['a']);
    now = T0 + 59_000; l.observe(['a']);
    expect(l.entries()[0].lastSeenAt).toBe(T0);
    now = T0 + 60_000; l.observe(['a']);
    expect(l.entries()[0].lastSeenAt).toBe(T0 + 60_000);
  });

  test('keeps sessions that stop being observed', () => {
    const l = make();
    l.observe(['a']);
    l.observe([]);
    expect(ids(l)).toEqual(['a']);
  });

  test.each(['prompt_input_exit', 'clear', 'logout', 'resume'])('ended removes for reason %s', reason => {
    const l = make();
    l.observe(['a', 'b']);
    l.ended('a', reason);
    expect(ids(l)).toEqual(['b']);
  });

  test.each(['other', undefined, '', 42])('ended keeps for reason %s', reason => {
    const l = make();
    l.observe(['a']);
    l.ended('a', reason);
    expect(ids(l)).toEqual(['a']);
  });

  test('does not re-add an ID within 30 s of its end', () => {
    const l = make();
    l.observe(['a']);
    l.ended('a', 'prompt_input_exit');
    now = T0 + 29_000; l.observe(['a']);
    expect(ids(l)).toEqual([]);
    now = T0 + 31_000; l.observe(['a']);
    expect(ids(l)).toEqual(['a']);
  });

  test('remove drops the named IDs only', () => {
    const l = make();
    l.observe(['a', 'b', 'c']);
    l.remove(['a', 'c']);
    expect(ids(l)).toEqual(['b']);
  });

  test('drops entries older than 7 days', () => {
    const l = make();
    l.observe(['a']);
    now = T0 + RESTORE_MAX_AGE_MS + 1;
    expect(l.entries()).toEqual([]);
    expect(onDisk()).toEqual({ sessions: [] });
  });

  test('persists and reloads, mode 0600', () => {
    make().observe(['a', 'b']);
    expect(make().entries()).toEqual([{ sessionId: 'a', lastSeenAt: T0 }, { sessionId: 'b', lastSeenAt: T0 }]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test.each(['{', '[]', '{"sessions":[{"sessionId":1,"lastSeenAt":5}]}', '{"sessions":"x"}'])(
    'a corrupt or wrong-shaped file (%s) is an empty list, replaced on the next write', text => {
      writeFileSync(path, text);
      const l = make();
      expect(l.entries()).toEqual([]);
      l.observe(['a']);
      expect(onDisk()).toEqual({ sessions: [{ sessionId: 'a', lastSeenAt: T0 }] });
    });

  test('a missing file is an empty list', () => {
    expect(make().entries()).toEqual([]);
  });

  test('observe without changes does not write', () => {
    const l = make();
    l.observe(['a']);
    writeFileSync(path, 'sentinel');
    now = T0 + 1000; l.observe(['a']);
    expect(readFileSync(path, 'utf8')).toBe('sentinel');
  });
});
