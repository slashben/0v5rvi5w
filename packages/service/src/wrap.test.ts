import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOnPath, planWrap, shouldWrap } from './wrap.js';

describe('planWrap', () => {
  it('runs claude directly when already inside tmux', () => {
    expect(planWrap(['--resume'], { TMUX: '/tmp/tmux-1/default,1,0' }, '/w', '/bin/tmux', 7)).toEqual({ run: { cmd: 'claude', args: ['--resume'] } });
  });
  it('runs claude directly when tmux is missing', () => {
    expect(planWrap(['-c'], {}, '/w', undefined, 7)).toEqual({ run: { cmd: 'claude', args: ['-c'] } });
    // the claude that `install` recorded for the service wins over the PATH, as long as the file is there
    expect(planWrap(['-c'], { OVERVIEW_CLAUDE_FOUND: process.execPath, PATH: '/nonexistent' }, '/w', undefined, 7)).toEqual({ run: { cmd: process.execPath, args: ['-c'] } });
  });
  it('plans one tmux command with session name, cwd and the whole caller environment', () => {
    const env = { CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_X: '1', HOME: '/h', TMUX_PANE: '%9', TERM: 'caller-term' };
    const p = planWrap(['--model', 'x y'], env, '/w', '/bin/tmux', 7);
    expect(p.setup!.cmd).toBe('/bin/tmux');
    expect(p.setup!.args).toEqual(expect.arrayContaining(['0v5-7', '/w', 'CLAUDE_CONFIG_DIR=/c', 'ANTHROPIC_X=1', 'HOME=/h', 'x y']));
    expect(p.setup!.args).not.toContain('TMUX_PANE=%9');
    expect(p.setup!.args).not.toContain('TERM=caller-term');
    expect(p.setup!.args).not.toContain('-g');
    expect(p.setup!.args).toEqual(expect.arrayContaining(['remain-on-exit', 'off']));
    expect(p.setup!.args).not.toContain('attach-session');
    expect(p.run).toEqual({ cmd: '/bin/tmux', args: ['attach-session', '-t', '0v5-7'] });
    const runText = p.run.args.join('\n');
    for (const secret of ['/c', 'ANTHROPIC_X', 'HOME=', 'x y', '--model']) expect(runText).not.toContain(secret);
  });
  it('resolves claude from the caller PATH, falling back to the bare name', () => {
    const d = mkdtempSync(join(tmpdir(), 'ov-cl-'));
    try {
      writeFileSync(join(d, 'claude'), '#!/bin/sh\n'); chmodSync(join(d, 'claude'), 0o755);
      expect(planWrap(['a'], { PATH: d, TMUX: '1' }, '/w', '/bin/tmux', 7).run.cmd).toBe(join(d, 'claude'));
      expect(planWrap(['a'], { PATH: d }, '/w', '/bin/tmux', 7).setup!.args).toContain(join(d, 'claude'));
      expect(planWrap(['a'], { PATH: '/nonexistent', TMUX: '1' }, '/w', '/bin/tmux', 7).run.cmd).toBe('claude');
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  it('bypasses tmux for non-interactive use', () => {
    expect(planWrap(['-p', 'x'], {}, '/w', '/bin/tmux', 7)).toEqual({ run: { cmd: 'claude', args: ['-p', 'x'] } });
    expect(planWrap(['hi'], {}, '/w', '/bin/tmux', 7, { stdinTTY: false, stdoutTTY: true }).run.cmd).toBe('claude');
  });
});

describe('shouldWrap', () => {
  const tty = { stdinTTY: true, stdoutTTY: true };
  it.each([
    [[], true], [['--resume'], true], [['some prompt'], true], [['-c'], true], [['--model', 'x y'], true],
    [['-p', 'x'], false], [['--print'], false], [['hi', '-v'], false], [['--version'], false],
    [['-h'], false], [['--help'], false], [['--bg'], false], [['--background'], false],
  ] as [string[], boolean][])('%j -> %s', (args, want) => expect(shouldWrap(args, tty)).toBe(want));
  it.each(['agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install', 'logs', 'mcp', 'plugin',
    'plugins', 'purge', 'respawn', 'rm', 'setup-token', 'stop', 'kill', 'ultrareview', 'update', 'upgrade'])(
    'subcommand %s bypasses', sub => expect(shouldWrap([sub, 'x'], tty)).toBe(false));
  it('a subcommand name that is not the first argument still wraps', () => expect(shouldWrap(['--resume', 'mcp'], tty)).toBe(true));
  it('bypasses when stdin or stdout is not a TTY', () => {
    expect(shouldWrap([], { stdinTTY: false, stdoutTTY: true })).toBe(false);
    expect(shouldWrap([], { stdinTTY: true, stdoutTTY: false })).toBe(false);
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

  /** Run the plan against the private server, detached (attach dropped). `extra` is the caller's env. */
  function run(args: string[], extra: NodeJS.ProcessEnv, pid: number, claudeBody: string): string {
    writeFileSync(join(dir, 'claude'), `#!/bin/sh\n${claudeBody}\n`); chmodSync(join(dir, 'claude'), 0o755);
    const base: NodeJS.ProcessEnv = { PATH: `${dir}:${process.env.PATH}`, HOME: process.env.HOME, TERM: 'caller-term' };
    const env = { ...base, ...extra };
    const p = planWrap(args, env, dir, tmux, pid);
    execFileSync(p.setup!.cmd, ['-L', sock, ...p.setup!.args], { env });
    return `0v5-${pid}`;
  }

  // realpath: on macOS the temp folder is behind a symlink (/var -> /private/var), and the shell reports the real one.
  beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'ov-wrap-'))); });
  afterAll(() => { spawnSync(tmux!, ['-L', sock, 'kill-server']); rmSync(dir, { recursive: true, force: true }); });

  it('the pane running claude has history-limit 50000, mouse on, status off', async () => {
    const s = run([], {}, 101, 'exec sleep 30');
    await waitFor(() => t('list-panes', '-t', s, '-F', '#{history_limit}').trim() !== '');
    const [limit, panePid] = t('list-panes', '-t', s, '-F', '#{history_limit} #{pane_pid}').trim().split(' ');
    expect(limit).toBe('50000');
    // the pane's shell stays as claude's parent (it shows a failed claude's status)
    // `ps --ppid` is GNU only, and macOS may print a path: list every process and keep the pane's children.
    const child = (): string => spawnSync('ps', ['-axo', 'ppid=,comm='], { encoding: 'utf8' }).stdout.split('\n')
      .map(l => /^\s*(\d+)\s+(.*\S)\s*$/.exec(l)).filter(m => m?.[1] === panePid).map(m => m![2].split('/').pop()).join('\n');
    await waitFor(() => child() === 'sleep');
    expect(child()).toBe('sleep');
    expect(t('list-windows', '-t', s).trim().split('\n')).toHaveLength(1);
    expect(t('show-options', '-t', s, 'mouse').trim()).toBe('mouse on');
    expect(t('show-options', '-t', s, 'status').trim()).toBe('status off');
    // the terminal's title names the tmux session, so a jump can find the window
    expect(t('show-options', '-t', s, 'set-titles').trim()).toBe('set-titles on');
    expect(t('show-options', '-v', '-t', s, 'set-titles-string').trim()).toBe('#T · #{b:pane_current_path} [#S]');
    expect(t('show-options', '-w', '-t', s, 'remain-on-exit').trim()).toBe('remain-on-exit off');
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

  it('M1: a claude that fails at once keeps its output and status on screen until Enter', async () => {
    const s = run(['--bad-flag'], {}, 110, `echo "error: unknown option $1"; exit 3`);
    await waitFor(() => t('capture-pane', '-p', '-t', s).includes('status 3'));
    const screen = t('capture-pane', '-p', '-t', s);
    expect(screen).toContain('error: unknown option --bad-flag');
    expect(screen).toContain('0v5rvi5w: claude exited with status 3');
    await new Promise(r => setTimeout(r, 200));
    expect(t('list-sessions', '-F', '#{session_name}').split('\n')).toContain(s);
    t('send-keys', '-t', s, 'Enter');
    await waitFor(() => !t('list-sessions', '-F', '#{session_name}').split('\n').includes(s));
    expect(t('list-sessions', '-F', '#{session_name}').split('\n')).not.toContain(s);
  });

  it("does not leak the server's CLAUDE_CONFIG_DIR into a session from a shell where it is unset", async () => {
    const sock2 = `${sock}b`;
    const tm = (...x: string[]): void => { spawnSync(tmux!, ['-L', sock2, ...x]); };
    try {
      // a server started under CLAUDE_CONFIG_DIR=/a
      spawnSync(tmux!, ['-L', sock2, 'new-session', '-d', '-s', 'seed', 'sleep 60'], { env: { ...process.env, CLAUDE_CONFIG_DIR: '/a', OVTEST_LEAK: 'srv' } });
      const out = join(dir, 'out4.txt');
      writeFileSync(join(dir, 'claude'), `#!/bin/sh\nprintf '%s|%s' "\${CLAUDE_CONFIG_DIR-unset}" "\${OVTEST_LEAK-unset}" > ${out}\n`);
      chmodSync(join(dir, 'claude'), 0o755);
      const env = { PATH: `${dir}:${process.env.PATH}`, HOME: process.env.HOME };
      const p = planWrap([], env, dir, tmux, 106);
      execFileSync(p.setup!.cmd, ['-L', sock2, ...p.setup!.args], { env });
      await waitFor(() => existsSync(out));
      expect(readFileSync(out, 'utf8')).toBe('unset|unset');
    } finally { tm('kill-server'); }
  });

  it('the session still ends when the server has a global remain-on-exit on', async () => {
    spawnSync(tmux!, ['-L', sock, 'set-option', '-g', 'remain-on-exit', 'on']);
    try {
      const s = run([], {}, 109, 'exit 0');
      await waitFor(() => !t('list-sessions', '-F', '#{session_name}').split('\n').includes(s));
      expect(t('list-sessions', '-F', '#{session_name}').split('\n')).not.toContain(s);
    } finally { spawnSync(tmux!, ['-L', sock, 'set-option', '-g', 'remain-on-exit', 'off']); }
  });

  it('passes non-CLAUDE variables, keeps tmux TMUX and TERM, drops the caller TERM', async () => {
    const out = join(dir, 'out5.txt');
    run([], { OVTEST_MARK: '1' }, 107, `printf '%s|%s|%s' "$OVTEST_MARK" "\${TMUX:+set}" "$TERM" > ${out}`);
    await waitFor(() => existsSync(out));
    const [mark, tm, term] = readFileSync(out, 'utf8').split('|');
    expect(mark).toBe('1');
    expect(tm).toBe('set');
    expect(term).not.toBe('caller-term');
    expect(term).toMatch(/tmux|screen/);
  });

  it('delivers values with spaces, quotes, semicolons and newlines unchanged', async () => {
    const out = join(dir, 'out6.txt');
    const v = `a b 'c' "d"; e\nf;`;
    run(['x\ny'], { OVTEST_V: v }, 108, `printf '%s' "$OVTEST_V" > ${out}; printf '%s' "$1" > ${out}.arg`);
    await waitFor(() => existsSync(`${out}.arg`));
    expect(readFileSync(out, 'utf8')).toBe(v);
    expect(readFileSync(`${out}.arg`, 'utf8')).toBe('x\ny');
  });
});

