import { describe, expect, it } from 'vitest';
import { makeJump } from './jump.js';
import type { Win, WindowRaiser } from './raiser.js';

const VS = 'com.microsoft.VSCode';
function setup(o: { entry?: any; chain?: number[]; comms?: Record<number, string>; hasWindow?: boolean;
  show?: { ok: boolean; workspaceName?: string }; showRejects?: boolean; wins?: Win[]; listError?: boolean;
  parents?: Record<number, number[]>; windowPids?: number[];
  tmux?: { name: string; clients: number[] } } = {}) {
  const log: string[] = [];
  const raiser: WindowRaiser = {
    async list() { log.push('list'); if (o.listError) throw new Error('boom'); return o.wins ?? []; },
    async activate(id) { log.push(`activate ${id}`); },
  };
  const calls: { windowForPid: number[][]; show: number[][] } = { windowForPid: [], show: [] };
  const hub: any = {
    windowForPid: (c: number[]) => {
      calls.windowForPid.push(c);
      return o.hasWindow || c.some(p => o.windowPids?.includes(p)) ? {} : undefined;
    },
    show: async (c: number[]) => { calls.show.push(c); log.push('show'); if (o.showRejects) throw new Error('gone'); return o.show ?? { ok: true, workspaceName: 'ws' }; },
  };
  const store: any = { entry: (k: string) => (k === 'k' ? (o.entry ?? { pid: 10, kind: 'interactive', cwd: '/a/proj' }) : undefined) };
  const jump = makeJump({
    store, hub, raiser,
    ancestors: (p: number) => o.parents?.[p] ?? o.chain ?? [],
    comm: (p: number) => o.comms?.[p],
    ...(o.tmux ? { ttyOf: () => '/dev/pts/7', panes: { sessionForTty: (t: string) => (t === '/dev/pts/7' ? o.tmux : undefined) } } : {}),
  });
  return { jump, log, calls };
}

