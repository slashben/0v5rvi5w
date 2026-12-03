import { describe, expect, test } from 'vitest';
import { JUMP_SCRIPT, NO_ANSWER, NOT_ALLOWED, type OsaResult } from './macdesktop.js';
import { bundleOf, makeMacJump } from './macjump.js';

const TERMINAL = '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal';
const GHOSTTY = '/Applications/Ghostty.app/Contents/MacOS/ghostty';
const CODE_HELPER = '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper';
const okOut = (stdout: string): OsaResult => ({ code: 0, stdout, stderr: '', timedOut: false });

interface Opts {
  entry?: any;
  /** pid → its parents, nearest first. */
  parents?: Record<number, number[]>;
  exes?: Record<number, string>; ttys?: Record<number, string>;
  windowPids?: number[]; show?: { ok: boolean; workspaceName?: string; workspacePath?: string }; showRejects?: boolean;
  tmux?: { name: string; clients: number[] };
  osa?: OsaResult | Error; openFails?: boolean; existing?: string[];
  /** Only an `open` whose first argument starts with this fails. */
  openFailsFor?: string;
}
function setup(o: Opts = {}) {
  const log: string[] = [];
  const osaCalls: Array<{ script: string; args: string[]; timeoutMs?: number }> = [];
  const hub: any = {
    windowForPid: (c: number[]) => (c.some(p => o.windowPids?.includes(p)) ? {} : undefined),
    show: async (c: number[]) => { log.push(`show ${c[0]}`); if (o.showRejects) throw new Error('gone'); return o.show ?? { ok: true, workspaceName: 'ws' }; },
  };
  const store: any = { entry: (k: string) => (k === 'k' ? (o.entry ?? { pid: 10, kind: 'interactive', cwd: '/w/proj' }) : undefined) };
  const base = (p?: string): string | undefined => p?.slice(p.lastIndexOf('/') + 1);
  const jump = makeMacJump({
    store, hub,
    ancestors: (p: number) => o.parents?.[p] ?? [],
    comm: (p: number) => base(o.exes?.[p]),
    exeOf: (p: number) => o.exes?.[p],
    ttyOf: (p: number) => o.ttys?.[p],
    ...(o.tmux ? { panes: { sessionForTty: (t: string) => (t === '/dev/ttys050' ? o.tmux : undefined) } } : {}),
    osa: async (script, args, opts) => {
      osaCalls.push({ script, args, timeoutMs: opts.timeoutMs }); log.push('osa');
      if (o.osa instanceof Error) throw o.osa;
      return o.osa ?? okOut('ok\n');
    },
    open: async args => { log.push(`open ${JSON.stringify(args)}`); if (o.openFails || (o.openFailsFor !== undefined && args[0].startsWith(o.openFailsFor))) throw new Error('nope'); },
    sleep: async ms => { log.push(`sleep ${ms}`); },
    exists: p => (o.existing ?? ['/w/proj', '/w/all.code-workspace']).includes(p),
  });
  return { jump, log, osaCalls };
}
/** A session (10) in a shell (9) under login (8) in Terminal (7). */
const inTerminal: Opts = { parents: { 10: [9, 8, 7, 1] }, exes: { 7: TERMINAL, 9: '/bin/zsh' }, ttys: { 10: '/dev/ttys003', 9: '/dev/ttys003', 8: '/dev/ttys003' } };
const inGhostty: Opts = { parents: { 10: [9, 7, 1] }, exes: { 7: GHOSTTY }, ttys: { 10: '/dev/ttys004' } };
const inVsCode: Opts = { parents: { 10: [9, 6, 5, 1] }, exes: { 6: CODE_HELPER, 5: '/Applications/Visual Studio Code.app/Contents/MacOS/Electron' }, windowPids: [9] };

describe('bundleOf', () => {
  test('the outermost .app of a path', () => {
    expect(bundleOf(CODE_HELPER)).toBe('/Applications/Visual Studio Code.app');
    expect(bundleOf(GHOSTTY)).toBe('/Applications/Ghostty.app');
    expect(bundleOf('/Users/u/Applications/My.app/Contents/MacOS/x')).toBe('/Users/u/Applications/My.app');
    for (const none of ['/bin/zsh', '/w/my.app', 'Ghostty.app/Contents/MacOS/ghostty', '/w/x.application/bin/y', undefined]) expect(bundleOf(none)).toBeUndefined();
  });
});

