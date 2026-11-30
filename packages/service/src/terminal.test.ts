import { expect, test } from 'vitest';
import { sessionFocused, terminalChains, tmuxSessionOf } from './terminal.js';

const parents: Record<number, number[]> = { 10: [9, 8], 4100: [4000, 3900], 4200: [4150] };
const ancestors = (pid: number) => parents[pid] ?? [];
const sessions: Record<string, { name: string; clients: number[] }> = {
  '/dev/pts/7': { name: 'workspace-alpha', clients: [4100, 4200] },
  '/dev/pts/8': { name: 'api-refactor', clients: [] },
};
const panes = { sessionForTty: (tty: string) => sessions[tty] };
const deps = (tty: string | undefined) => ({ ancestors, ttyOf: () => tty, panes });

test('terminalChains: outside tmux, the session pid and its ancestors', () => {
  expect(terminalChains(10, deps('/dev/pts/3'))).toEqual([[10, 9, 8]]);
  expect(terminalChains(10, deps(undefined))).toEqual([[10, 9, 8]]);
  expect(terminalChains(10, { ancestors })).toEqual([[10, 9, 8]]);
});

test('terminalChains: inside tmux, one chain per attached client', () => {
  expect(terminalChains(10, deps('/dev/pts/7'))).toEqual([[4100, 4000, 3900], [4200, 4150]]);
});

test('terminalChains: a detached tmux session has no chains', () => {
  expect(terminalChains(10, deps('/dev/pts/8'))).toEqual([]);
  expect(tmuxSessionOf(10, deps('/dev/pts/8'))).toEqual({ name: 'api-refactor', clients: [] });
  expect(tmuxSessionOf(10, deps('/dev/pts/3'))).toBeUndefined();
});

test('sessionFocused: the focused terminal pid in any chain counts', () => {
  expect(sessionFocused(10, 8, deps('/dev/pts/3'))).toBe(true);
  expect(sessionFocused(10, 4150, deps('/dev/pts/3'))).toBe(false);
  expect(sessionFocused(10, 4150, deps('/dev/pts/7'))).toBe(true);
  expect(sessionFocused(10, 3900, deps('/dev/pts/7'))).toBe(true);
  // inside tmux the claude process descends from the tmux server, not from the focused terminal
  expect(sessionFocused(10, 8, deps('/dev/pts/7'))).toBe(false);
  expect(sessionFocused(10, 8, deps('/dev/pts/8'))).toBe(false);
});
