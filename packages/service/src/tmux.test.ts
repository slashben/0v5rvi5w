import { afterEach, beforeEach, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanPrompt, execRun, TmuxPanes, tmuxTypist, type Run } from './tmux.js';

const clear = () => true;
let calls: [string, string[], string | undefined][];
let fail: boolean;
let display: string;
const run: Run = async (cmd, args, input) => {
  calls.push([cmd, args, input]);
  if (fail) throw new Error('boom');
  return { stdout: args[0] === 'display-message' ? display : '' };
};
beforeEach(() => { calls = []; fail = false; display = '/dev/pts/7 0'; });
const DISPLAY = (p: string) => ['/bin/tmux', ['display-message', '-p', '-t', p, '#{pane_tty} #{pane_in_mode}'], undefined];

test('cleanPrompt strips ESC and the paste-end marker', () => {
  expect(cleanPrompt('a\x1b[201~b\r\nc\n\n')).toBe('a[201~b\nc');
});

test('prompt pastes bracketed then presses Enter, with a per-call buffer', async () => {
  const r = await tmuxTypist('/bin/tmux', '%3', run, async () => {}, '/dev/pts/7').prompt('hi\nthere', clear);
  expect(r).toEqual({ ok: true });
  const buf = (calls[1][1] as string[])[2];
  expect(buf).toMatch(/^0v5rvi5w-[0-9a-f]+$/);
  expect(calls).toEqual([
    DISPLAY('%3'),
    ['/bin/tmux', ['load-buffer', '-b', buf, '-'], 'hi\nthere'],
    ['/bin/tmux', ['paste-buffer', '-p', '-d', '-b', buf, '-t', '%3'], undefined],
    ['/bin/tmux', ['send-keys', '-t', '%3', 'Enter'], undefined],
  ]);
});

test('F5: Enter is not sent when the session started waiting during the paste', async () => {
  const order: string[] = [];
  const r: Run = async (c, args, input) => { order.push(args[0]); return run(c, args, input); };
  const stillClear = () => { order.push('check'); return false; };
  const res = await tmuxTypist('/bin/tmux', '%3', r, async () => { order.push('sleep'); }, '/dev/pts/7').prompt('hi', stillClear);
  expect(res).toEqual({ ok: false, reason: 'session started waiting; the text was typed but not submitted — clear it in the terminal' });
  expect(order).toEqual(['display-message', 'load-buffer', 'paste-buffer', 'sleep', 'check']);
  expect(calls.some(c => c[1][0] === 'send-keys')).toBe(false);
});

test('F5: Enter is sent when the session is still clear', async () => {
  const res = await tmuxTypist('/bin/tmux', '%3', run, async () => {}, '/dev/pts/7').prompt('hi', () => true);
  expect(res).toEqual({ ok: true });
  expect(calls.at(-1)).toEqual(['/bin/tmux', ['send-keys', '-t', '%3', 'Enter'], undefined]);
});

test('concurrent prompts to two panes each paste their own buffer', async () => {
  const loaded = new Map<string, string>();
  const pasted: [string, string][] = [];
  const tick = () => new Promise(r => setTimeout(r, Math.random() * 5));
  const r: Run = async (_c, args, input) => {
    await tick();
    if (args[0] === 'load-buffer') loaded.set(args[2], input!);
    if (args[0] === 'paste-buffer') pasted.push([args[args.indexOf('-t') + 1], loaded.get(args[args.indexOf('-b') + 1])!]);
    return { stdout: args[0] === 'display-message' ? '/dev/pts/7 0' : '' };
  };
  await Promise.all([
    tmuxTypist('t', '%1', r, async () => {}).prompt('for one', clear),
    tmuxTypist('t', '%2', r, async () => {}).prompt('for two', clear),
  ]);
  expect(pasted.sort()).toEqual([['%1', 'for one'], ['%2', 'for two']]);
});

test('a changed pane tty refuses to type; a matching one proceeds', async () => {
  display = '/dev/pts/9 0';
  const t = tmuxTypist('/bin/tmux', '%3', run, async () => {}, '/dev/pts/7');
  const changed = { ok: false, reason: 'tmux pane changed, try again' };
  expect(await t.prompt('x', clear)).toEqual(changed);
  expect(await t.interrupt()).toEqual(changed);
  expect(calls.every(c => c[1][0] === 'display-message')).toBe(true);
  display = '/dev/pts/7 0';
  expect(await t.interrupt()).toEqual({ ok: true });
});

test('a pane in copy mode is taken out of it first', async () => {
  display = '/dev/pts/7 1';
  await tmuxTypist('/bin/tmux', '%3', run, async () => {}, '/dev/pts/7').interrupt();
  expect(calls).toEqual([
    DISPLAY('%3'),
    ['/bin/tmux', ['copy-mode', '-q', '-t', '%3'], undefined],
    ['/bin/tmux', ['send-keys', '-t', '%3', 'Escape'], undefined],
  ]);
  calls = [];
  await tmuxTypist('/bin/tmux', '%3', run, async () => {}).prompt('x', clear);
  expect(calls[1][1][0]).toBe('copy-mode');
  expect(calls[2][1][0]).toBe('load-buffer');
});

