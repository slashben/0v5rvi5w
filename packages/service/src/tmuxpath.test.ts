import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { resolveClaude, resolveTmux } from './tmuxpath.js';

let root: string, bin: string, pinned: string;
const exe = (p: string): string => { writeFileSync(p, '#!/bin/sh\n'); chmodSync(p, 0o755); return p; };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tmuxpath-'));
  bin = join(root, 'bin'); pinned = join(root, 'pinned');
  mkdirSync(bin); mkdirSync(pinned);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('uses OVERVIEW_TMUX while that file exists', () => {
  exe(join(bin, 'tmux'));
  const p = exe(join(pinned, 'tmux'));
  expect(resolveTmux({ OVERVIEW_TMUX: p, PATH: bin })).toBe(p);
});

test('searches PATH when OVERVIEW_TMUX is unset', () => {
  const p = exe(join(bin, 'tmux'));
  expect(resolveTmux({ PATH: `${join(root, 'nope')}:${bin}` })).toBe(p);
});

test('falls through to PATH when OVERVIEW_TMUX is gone, is a folder, or is not executable', () => {
  const p = exe(join(bin, 'tmux'));
  expect(resolveTmux({ OVERVIEW_TMUX: join(pinned, 'tmux'), PATH: bin })).toBe(p);
  expect(resolveTmux({ OVERVIEW_TMUX: pinned, PATH: bin })).toBe(p);
  const plain = join(pinned, 'tmux'); writeFileSync(plain, 'x'); chmodSync(plain, 0o644);
  expect(resolveTmux({ OVERVIEW_TMUX: plain, PATH: bin })).toBe(p);
});

test('returns undefined when nothing is found', () => {
  expect(resolveTmux({ OVERVIEW_TMUX: join(pinned, 'tmux'), PATH: bin })).toBeUndefined();
  expect(resolveTmux({})).toBeUndefined();
});

test('picks up a tmux created after the first call', () => {
  const env = { PATH: bin };
  expect(resolveTmux(env)).toBeUndefined();
  const p = exe(join(bin, 'tmux'));
  expect(resolveTmux(env)).toBe(p);
});

test('claude: OVERVIEW_CLAUDE_FOUND wins while that file exists, else the PATH, else nothing', () => {
  const onPath = exe(join(bin, 'claude'));
  const recorded = exe(join(pinned, 'claude'));
  expect(resolveClaude({ OVERVIEW_CLAUDE_FOUND: recorded, PATH: bin })).toBe(recorded);
  expect(resolveClaude({ OVERVIEW_CLAUDE_FOUND: join(pinned, 'gone'), PATH: bin })).toBe(onPath);
  expect(resolveClaude({ PATH: join(root, 'nope') })).toBeUndefined();
});
