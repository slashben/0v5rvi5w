import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOnPath, planWrap } from './wrap.js';

describe('planWrap', () => {
  it('runs claude directly when already inside tmux', () => {
    expect(planWrap(['--resume'], { TMUX: '/tmp/tmux-1/default,1,0' }, '/w', '/bin/tmux', 7)).toEqual({ cmd: 'claude', args: ['--resume'] });
  });
  it('runs claude directly when tmux is missing', () => {
    expect(planWrap(['-c'], {}, '/w', undefined, 7)).toEqual({ cmd: 'claude', args: ['-c'] });
  });
  it('plans one tmux command with session name, cwd and forwarded env', () => {
    const p = planWrap(['--model', 'x y'], { CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_X: '1', HOME: '/h' }, '/w', '/bin/tmux', 7);
    expect(p.cmd).toBe('/bin/tmux');
    expect(p.args).toEqual(expect.arrayContaining(['0v5-7', '/w', 'CLAUDE_CONFIG_DIR=/c', 'ANTHROPIC_X=1', 'x y']));
    expect(p.args.join(' ')).not.toContain('HOME=');
    expect(p.args).not.toContain('-g');
    expect(p.args[p.args.length - 4]).toBe(';');
    expect(p.args[p.args.length - 3]).toBe('attach-session');
  });
});

describe('findOnPath', () => {
  it('finds an executable and skips non-executables', () => {
    const d = mkdtempSync(join(tmpdir(), 'ov-fop-'));
    try {
      writeFileSync(join(d, 'tool'), '#!/bin/sh\n'); chmodSync(join(d, 'tool'), 0o755);
      writeFileSync(join(d, 'plain'), 'x'); chmodSync(join(d, 'plain'), 0o644);
      expect(findOnPath('tool', `/nonexistent::${d}`)).toBe(join(d, 'tool'));
      expect(findOnPath('plain', d)).toBeUndefined();
      expect(findOnPath('missing', d)).toBeUndefined();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

const tmux = findOnPath('tmux');
describe.skipIf(!tmux)('real tmux', () => {
  const sock = `ovtest-${Math.random().toString(36).slice(2, 10)}`;
  let dir = '';
  const t = (...a: string[]): string => spawnSync(tmux!, ['-L', sock, ...a], { encoding: 'utf8' }).stdout;
  const waitFor = async (f: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !f(); i++) await new Promise(r => setTimeout(r, 50));
  };

  /** Run the plan against the private server, detached (attach dropped). */
  function run(args: string[], env: NodeJS.ProcessEnv, pid: number, claudeBody: string): string {
    writeFileSync(join(dir, 'claude'), `#!/bin/sh\n${claudeBody}\n`); chmodSync(join(dir, 'claude'), 0o755);
    const p = planWrap(args, env, dir, tmux, pid);
    const a = p.args.slice(0, -4);              // drop `; attach-session -t name`
    execFileSync(p.cmd, ['-L', sock, ...a], { env: { ...process.env, ...env, PATH: `${dir}:${process.env.PATH}` } });
    return `0v5-${pid}`;
  }

  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'ov-wrap-')); });
  afterAll(() => { spawnSync(tmux!, ['-L', sock, 'kill-server']); rmSync(dir, { recursive: true, force: true }); });

  it('the pane running claude has history-limit 50000, mouse on, status off', async () => {
    const s = run([], {}, 101, 'exec sleep 30');
    await waitFor(() => t('list-panes', '-t', s, '-F', '#{history_limit}').trim() !== '');
    expect(t('list-panes', '-t', s, '-F', '#{history_limit} #{pane_current_command}').trim()).toBe('50000 sleep');
    expect(t('list-windows', '-t', s).trim().split('\n')).toHaveLength(1);
    expect(t('show-options', '-t', s, 'mouse').trim()).toBe('mouse on');
    expect(t('show-options', '-t', s, 'status').trim()).toBe('status off');
    expect(t('show-options', '-g', 'history-limit').trim()).not.toBe('history-limit 50000');
  });

  it('passes arguments with spaces unchanged and CLAUDE_CONFIG_DIR to the process', async () => {
    const out = join(dir, 'out.txt');
    run(['--model', 'x y', `it's "q"`], { CLAUDE_CONFIG_DIR: '/c1' }, 102, `printf '%s\\n' "$@" "$CLAUDE_CONFIG_DIR" "$PWD" > ${out}`);
    await waitFor(() => existsSync(out));
    expect(readFileSync(out, 'utf8').split('\n').slice(0, 5)).toEqual(['--model', 'x y', `it's "q"`, '/c1', dir]);
  });

  it('passes arguments ending in a semicolon literally', async () => {
    const out = join(dir, 'out3.txt');
    run(['a;', ';', '\\;'], {}, 105, `printf '%s\\n' "$@" > ${out}`);
    await waitFor(() => existsSync(out));
    expect(readFileSync(out, 'utf8').split('\n').slice(0, 3)).toEqual(['a;', ';', '\\;']);
  });

  it('the session is gone after claude exits', async () => {
    const s = run([], {}, 103, 'exit 0');
    await waitFor(() => !t('list-sessions', '-F', '#{session_name}').split('\n').includes(s));
    expect(t('list-sessions', '-F', '#{session_name}').split('\n')).not.toContain(s);
  });

  it("uses this shell's CLAUDE_CONFIG_DIR even when the server was started with another", async () => {
    // the server is already running (started by earlier tests, with CLAUDE_CONFIG_DIR=/c1 or unset)
    const out = join(dir, 'out2.txt');
    run([], { CLAUDE_CONFIG_DIR: '/c2' }, 104, `printf '%s' "$CLAUDE_CONFIG_DIR" > ${out}`);
    await waitFor(() => existsSync(out));
    expect(readFileSync(out, 'utf8')).toBe('/c2');
  });
});