test('interrupt sends Escape', async () => {
  expect(await tmuxTypist('/bin/tmux', '%3', run).interrupt()).toEqual({ ok: true });
  expect(calls).toEqual([DISPLAY('%3'), ['/bin/tmux', ['send-keys', '-t', '%3', 'Escape'], undefined]]);
});

test('a failing tmux command gives a reason', async () => {
  fail = true;
  const t = tmuxTypist('/bin/tmux', '%3', run, async () => {});
  expect(await t.prompt('x', clear)).toEqual({ ok: false, reason: 'tmux command failed' });
  expect(await t.interrupt()).toEqual({ ok: false, reason: 'tmux command failed' });
});

const listing = (panes: string, clients: string | Error): Run => async (_c, args) => {
  if (args[0] === 'list-panes') return { stdout: panes };
  if (args[0] === 'list-clients') { if (clients instanceof Error) throw clients; return { stdout: clients }; }
  throw new Error(`unexpected ${args[0]}`);
};

test('panes: learns each pane\'s tmux session and the clients attached to it', async () => {
  const seen: string[][] = [];
  const base = listing('/dev/pts/7\t%3\twork space\n/dev/pts/9\t%4\tapi-refactor\n/dev/pts/10\t%5\twork space\n',
    '4100\twork space\n4200\twork space\n4300\tother\n');
  const panes = new TmuxPanes(() => '/bin/tmux', async (c, args, i) => { seen.push(args); return base(c, args, i); });
  await panes.refresh();
  expect(seen).toEqual([
    ['list-panes', '-a', '-F', '#{pane_tty}\t#{pane_id}\t#{session_name}'],
    ['list-clients', '-F', '#{client_pid}\t#{session_name}'],
  ]);
  expect(panes.paneForTty('/dev/pts/7')).toBe('%3');
  expect(panes.sessionForTty('/dev/pts/7')).toEqual({ name: 'work space', clients: [4100, 4200] });
  expect(panes.sessionForTty('/dev/pts/10')).toEqual({ name: 'work space', clients: [4100, 4200] });
  expect(panes.sessionForTty('/dev/pts/9')).toEqual({ name: 'api-refactor', clients: [] });
  expect(panes.sessionForTty('/dev/pts/1')).toBeUndefined();
});

test('panes: a failing list-clients gives no clients but keeps the panes', async () => {
  const panes = new TmuxPanes(() => '/bin/tmux', listing('/dev/pts/7\t%3\tworkspace-alpha\n', new Error('no clients')));
  await panes.refresh();
  expect(panes.paneForTty('/dev/pts/7')).toBe('%3');
  expect(panes.sessionForTty('/dev/pts/7')).toEqual({ name: 'workspace-alpha', clients: [] });
});

test('panes: parses list output; missing tmux gives an empty map', async () => {
  const panes = new TmuxPanes(() => '/bin/tmux', listing('/dev/pts/7\t%3\ta\n/dev/pts/9\t%4\tb\n', ''));
  await panes.refresh();
  expect(panes.paneForTty('/dev/pts/9')).toBe('%4');
  expect(panes.paneForTty('/dev/pts/1')).toBeUndefined();
  const gone = new TmuxPanes(() => '/bin/tmux', async () => { throw new Error('ENOENT'); });
  await gone.refresh();
  expect(gone.paneForTty('/dev/pts/9')).toBeUndefined();
  expect(gone.sessionForTty('/dev/pts/9')).toBeUndefined();
  await panes.refresh();
  expect(panes.paneForTty('/dev/pts/9')).toBe('%4');
});

const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();
// A socket of its own for every test: `kill-server` returns before the server is gone, and a new
// server started on the same socket in that moment fails with "server exited unexpectedly".
let sock: string;
beforeEach(() => { sock = `ovtest-${Math.random().toString(36).slice(2)}`; });
let tdir: string;
afterEach(() => {
  try { execFileSync('tmux', ['-L', sock, 'kill-server'], { stdio: 'ignore' }); } catch { /* not started */ }
  if (tdir) rmSync(tdir, { recursive: true, force: true });
});

test.skipIf(!hasTmux)('real tmux: typed text reaches the pane', async () => {
  tdir = mkdtempSync(join(tmpdir(), 'tmux-'));
  const out = join(tdir, 'out.txt');
  execFileSync('tmux', ['-L', sock, 'new-session', '-d', '-s', 't', `cat > ${out}`]);
  const bound: Run = (cmd, args, input) => execRun(cmd, ['-L', sock, ...args], input);
  const pane = execFileSync('tmux', ['-L', sock, 'list-panes', '-a', '-F', '#{pane_id}']).toString().trim();
  const typist = tmuxTypist('tmux', pane, bound);
  expect(await typist.prompt('hello\nworld', clear)).toEqual({ ok: true });
  await new Promise(r => setTimeout(r, 400));
  expect(readFileSync(out, 'utf8')).toBe('hello\nworld\n');
});

