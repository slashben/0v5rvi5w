import { realpathSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createProcInfo, linuxExeOf, linuxProcInfo, sameStart } from './procinfo.js';
import { PsTable } from './psinfo.js';
import { ancestors, comm, ttyOf } from './proctree.js';
import { procStartOf } from './registry.js';

test('sameStart ignores padding and trailing space, and never matches an unknown value', () => {
  expect(sameStart('Wed Dec  2 06:27:35 2026', 'Wed Dec 2 06:27:35 2026 ')).toBe(true);
  expect(sameStart('45816083', '45816083')).toBe(true);
  expect(sameStart('45816083', '45816084')).toBe(false);
  expect(sameStart(undefined, 'x')).toBe(false);
  expect(sameStart('x', undefined)).toBe(false);
});

test('the Linux implementation is the existing /proc functions', async () => {
  const info = linuxProcInfo();
  await expect(info.refresh()).resolves.toBeUndefined();
  expect(info.ancestors).toBe(ancestors);
  expect(info.comm).toBe(comm);
  expect(info.ttyOf).toBe(ttyOf);
  expect(info.startOf).toBe(procStartOf);
  expect(info.exeOf(2 ** 22 + 12345)).toBeUndefined();
});

test.skipIf(process.platform !== 'linux')('linuxExeOf gives the running binary', () => {
  expect(realpathSync(linuxExeOf(process.pid)!)).toBe(realpathSync(process.execPath));
});

test('createProcInfo picks the ps table on macOS and /proc everywhere else', () => {
  expect(createProcInfo('darwin')).toBeInstanceOf(PsTable);
  expect(createProcInfo('linux').ancestors).toBe(ancestors);
  expect(createProcInfo('freebsd').ancestors).toBe(ancestors);
});