describe('jump on macOS', () => {
  test('unknown, background and detached tmux sessions answer as on Linux', async () => {
    expect(await setup().jump('nope')).toEqual({ ok: false, reason: 'session not found' });
    expect(await setup({ entry: { pid: 1, kind: 'bg', name: 'x', cwd: '/' } }).jump('k')).toEqual({ ok: false, reason: 'background session, use `claude attach x`' });
    expect(await setup({ entry: { pid: 1, kind: 'bg', sessionId: 's1', cwd: '/' } }).jump('k')).toEqual({ ok: false, reason: 'background session, use `claude attach s1`' });
    const detached = setup({ ...inTerminal, ttys: { 10: '/dev/ttys050' }, tmux: { name: '0v5-1', clients: [] } });
    expect(await detached.jump('k')).toEqual({ ok: false, reason: 'tmux session is detached; attach with `tmux attach -t 0v5-1`' });
    expect(detached.log).toEqual([]);
  });

  test('Terminal: the tab with the session tty is selected', async () => {
    const s = setup(inTerminal);
    expect(await s.jump('k')).toEqual({ ok: true });
    expect(s.osaCalls).toEqual([{ script: JUMP_SCRIPT, args: ['/dev/ttys003'], timeoutMs: 10_000 }]);
    expect(s.log).toEqual(['osa']);
  });
  test('Terminal: a session under a nested pty passes its own tty, then its parents', async () => {
    const s = setup({ ...inTerminal, ttys: { 10: '/dev/ttys009', 9: '/dev/ttys003', 8: '/dev/ttys003' } });
    await s.jump('k');
    expect(s.osaCalls[0].args).toEqual(['/dev/ttys009', '/dev/ttys003']);
  });
  test('Terminal: no such tab, no tty, a refused permission, no answer and other failures', async () => {
    expect(await setup({ ...inTerminal, osa: okOut('none\n') }).jump('k')).toEqual({ ok: false, reason: 'window not found' });
    const noTty = setup({ ...inTerminal, ttys: {} });
    expect(await noTty.jump('k')).toEqual({ ok: false, reason: 'window not found' });
    expect(noTty.log).toEqual([]);
    expect(await setup({ ...inTerminal, osa: { code: 1, stdout: '', stderr: 'x (-1743)', timedOut: false } }).jump('k')).toEqual({ ok: false, reason: NOT_ALLOWED });
    expect(await setup({ ...inTerminal, osa: { code: 1, stdout: '', stderr: '', timedOut: true } }).jump('k')).toEqual({ ok: false, reason: NO_ANSWER });
    expect(await setup({ ...inTerminal, osa: { code: 1, stdout: '', stderr: 'boom', timedOut: false } }).jump('k')).toEqual({ ok: false, reason: 'Terminal could not be raised' });
    expect(await setup({ ...inTerminal, osa: new Error('ENOENT') }).jump('k')).toEqual({ ok: false, reason: 'Terminal could not be raised' });
  });

  test('another app is brought to the front, without choosing a window', async () => {
    const s = setup(inGhostty);
    expect(await s.jump('k')).toEqual({ ok: true });
    expect(s.log).toEqual(['open ["-a","/Applications/Ghostty.app"]']);
    expect(await setup({ ...inGhostty, openFails: true }).jump('k')).toEqual({ ok: false, reason: 'the app could not be brought to the front' });
  });
  test('no app in the chain is not recognized', async () => {
    expect(await setup({ parents: { 10: [9, 1] }, exes: { 9: '/usr/sbin/sshd' } }).jump('k')).toEqual({ ok: false, reason: 'terminal not recognized' });
  });

  test('VS Code: the terminal is shown, then the window that has the workspace is opened', async () => {
    const s = setup({ ...inVsCode, show: { ok: true, workspaceName: 'proj', workspacePath: '/w/proj' } });
    expect(await s.jump('k')).toEqual({ ok: true });
    expect(s.log).toEqual(['show 10', 'open ["-a","/Applications/Visual Studio Code.app","/w/proj"]']);
  });
  test('review focus 5: a workspace path that is relative, missing or has a NUL is not passed on', async () => {
    for (const workspacePath of ['w/proj', '/w/gone', '/w/proj\0', '-n', undefined]) {
      const s = setup({ ...inVsCode, show: { ok: true, workspaceName: 'proj', workspacePath }, existing: ['/w/proj', '/w/proj\0', 'w/proj', '-n'] });
      expect(await s.jump('k')).toEqual({ ok: true });
      expect(s.log[1], String(workspacePath)).toBe('open ["-a","/Applications/Visual Studio Code.app"]');
    }
  });
  test('VS Code that does not answer, and VS Code that cannot be opened', async () => {
    expect(await setup({ ...inVsCode, show: { ok: false } }).jump('k')).toEqual({ ok: false, reason: 'VS Code did not respond' });
    expect(await setup({ ...inVsCode, showRejects: true }).jump('k')).toEqual({ ok: false, reason: 'VS Code did not respond' });
    expect(await setup({ ...inVsCode, openFails: true }).jump('k')).toEqual({ ok: false, reason: 'the app could not be brought to the front' });
    expect(await setup({ ...inVsCode, exes: {} }).jump('k')).toEqual({ ok: false, reason: 'window not found' });
  });
  test('VS Code without the extension connected is brought to the front like any app', async () => {
    const s = setup({ ...inVsCode, windowPids: [] });
    expect(await s.jump('k')).toEqual({ ok: true });
    expect(s.log).toEqual(['open ["-a","/Applications/Visual Studio Code.app"]']);
  });

  describe('inside tmux', () => {
    /** The session (10) is in a tmux pane; clients 20 (in Ghostty 27) and 30 (in Terminal 37) are attached. */
    const tmuxed = (clients: number[]): Opts => ({
      parents: { 10: [2, 1], 20: [21, 27, 1], 30: [31, 32, 37, 1] },
      exes: { 27: GHOSTTY, 37: TERMINAL },
      ttys: { 10: '/dev/ttys050', 20: '/dev/ttys004', 30: '/dev/ttys006', 31: '/dev/ttys006' },
      tmux: { name: '0v5-1', clients },
    });
    test('review focus 4: a Terminal tab wins over an app that can only be brought to the front, whatever the order', async () => {
      for (const clients of [[20, 30], [30, 20]]) {
        const s = setup(tmuxed(clients));
        expect(await s.jump('k')).toEqual({ ok: true });
        expect(s.osaCalls.map(c => c.args)).toEqual([['/dev/ttys006']]);
        expect(s.log).toEqual(['osa']);
      }
    });
    test('the tty is the client’s, not the pane’s', async () => {
      const s = setup(tmuxed([20]));
      expect(await s.jump('k')).toEqual({ ok: true });
      expect(s.log).toEqual(['open ["-a","/Applications/Ghostty.app"]']);
    });
    test('a VS Code client with the extension wins over a Terminal client', async () => {
      const o = tmuxed([30, 40]);
      const s = setup({ ...o, parents: { ...o.parents, 40: [41, 46, 1] }, exes: { ...o.exes, 46: CODE_HELPER }, windowPids: [41] });
      expect(await s.jump('k')).toEqual({ ok: true });
      expect(s.log).toEqual(['show 40', 'open ["-a","/Applications/Visual Studio Code.app"]']);
    });
  });
});