test.skipIf(!hasTmux)('real tmux: a pane in copy mode still receives the prompt; wrong tty is refused', async () => {
  tdir = mkdtempSync(join(tmpdir(), 'tmux-'));
  const out = join(tdir, 'out.txt');
  execFileSync('tmux', ['-L', sock, 'new-session', '-d', '-s', 't', `cat > ${out}`]);
  const bound: Run = (cmd, args, input) => execRun(cmd, ['-L', sock, ...args], input);
  const [pane, tty] = execFileSync('tmux', ['-L', sock, 'list-panes', '-a', '-F', '#{pane_id} #{pane_tty}']).toString().trim().split(' ');
  execFileSync('tmux', ['-L', sock, 'copy-mode', '-t', pane]);
  expect(await tmuxTypist('tmux', pane, bound, undefined, '/dev/pts/99999').prompt('nope', clear))
    .toEqual({ ok: false, reason: 'tmux pane changed, try again' });
  expect(await tmuxTypist('tmux', pane, bound, undefined, tty).prompt('copy', clear)).toEqual({ ok: true });
  await new Promise(r => setTimeout(r, 400));
  expect(readFileSync(out, 'utf8')).toBe('copy\n');
});

test.skipIf(!hasTmux)('real tmux: a detached private server has the pane\'s session and no clients', async () => {
  execFileSync('tmux', ['-L', sock, 'new-session', '-d', '-s', 'workspace-alpha', 'sleep 30']);
  const bound: Run = (cmd, args, input) => execRun(cmd, ['-L', sock, ...args], input);
  const [pane, tty] = execFileSync('tmux', ['-L', sock, 'list-panes', '-a', '-F', '#{pane_id} #{pane_tty}']).toString().trim().split(' ');
  const panes = new TmuxPanes(() => 'tmux', bound);
  await panes.refresh();
  expect(panes.paneForTty(tty)).toBe(pane);
  expect(panes.sessionForTty(tty)).toEqual({ name: 'workspace-alpha', clients: [] });
});

test('clearInput sends C-c after the pane check', async () => {
  expect(await tmuxTypist('/bin/tmux', '%3', run, async () => {}, '/dev/pts/7').clearInput()).toEqual({ ok: true });
  expect(calls).toEqual([DISPLAY('%3'), ['/bin/tmux', ['send-keys', '-t', '%3', 'C-c'], undefined]]);
});

test('clearInput refuses a changed pane tty and reports a failing tmux', async () => {
  display = '/dev/pts/9 0';
  expect(await tmuxTypist('/bin/tmux', '%3', run, async () => {}, '/dev/pts/7').clearInput())
    .toEqual({ ok: false, reason: 'tmux pane changed, try again' });
  expect(calls).toEqual([DISPLAY('%3')]);
  fail = true;
  expect(await tmuxTypist('/bin/tmux', '%3', run).clearInput()).toEqual({ ok: false, reason: 'tmux command failed' });
});

test('panes: refresh with no tmux clears panes and runs nothing', async () => {
  let tmux: string | undefined = '/bin/tmux';
  const calls: string[] = [];
  const base = listing('/dev/pts/7\t%3\ta\n', '');
  const panes = new TmuxPanes(() => tmux, async (c, args, i) => { calls.push(c); return base(c, args, i); });
  await panes.refresh();
  expect(panes.paneForTty('/dev/pts/7')).toBe('%3');
  tmux = undefined; calls.length = 0;
  await panes.refresh();
  expect(calls).toEqual([]);
  expect(panes.paneForTty('/dev/pts/7')).toBeUndefined();
  expect(panes.sessionForTty('/dev/pts/7')).toBeUndefined();
});

test('panes: refresh resolves tmux each time', async () => {
  const paths = ['/a/tmux', '/b/tmux'];
  const used: string[] = [];
  const base = listing('', '');
  const panes = new TmuxPanes(() => paths.shift(), async (c, args, i) => { if (args[0] === 'list-panes') used.push(c); return base(c, args, i); });
  await panes.refresh();
  await panes.refresh();
  expect(used).toEqual(['/a/tmux', '/b/tmux']);
});

test.skipIf(!hasTmux)('real tmux: interrupt delivers Escape to the pane', async () => {
  tdir = mkdtempSync(join(tmpdir(), 'tmux-'));
  const out = join(tdir, 'out.bin');
  // raw mode, so the byte reaches the file without waiting for a newline
  execFileSync('tmux', ['-L', sock, 'new-session', '-d', '-s', 't', `stty raw -echo; cat > ${out}`]);
  const bound: Run = (cmd, args, input) => execRun(cmd, ['-L', sock, ...args], input);
  const pane = execFileSync('tmux', ['-L', sock, 'list-panes', '-a', '-F', '#{pane_id}']).toString().trim();
  await new Promise(r => setTimeout(r, 300));
  expect(await tmuxTypist('tmux', pane, bound).interrupt()).toEqual({ ok: true });
  await new Promise(r => setTimeout(r, 400));
  expect([...readFileSync(out)]).toEqual([0x1b]);
});
