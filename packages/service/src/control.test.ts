import { expect, test } from 'vitest';
import { Control, vscodeTypist } from './control.js';
import type { RegistryEntry } from './registry.js';

const clear = () => true;
const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
  pid: 11, sessionId: 's-11', cwd: '/w/alpha', kind: 'interactive', status: 'idle',
  statusUpdatedAt: 1, configDir: '/c', ...over,
});

function make(opts: { pane?: string; win?: boolean; entries?: RegistryEntry[] }) {
  const entries = opts.entries ?? [entry()];
  return new Control({
    store: { entry: (k: string) => entries.find(e => String(e.pid) === k) } as any,
    panes: { paneForTty: (t: string) => (t === '/dev/pts/7' ? opts.pane : undefined) } as any,
    tmuxPath: () => '/bin/tmux',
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

test('typistFor: tmux, vscode, none and unknown are handled', async () => {
  expect(make({ pane: '%1' }).typistFor('11')).toBeDefined();
  expect(make({ win: true }).typistFor('11')).toBeDefined();
  expect(make({}).typistFor('11')).toBeUndefined();
  expect(make({}).typistFor('missing')).toBeUndefined();
});

test('the tmux typist is bound to the session tty: a pane that changed is refused', async () => {
  const c = new Control({
    store: { entry: () => entry() } as any,
    panes: { paneForTty: () => '%1' } as any,
    tmuxPath: () => '/bin/tmux', hub: {} as any, ancestors: () => [], ttyOf: () => '/dev/pts/7',
    run: async () => ({ stdout: '/dev/pts/8 0' }),
  });
  expect(await c.typistFor('11')!.interrupt()).toEqual({ ok: false, reason: 'tmux pane changed, try again' });
});

function fakeHub(result = true) {
  const sent: Array<[number[], string]> = [];
  return { sent, hub: { type: async (pids: number[], t: string) => { sent.push([pids, t]); return result; } } as any };
}

test('vscode prompt sends a bracketed paste, then carriage return', async () => {
  const { sent, hub } = fakeHub();
  const waits: number[] = [];
  const r = await vscodeTypist(hub, [5, 2], async ms => { waits.push(ms); }).prompt('h\x1b[201~i\n', clear);
  expect(r).toEqual({ ok: true });
  expect(sent).toEqual([[[5, 2], '\x1b[200~h[201~i\x1b[201~'], [[5, 2], '\r']]);
  expect(waits).toEqual([150]);
});

test('F5: vscode prompt does not send carriage return when the session started waiting', async () => {
  const { sent, hub } = fakeHub();
  const order: string[] = [];
  const r = await vscodeTypist(hub, [5], async () => { order.push('sleep'); })
    .prompt('hi', () => { order.push(`check after ${sent.length}`); return false; });
  expect(r).toEqual({ ok: false, reason: 'session started waiting; the text was typed but not submitted — clear it in the terminal' });
  expect(sent).toEqual([[[5], '\x1b[200~hi\x1b[201~']]);
  expect(order).toEqual(['sleep', 'check after 1']);
  const ok = fakeHub();
  expect(await vscodeTypist(ok.hub, [5], async () => {}).prompt('hi', () => true)).toEqual({ ok: true });
  expect(ok.sent.at(-1)).toEqual([[5], '\r']);
});

test('vscode interrupt sends ESC', async () => {
  const { sent, hub } = fakeHub();
  expect(await vscodeTypist(hub, [5]).interrupt()).toEqual({ ok: true });
  expect(sent).toEqual([[[5], '\x1b']]);
});

test('a false from the hub gives "VS Code did not respond"', async () => {
  const { sent, hub } = fakeHub(false);
  const t = vscodeTypist(hub, [5], async () => {});
  expect(await t.prompt('x', clear)).toEqual({ ok: false, reason: 'VS Code did not respond' });
  expect(sent).toHaveLength(1);
  expect(await t.interrupt()).toEqual({ ok: false, reason: 'VS Code did not respond' });
});

test('typistFor vscode uses the pid and its ancestors', async () => {
  const seen: number[][] = [];
  const c = new Control({
    store: { entry: () => entry() } as any, panes: { paneForTty: () => undefined } as any, tmuxPath: () => '/bin/tmux',
    hub: { windowForPid: () => ({}), type: async (p: number[]) => { seen.push(p); return true; } } as any,
    ancestors: () => [5, 2], ttyOf: () => '/dev/pts/7',
  });
  await c.typistFor('11')!.interrupt();
  expect(seen).toEqual([[11, 5, 2]]);
});

test('vscode clearInput sends Ctrl+C', async () => {
  const { sent, hub } = fakeHub();
  expect(await vscodeTypist(hub, [5]).clearInput()).toEqual({ ok: true });
  expect(sent).toEqual([[[5], '\x03']]);
});

test('vscode clearInput: a false from the hub gives "VS Code did not respond"', async () => {
  const { hub } = fakeHub(false);
  expect(await vscodeTypist(hub, [5]).clearInput()).toEqual({ ok: false, reason: 'VS Code did not respond' });
});

test('typistFor returns undefined when tmux has gone since the last refresh', () => {
  const c = new Control({
    store: { entry: () => entry() } as any, panes: { paneForTty: () => '%1' } as any,
    tmuxPath: () => undefined, hub: { windowForPid: () => undefined } as any, ancestors: () => [], ttyOf: () => '/dev/pts/7',
  });
  expect(c.typistFor('11')).toBeUndefined();
});

test('typistFor types with the tmux resolved at call time', async () => {
  let tmux = '/a/tmux';
  const used: string[] = [];
  const c = new Control({
    store: { entry: () => entry() } as any, panes: { paneForTty: () => '%1' } as any,
    tmuxPath: () => tmux, hub: {} as any, ancestors: () => [], ttyOf: () => '/dev/pts/7',
    run: async cmd => { used.push(cmd); return { stdout: '/dev/pts/7 0' }; },
  });
  await c.typistFor('11')!.interrupt();
  tmux = '/b/tmux';
  await c.typistFor('11')!.interrupt();
  expect(new Set(used.slice(0, used.length / 2))).toEqual(new Set(['/a/tmux']));
  expect(used.at(-1)).toBe('/b/tmux');
});

function hinted(opts: { tmux?: string; pane?: string; win?: boolean; comm?: Record<number, string> }) {
  return new Control({
    store: { entry: () => entry() } as any,
    panes: { paneForTty: () => opts.pane } as any,
    tmuxPath: () => opts.tmux,
    hub: { windowForPid: () => (opts.win ? { name: 'w' } : undefined) } as any,
    ancestors: () => [5, 2], ttyOf: () => '/dev/pts/7',
    comm: pid => (opts.comm ?? { 5: 'bash', 2: 'gnome-terminal-' })[pid],
  });
}

test('hintOf is tmux-missing for a plain-terminal session when tmux is not found', () => {
  expect(hinted({}).hintOf(entry())).toBe('tmux-missing');
});

test('hintOf is undefined when tmux is found, for a bg session, under VS Code, and when the session has a route', () => {
  expect(hinted({ tmux: '/usr/bin/tmux' }).hintOf(entry())).toBeUndefined();
  expect(hinted({}).hintOf(entry({ kind: 'bg' }))).toBeUndefined();
  expect(hinted({ comm: { 5: 'bash', 2: 'code' } }).hintOf(entry())).toBeUndefined();
  expect(hinted({ win: true }).hintOf(entry())).toBeUndefined();
});

const msg = { messagingSocketPath: '/tmp/cc-socks/11.sock', peerProtocol: 1, hasPeerKey: true } as const;

test('message route: after tmux and vscode, never for bg, needs protocol 1 and a key', () => {
  expect(make({}).routeOf(entry(msg))).toBe('message');
  expect(make({ pane: '%1' }).routeOf(entry(msg))).toBe('tmux');
  expect(make({ win: true }).routeOf(entry(msg))).toBe('vscode');
  expect(make({}).routeOf(entry({ ...msg, kind: 'bg' }))).toBe('none');
  expect(make({}).routeOf(entry({ ...msg, peerProtocol: 2 }))).toBe('none');
  expect(make({}).routeOf(entry({ ...msg, hasPeerKey: false }))).toBe('none');
});

test('message typist: sends through the sender, holds back when no longer clear, refuses interrupt', async () => {
  const sent: [number, string][] = [];
  const e = entry(msg);
  const c = new Control({
    store: { entry: () => e } as any, panes: { paneForTty: () => undefined } as any, tmuxPath: () => '/bin/tmux',
    hub: { windowForPid: () => undefined } as any, ancestors: () => [5, 2], ttyOf: () => undefined,
    send: async (to, text) => { sent.push([to.pid, text]); return { ok: true }; },
  });
  const t = c.typistFor('11')!;
  expect(await t.prompt('hello', () => true)).toEqual({ ok: true });
  expect(sent).toEqual([[11, 'hello']]);
  expect((await t.prompt('again', () => false)).ok).toBe(false);
  expect(sent).toHaveLength(1);
  expect(await t.interrupt()).toEqual({ ok: false, reason: 'not available for a message route' });
  expect(await t.clearInput()).toEqual({ ok: false, reason: 'not available for a message route' });
});

test('tmux hint: kept for a plain-terminal message route, not for a Desktop session', () => {
  const c = new Control({
    store: { entry: () => undefined } as any, panes: { paneForTty: () => undefined } as any, tmuxPath: () => undefined,
    hub: { windowForPid: () => undefined } as any, ancestors: () => [5, 2], ttyOf: () => undefined, comm: () => 'zsh',
  });
  expect(c.hintOf(entry(msg))).toBe('tmux-missing');
  expect(c.hintOf(entry({ ...msg, entrypoint: 'claude-desktop' }))).toBeUndefined();
  expect(c.hintOf(entry({ entrypoint: 'claude-desktop' }))).toBeUndefined();
});

test('wrapper hint: a plain-terminal session on the message route with tmux installed; not Desktop, not VS Code, not other routes', () => {
  expect(make({}).hintOf(entry(msg))).toBe('use-wrapper');
  expect(make({}).hintOf(entry({ ...msg, entrypoint: 'claude-desktop' }))).toBeUndefined();
  expect(make({ pane: '%1' }).hintOf(entry(msg))).toBeUndefined();
  expect(make({}).hintOf(entry())).toBeUndefined();
});
