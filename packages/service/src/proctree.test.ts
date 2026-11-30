import { expect, test } from 'vitest';
import { ancestors, comm } from './proctree.js';

test('ancestors of this process are non-empty and stop at or before pid 1', () => {
  const a = ancestors(process.pid);
  expect(a.length).toBeGreaterThan(0);
  expect(a.every(p => p > 1)).toBe(true);
});

test('comm of this process is a non-empty string', () => {
  const c = comm(process.pid);
  expect(typeof c).toBe('string');
  expect(c!.length).toBeGreaterThan(0);
});
