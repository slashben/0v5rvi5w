import { afterEach, beforeEach, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanPrompt, execRun, TmuxPanes, tmuxTypist, type Run } from './tmux.js';

let calls: [string, string[], string | undefined][];
let fail: boolean;
const run: Run = async (cmd, args, input) => {
  calls.push([cmd, args, input]);
  if (fail) throw new Error('boom');
  return { stdout: '' };
};
beforeEach(() => { calls = []; fail = false; });

test('cleanPrompt strips ESC and the paste-end marker', () => {
  expect(cleanPrompt('a\x1b[201~b\r\nc\n\n')).toBe('a[201~b\nc');
});

test('prompt pastes bracketed then presses Enter', async () => {
  const r = await tmuxTypist('/bin/tmux', '%3', run, async () => {}).prompt('hi\nthere');
  expect(r).toEqual({ ok: true });
  expect(calls).toEqual([
    ['/bin/tmux', ['load-buffer', '-b', '0v5rvi5w', '-'], 'hi\nthere'],
    ['/bin/tmux', ['paste-buffer', '-p', '-d', '-b', '0v5rvi5w', '-t', '%3'], undefined],
    ['/bin/tmux', ['send-keys', '-t', '%3', 'Enter'], undefined],
  ]);
});

test('interrupt sends Escape', async () => {
  expect(await tmuxTypist('/bin/tmux', '%3', run).interrupt()).toEqual({ ok: true });
  expect(calls).toEqual([['/bin/tmux', ['send-keys', '-t', '%3', 'Escape'], undefined]]);
});

test('a failing tmux command gives a reason', async () => {
  fail = true;
  const t = tmuxTypist('/bin/tmux', '%3', run, async () => {});
  expect(await t.prompt('x')).toEqual({ ok: false, reason: 'tmux command failed' });
  expect(await t.interrupt()).toEqual({ ok: false, reason: 'tmux command failed' });
});

test('panes: parses list output; missing tmux gives an empty map', async () => {
  const panes = new TmuxPanes('/bin/tmux', async () => ({ stdout: '/dev/pts/7 %3\n/dev/pts/9 %4\n' }));
  await panes.refresh();
  expect(panes.paneForTty('/dev/pts/9')).toBe('%4');
  expect(panes.paneForTty('/dev/pts/1')).toBeUndefined();
  const gone = new TmuxPanes('/bin/tmux', async () => { throw new Error('ENOENT'); });
  await gone.refresh();
  expect(gone.paneForTty('/dev/pts/9')).toBeUndefined();
  await panes.refresh();
  expect(panes.paneForTty('/dev/pts/9')).toBe('%4');
});

const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const sock = `ovtest-${Math.random().toString(36).slice(2)}`;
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
  expect(await typist.prompt('hello\nworld')).toEqual({ ok: true });
  await new Promise(r => setTimeout(r, 400));
  expect(readFileSync(out, 'utf8')).toBe('hello\nworld\n');
});
