import { expect, test } from 'vitest';
import { ancestors, comm } from './proctree.js';

test.skipIf(process.platform !== 'linux')('ancestors of this process are non-empty and stop at or before pid 1', () => {
  const a = ancestors(process.pid);
  expect(a.length).toBeGreaterThan(0);
  expect(a.every(p => p > 1)).toBe(true);
});

test.skipIf(process.platform !== 'linux')('comm of this process is a non-empty string', () => {
  const c = comm(process.pid);
  expect(typeof c).toBe('string');
  expect(c!.length).toBeGreaterThan(0);
});

import { parseTtyNr, ttyOf } from './proctree.js';

test('parseTtyNr maps pts majors to device paths and rejects the rest', () => {
  expect(parseTtyNr(34823)).toBe('/dev/pts/7');
  expect(parseTtyNr(0)).toBeUndefined();
  expect(parseTtyNr(1025)).toBeUndefined();
});

test('ttyOf a missing pid is undefined', () => {
  expect(ttyOf(2 ** 22 + 12345)).toBeUndefined();
});
