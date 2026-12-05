import { expect, test } from 'vitest';
import { USAGE, usageFor } from './usage.js';

test('--help and -h print to stdout and exit 0', () => {
  expect(usageFor('--help')).toEqual({ stream: 'stdout', code: 0 });
  expect(usageFor('-h')).toEqual({ stream: 'stdout', code: 0 });
});
test('an unknown command or none prints to stderr and exits 1', () => {
  expect(usageFor('nope')).toEqual({ stream: 'stderr', code: 1 });
  expect(usageFor(undefined)).toEqual({ stream: 'stderr', code: 1 });
});
test('the usage line names every command', () => {
  for (const w of ['serve', 'claude', 'install', 'uninstall', 'doctor', '--version', '--help']) expect(USAGE).toContain(w);
});
