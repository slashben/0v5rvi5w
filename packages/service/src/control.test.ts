import { expect, test } from 'vitest';
import { Control } from './control.js';
import type { RegistryEntry } from './registry.js';

const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
  pid: 11, sessionId: 's-11', cwd: '/w/alpha', kind: 'interactive', status: 'idle',
  statusUpdatedAt: 1, configDir: '/c', ...over,
});

function make(opts: { pane?: string; win?: boolean; entries?: RegistryEntry[] }) {
  const entries = opts.entries ?? [entry()];
  return new Control({
    store: { entry: (k: string) => entries.find(e => String(e.pid) === k) } as any,
    panes: { paneForTty: (t: string) => (t === '/dev/pts/7' ? opts.pane : undefined) } as any,
    tmuxPath: '/bin/tmux',
    hub: { windowForPid: (pids: number[]) => (opts.win && pids.includes(5) ? { name: 'w' } : undefined) } as any,
    ancestors: () => [5, 2],
    ttyOf: () => '/dev/pts/7',
  });
}

test('routes: tmux, vscode, tmux wins, none, bg is none', () => {
  expect(make({ pane: '%1' }).routeOf(entry())).toBe('tmux');
  expect(make({ win: true }).routeOf(entry())).toBe('vscode');
  expect(make({ pane: '%1', win: true }).routeOf(entry())).toBe('tmux');
  expect(make({}).routeOf(entry())).toBe('none');
  expect(make({ pane: '%1', win: true }).routeOf(entry({ kind: 'bg' }))).toBe('none');
});

test('typistFor: tmux, vscode placeholder, none and unknown are handled', async () => {
  expect(make({ pane: '%1' }).typistFor('11')).toBeDefined();
  const v = make({ win: true }).typistFor('11')!;
  expect(await v.prompt('x')).toEqual({ ok: false, reason: 'VS Code typing not available' });
  expect(await v.interrupt()).toEqual({ ok: false, reason: 'VS Code typing not available' });
  expect(make({}).typistFor('11')).toBeUndefined();
  expect(make({}).typistFor('missing')).toBeUndefined();
});