describe('jump to a Claude Desktop session', () => {
  const desktop = { pid: 10, kind: 'interactive', cwd: '/w/proj', entrypoint: 'claude-desktop', hostSessionId: 'local_ab-12' };

  test('raises the app, waits, then opens the session link', async () => {
    const { jump, log } = setup({ entry: desktop });
    expect(await jump('k')).toEqual({ ok: true });
    expect(log).toEqual([
      'open ["-b","com.anthropic.claudefordesktop"]', 'sleep 1000', 'open ["claude://code/continue?session=local_ab-12"]',
    ]);
  });

  test('without a Desktop id: raises the app only', async () => {
    const { jump, log } = setup({ entry: { ...desktop, hostSessionId: undefined } });
    expect(await jump('k')).toEqual({ ok: true });
    expect(log).toEqual(['open ["-b","com.anthropic.claudefordesktop"]']);
  });

  test('a failing link is still a successful jump', async () => {
    const { jump } = setup({ entry: desktop, openFailsFor: 'claude://' });
    expect(await jump('k')).toEqual({ ok: true });
  });

  test('the app cannot be raised: a reason, and no link', async () => {
    const { jump, log } = setup({ entry: desktop, openFails: true });
    expect(await jump('k')).toEqual({ ok: false, reason: 'Claude Desktop could not be brought to the front' });
    expect(log).toHaveLength(1);
  });

  test('does not look for a terminal or VS Code window', async () => {
    const { jump, log, osaCalls } = setup({ ...inTerminal, entry: desktop });
    expect(await jump('k')).toEqual({ ok: true });
    expect(osaCalls).toHaveLength(0);
    expect(log.some(l => l.startsWith('show'))).toBe(false);
  });
});