describe('jump', () => {
  it('unknown key', async () => {
    expect(await setup().jump('nope')).toEqual({ ok: false, reason: 'session not found' });
  });
  it('background session', async () => {
    const { jump } = setup({ entry: { pid: 1, kind: 'bg', name: 'x', cwd: '/' } });
    expect(await jump('k')).toEqual({ ok: false, reason: 'background session, use `claude attach x`' });
  });
  it('background session without a name falls back to the session id', async () => {
    const { jump } = setup({ entry: { pid: 1, kind: 'bg', sessionId: 'sid-1', cwd: '/' } });
    expect(await jump('k')).toEqual({ ok: false, reason: 'background session, use `claude attach sid-1`' });
  });
  it('VS Code did not respond', async () => {
    const { jump } = setup({ hasWindow: true, show: { ok: false } });
    expect(await jump('k')).toEqual({ ok: false, reason: 'VS Code did not respond' });
  });
  it('VS Code show rejection is reported, not thrown', async () => {
    const { jump } = setup({ hasWindow: true, showRejects: true });
    expect(await jump('k')).toEqual({ ok: false, reason: 'VS Code did not respond' });
  });
  it('hub gets the session pid first, then its ancestors', async () => {
    const { jump, calls } = setup({ hasWindow: true, chain: [20, 30], wins: [{ id: 5, wmClass: VS, title: 'ws - Visual Studio Code' }] });
    await jump('k');
    expect(calls.windowForPid).toEqual([[10, 20, 30]]);
    expect(calls.show).toEqual([[10, 20, 30]]);
  });
  it('gnome-terminal with cwd / is window not found without raising', async () => {
    const { jump, log } = setup({ entry: { pid: 10, kind: 'interactive', cwd: '/' }, chain: [20], comms: { 20: 'gnome-terminal-' },
      wins: [{ id: 9, wmClass: 'Gnome-terminal', title: 'x: /' }] });
    expect(await jump('k')).toEqual({ ok: false, reason: 'window not found' });
    expect(log).toEqual([]);
  });
  it('VS Code path calls show before activate', async () => {
    const { jump, log } = setup({ hasWindow: true, wins: [{ id: 5, wmClass: VS, title: 'ws - Visual Studio Code' }] });
    expect(await jump('k')).toEqual({ ok: true });
    expect(log).toEqual(['show', 'list', 'activate 5']);
  });
  it('a VS Code window with no folder open says so', async () => {
    const { jump } = setup({ hasWindow: true, show: { ok: true, workspaceName: '' },
      wins: [{ id: 5, wmClass: VS, title: ' - Visual Studio Code' }] });
    expect(await jump('k')).toEqual({ ok: false, reason: 'this VS Code window has no folder open, so it cannot be found; open a folder in it' });
  });
  it('gnome-terminal path raises without calling show', async () => {
    const { jump, log } = setup({ chain: [20], comms: { 20: 'gnome-terminal-' },
      wins: [{ id: 9, wmClass: 'Gnome-terminal', title: 'x: /a/proj' }] });
    expect(await jump('k')).toEqual({ ok: true });
    expect(log).toEqual(['list', 'activate 9']);
  });
  it('window not found and ambiguous', async () => {
    const t = { chain: [20], comms: { 20: 'gnome-terminal-' } };
    expect(await setup(t).jump('k')).toEqual({ ok: false, reason: 'window not found' });
    const two = [{ id: 1, wmClass: 'Gnome-terminal', title: 'proj' }, { id: 2, wmClass: 'Gnome-terminal', title: 'proj' }];
    expect(await setup({ ...t, wins: two }).jump('k')).toEqual({ ok: false, reason: 'ambiguous window' });
  });
  it('code in chain without extension', async () => {
    const { jump } = setup({ chain: [20], comms: { 20: 'code' } });
    expect(await jump('k')).toEqual({ ok: false, reason: 'VS Code extension not connected' });
  });
  it('terminal not recognized', async () => {
    const { jump } = setup({ chain: [20], comms: { 20: 'bash' } });
    expect(await jump('k')).toEqual({ ok: false, reason: 'terminal not recognized' });
  });
  it('raiser errors map to unavailable', async () => {
    const { jump } = setup({ chain: [20], comms: { 20: 'gnome-terminal-' }, listError: true });
    expect(await jump('k')).toEqual({ ok: false, reason: 'window raising unavailable (is Window Calls enabled?)' });
  });

  describe('inside tmux', () => {
    const parents = { 10: [900], 4100: [4000, 3900], 4200: [4150, 4140] };
    it('a client whose chain holds a VS Code terminal: show gets that chain and the jump succeeds', async () => {
      const { jump, calls, log } = setup({ parents, windowPids: [4140], tmux: { name: 'workspace-alpha', clients: [4100, 4200] },
        wins: [{ id: 5, wmClass: VS, title: 'ws - Visual Studio Code' }] });
      expect(await jump('k')).toEqual({ ok: true });
      expect(calls.windowForPid).toEqual([[4100, 4000, 3900], [4200, 4150, 4140]]);
      expect(calls.show).toEqual([[4200, 4150, 4140]]);
      expect(log).toEqual(['show', 'list', 'activate 5']);
    });
    it('a client with a gnome-terminal ancestor takes the terminal path', async () => {
      const { jump, calls, log } = setup({ parents, comms: { 3900: 'gnome-terminal-', 900: 'tmux: server' },
        tmux: { name: 'workspace-alpha', clients: [4100] }, wins: [{ id: 9, wmClass: 'Gnome-terminal', title: 'x: /a/proj' }] });
      expect(await jump('k')).toEqual({ ok: true });
      expect(calls.show).toEqual([]);
      expect(log).toEqual(['list', 'activate 9']);
    });
    it('a terminal titled with the tmux session name is found even when the title lacks the folder', async () => {
      const { jump, log } = setup({ parents, comms: { 3900: 'gnome-terminal-' }, tmux: { name: '0v5-77', clients: [4100] },
        wins: [{ id: 3, wmClass: 'gnome-terminal-server', title: 'Terminal' }, { id: 9, wmClass: 'gnome-terminal-server', title: '✳ x [0v5-77]' }] });
      expect(await jump('k')).toEqual({ ok: true });
      expect(log).toEqual(['list', 'activate 9']);
    });
    it('two sessions in one folder: the tmux session name picks the window', async () => {
      const { jump, log } = setup({ parents, comms: { 3900: 'gnome-terminal-' }, tmux: { name: '0v5-77', clients: [4100] },
        wins: [{ id: 8, wmClass: 'gnome-terminal-server', title: 'a · proj [0v5-76]' }, { id: 9, wmClass: 'gnome-terminal-server', title: 'b · proj [0v5-77]' }] });
      expect(await jump('k')).toEqual({ ok: true });
      expect(log).toEqual(['list', 'activate 9']);
    });
    it('the first matching client wins', async () => {
      const { jump, calls } = setup({ parents, windowPids: [4140], comms: { 3900: 'gnome-terminal-' },
        tmux: { name: 'workspace-alpha', clients: [4100, 4200] }, wins: [{ id: 9, wmClass: 'Gnome-terminal', title: 'x: /a/proj' }] });
      expect(await jump('k')).toEqual({ ok: true });
      expect(calls.show).toEqual([]);
    });
    it('a detached session says how to attach', async () => {
      const { jump, log, calls } = setup({ parents, tmux: { name: 'api-refactor', clients: [] } });
      expect(await jump('k')).toEqual({ ok: false, reason: 'tmux session is detached; attach with `tmux attach -t api-refactor`' });
      expect(log).toEqual([]);
      expect(calls.windowForPid).toEqual([]);
    });
    it('clients in unknown terminals keep the existing reasons', async () => {
      expect(await setup({ parents, comms: { 3900: 'bash' }, tmux: { name: 'a', clients: [4100] } }).jump('k'))
        .toEqual({ ok: false, reason: 'terminal not recognized' });
      expect(await setup({ parents, comms: { 4140: 'code' }, tmux: { name: 'a', clients: [4100, 4200] } }).jump('k'))
        .toEqual({ ok: false, reason: 'VS Code extension not connected' });
    });
    it('the session process chain itself is not used inside tmux', async () => {
      const { jump } = setup({ parents, comms: { 900: 'gnome-terminal-' }, tmux: { name: 'a', clients: [4100] } });
      expect(await jump('k')).toEqual({ ok: false, reason: 'terminal not recognized' });
    });
  });
});
