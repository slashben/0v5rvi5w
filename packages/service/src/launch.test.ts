import { describe, expect, test } from 'vitest';
import { LAUNCH_TIMEOUT_MS, Launcher, planLaunch, planResume, splitArgs, type LaunchDeps, type LaunchEnv } from './launch.js';
import type { HistoryEntry, ResumeTarget } from './history.js';

const env = (over: Partial<LaunchEnv> = {}): LaunchEnv => ({
  configDirs: ['/h/.claude', '/h/.claude-personal'], home: '/h', shell: '/bin/zsh', node: '/n/node', cli: '/s/cli.js',
  isDir: p => (p.startsWith('/w/') || p === '/h' || p === '/h/work' ? 'dir' : p === '/f/file' ? 'file' : 'missing'),
  ...over,
});
const body = (over: Record<string, unknown> = {}) =>
  ({ configDir: '/h/.claude-personal', cwd: '/w/proj', model: 'opus', name: 'n', extraArgs: '--foo "a b"', ...over });
const args = (b: unknown, e = env()): string[] => {
  const p = planLaunch(b, e);
  if (!p.ok) throw new Error(p.reason);
  return p.args;
};
const reason = (b: unknown, e = env()): string | undefined => {
  const p = planLaunch(b, e);
  return p.ok ? undefined : p.reason;
};

describe('splitArgs', () => {
  test('splits on whitespace and honours quotes and backslashes', () => {
    expect(splitArgs('')).toEqual([]);
    expect(splitArgs('  ')).toEqual([]);
    expect(splitArgs('a  b')).toEqual(['a', 'b']);
    expect(splitArgs(`--x "a b" 'c d' e\\ f`)).toEqual(['--x', 'a b', 'c d', 'e f']);
    expect(splitArgs('""')).toEqual(['']);
    expect(splitArgs(`a"b c"d`)).toEqual(['ab cd']);
    expect(splitArgs(`"a \\" b"`)).toEqual(['a " b']);
  });
  test('an unclosed quote or trailing backslash is refused', () => {
    expect(splitArgs('"open')).toBeUndefined();
    expect(splitArgs("'open")).toBeUndefined();
    expect(splitArgs('a\\')).toBeUndefined();
  });
});

describe('planLaunch', () => {
  test('builds the terminal argv; every value is its own element', () => {
    const p = planLaunch(body(), env());
    expect(p).toEqual({ ok: true, cmd: 'gnome-terminal', args: [
      '--working-directory=/w/proj', '--', '/bin/zsh', '-ic', 'exec "$@"', '_', 'env', 'CLAUDE_CONFIG_DIR=/h/.claude-personal',
      '/n/node', '/s/cli.js', 'claude', '--model=opus', '--name=n', '--foo', 'a b',
    ] });
  });
  test("Claude Code's default config folder unsets the variable", () => {
    const a = args(body({ configDir: '/h/.claude' }));
    expect(a.slice(6, 9)).toEqual(['env', '-u', 'CLAUDE_CONFIG_DIR']);
    expect(a.some(x => x.startsWith('CLAUDE_CONFIG_DIR='))).toBe(false);
  });
  test('the default config folder written with a trailing slash still unsets the variable', () => {
    const a = args(body({ configDir: '/h/.claude/' }), env({ configDirs: ['/h/.claude/'] }));
    expect(a.slice(6, 9)).toEqual(['env', '-u', 'CLAUDE_CONFIG_DIR']);
  });
  test('empty model and name pass no flag; a name starting with a dash stays one element', () => {
    const a = args(body({ model: '', name: '', extraArgs: '' }));
    expect(a.slice(-3)).toEqual(['/n/node', '/s/cli.js', 'claude']);
    expect(args(body({ name: '-x' }))).toContain('--name=-x');
  });
  test('the shell is $SHELL for bash or zsh, otherwise /bin/bash', () => {
    expect(args(body(), env({ shell: '/usr/bin/bash' }))[2]).toBe('/usr/bin/bash');
    expect(args(body(), env({ shell: '/usr/bin/fish' }))[2]).toBe('/bin/bash');
    expect(args(body(), env({ shell: undefined }))[2]).toBe('/bin/bash');
  });
  test('review focus 2: ~ is expanded; odd paths stay one element', () => {
    expect(args(body({ cwd: '~/work' }))[0]).toBe('--working-directory=/h/work');
    expect(args(body({ cwd: '~' }))[0]).toBe('--working-directory=/h');
    expect(args(body({ cwd: '/w/my proj/' }))[0]).toBe('--working-directory=/w/my proj/');
    expect(args(body({ cwd: '/w/-x' }))[0]).toBe('--working-directory=/w/-x');
  });
  test('refusals', () => {
    expect(reason(body({ configDir: '/h/.other' }))).toBe('unknown config folder');
    expect(reason(body({ cwd: 'rel' }))).toBe('workspace must be an absolute path');
    expect(reason(body({ cwd: '' }))).toBe('workspace must be an absolute path');
    expect(reason(body({ cwd: '/nope' }))).toBe('folder not found');
    expect(reason(body({ cwd: '/f/file' }))).toBe('not a folder');
    expect(reason(body({ model: 'gpt' }))).toBe('unknown model');
    expect(reason(body({ name: 'x'.repeat(201) }))).toBe('bad name');
    expect(reason(body({ name: 'a\nb' }))).toBe('bad name');
    expect(reason(body({ name: 'x'.repeat(200) }))).toBeUndefined();
    expect(reason(body({ extraArgs: '"open' }))).toBe('bad extra arguments');
    expect(reason(body({ extraArgs: 'x'.repeat(4001) }))).toBe('bad extra arguments');
    expect(reason(body({ extraArgs: 'a\0b' }))).toBe('bad extra arguments');
  });
  test('non-interactive arguments are refused', () => {
    expect(reason(body({ extraArgs: '-p hi' }))).toBe('not an interactive session');
    expect(reason(body({ extraArgs: '--help' }))).toBe('not an interactive session');
    expect(reason(body({ model: '', name: '', extraArgs: 'mcp list' }))).toBe('not an interactive session');
    expect(reason(body({ extraArgs: 'mcp list' }))).toBe('not an interactive session');
  });
  test('review focus 3: a malformed body is a bad request', () => {
    for (const b of [null, undefined, 'x', 7, [], { cwd: 5 }, body({ name: 3 }), body({ extraArgs: undefined })]) {
      expect(reason(b)).toBe('bad request');
    }
  });
});

interface Fake extends LaunchDeps { runs: { cmd: string; args: string[]; timeoutMs: number }[]; picks: string[][] }
function fake(over: Partial<LaunchDeps> = {}): Fake {
  let t = 0;
  const f: Fake = {
    runs: [], picks: [],
    run: async (cmd, a, timeoutMs) => { f.runs.push({ cmd, args: a, timeoutMs }); },
    tmuxSessions: async () => [],
    pick: async a => { f.picks.push(a); return { code: 0, stdout: '/w/proj\n' }; },
    sleep: async ms => { t += ms; },
    now: () => t,
    ...over,
  };
  return f;
}
const coded = (code: string) => Object.assign(new Error(code), { code });
/** Session lists returned call by call; the last one repeats. A thrown entry rejects. */
const seq = (...lists: (string[] | Error)[]) => {
  let i = 0;
  return async () => {
    const v = lists[Math.min(i++, lists.length - 1)];
    if (v instanceof Error) throw v;
    return v;
  };
};
const never = new AbortController().signal;

describe('Launcher.launch', () => {
  test('ok once a new wrapper session exists', async () => {
    const d = fake({ tmuxSessions: seq(['0v5-1'], ['0v5-1'], ['0v5-1', '0v5-2']) });
    expect(await new Launcher(env(), d).launch(body())).toEqual({ ok: true });
    expect(d.runs).toHaveLength(1);
    expect(d.runs[0].cmd).toBe('gnome-terminal');
    expect(d.runs[0].args).toEqual(args(body()));
    expect(d.runs[0].timeoutMs).toBe(LAUNCH_TIMEOUT_MS);
  });
  test('sessions that existed before do not count, and the wait times out', async () => {
    const d = fake({ tmuxSessions: seq(['0v5-1']) });
    expect(await new Launcher(env(), d).launch(body()))
      .toEqual({ ok: false, reason: 'The terminal was opened, but the session did not start.' });
    expect(d.now()).toBeGreaterThanOrEqual(LAUNCH_TIMEOUT_MS);
    expect(d.now()).toBeLessThan(LAUNCH_TIMEOUT_MS + 1000);
  });
  test('a new session that is not a wrapper session does not count', async () => {
    const d = fake({ tmuxSessions: seq([], ['main']) });
    expect((await new Launcher(env(), d).launch(body())).ok).toBe(false);
  });
  test('review focus 1: tmux failing (no server yet) counts as no sessions', async () => {
    const err = new Error('no server running');
    const d = fake({ tmuxSessions: seq(err, err, err, ['0v5-9']) });
    expect(await new Launcher(env(), d).launch(body())).toEqual({ ok: true });
  });
  test('terminal failures are reported', async () => {
    const missing = fake({ run: async () => { throw coded('ENOENT'); } });
    expect(await new Launcher(env(), missing).launch(body())).toEqual({ ok: false, reason: 'gnome-terminal not found' });
    const broke = fake({ run: async () => { throw new Error('exit 1'); } });
    expect(await new Launcher(env(), broke).launch(body())).toEqual({ ok: false, reason: 'the terminal could not be opened' });
  });
  test('a refused plan runs nothing', async () => {
    const d = fake();
    expect(await new Launcher(env(), d).launch(body({ model: 'gpt' }))).toEqual({ ok: false, reason: 'unknown model' });
    expect(await new Launcher(env(), d).launch('junk')).toEqual({ ok: false, reason: 'bad request' });
    expect(d.runs).toHaveLength(0);
  });
});

describe('Launcher.browse', () => {
  test('review focus 5: returns the chosen path without the trailing newline', async () => {
    const d = fake();
    expect(await new Launcher(env(), d).browse('/w/proj', never)).toEqual({ ok: true, path: '/w/proj' });
    expect(d.picks[0]).toEqual(['--file-selection', '--directory', '--title=Choose workspace folder', '--filename=/w/proj/']);
  });
  test('review focus 5: a missing, relative or non-string start uses home; ~ is expanded', async () => {
    const d = fake();
    const l = new Launcher(env(), d);
    for (const s of ['/nope', 'rel', 7, undefined, '/f/file', '']) await l.browse(s, never);
    expect(d.picks.map(p => p[3])).toEqual(Array(6).fill('--filename=/h/'));
    await l.browse('~/work', never);
    await l.browse('/w/proj/', never);
    expect(d.picks.slice(6).map(p => p[3])).toEqual(['--filename=/h/work/', '--filename=/w/proj/']);
  });
  test('cancel, failure and a missing zenity', async () => {
    expect(await new Launcher(env(), fake({ pick: async () => ({ code: 1, stdout: '' }) })).browse('/h', never))
      .toEqual({ ok: false, cancelled: true });
    expect(await new Launcher(env(), fake({ pick: async () => ({ code: 5, stdout: '' }) })).browse('/h', never))
      .toEqual({ ok: false, reason: 'the folder dialog failed' });
    expect(await new Launcher(env(), fake({ pick: async () => ({ code: 0, stdout: '\n' }) })).browse('/h', never))
      .toEqual({ ok: false, reason: 'the folder dialog failed' });
    expect(await new Launcher(env(), fake({ pick: async () => { throw coded('ENOENT'); } })).browse('/h', never))
      .toEqual({ ok: false, reason: 'zenity not found' });
    expect(await new Launcher(env(), fake({ pick: async () => { throw new Error('x'); } })).browse('/h', never))
      .toEqual({ ok: false, reason: 'the folder dialog failed' });
  });
  test('one dialog at a time', async () => {
    let finish!: (v: { code: number; stdout: string }) => void;
    const d = fake({ pick: () => new Promise(r => { finish = r; }) });
    const l = new Launcher(env(), d);
    const first = l.browse('/h', never);
    expect(await l.browse('/h', never)).toEqual({ ok: false, reason: 'a folder dialog is already open' });
    finish({ code: 0, stdout: '/w/a\n' });
    expect(await first).toEqual({ ok: true, path: '/w/a' });
    const again = l.browse('/h', never);
    finish({ code: 1, stdout: '' });
    expect(await again).toEqual({ ok: false, cancelled: true });
  });
  test('the abort signal is handed to the dialog', async () => {
    const ac = new AbortController();
    let got: AbortSignal | undefined;
    await new Launcher(env(), fake({ pick: async (_a, s) => { got = s; return { code: 1, stdout: '' }; } })).browse('/h', ac.signal);
    expect(got).toBe(ac.signal);
  });
});

test('options', () => {
  const l = new Launcher(env({ defaultWorkspace: '/h/work' }), fake());
  expect(l.options(['/a', '/b'])).toEqual({
    configDirs: ['/h/.claude', '/h/.claude-personal'], defaultWorkspace: '/h/work',
    models: ['opus', 'fable', 'sonnet', 'haiku'], defaultModel: 'opus', recent: ['/a', '/b'], home: '/h',
  });
  expect('defaultWorkspace' in new Launcher(env(), fake()).options([])).toBe(false);
});

const SID = '11111111-1111-4111-8111-111111111111';
const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry =>
  ({ sessionId: SID, configDir: '/h/.claude-personal', cwd: '/w/proj', lastPrompt: 'p', model: 'claude-opus-5-5', lastActive: 1, ...over });
const finder = (e: HistoryEntry | string = entry()) => (id: unknown): ResumeTarget =>
  typeof e === 'string' ? { ok: false, reason: e } : id === e.sessionId ? { ok: true, entry: e } : { ok: false, reason: 'session not found' };
const resumeArgs = (b: unknown, find = finder(), e = env()): string[] => {
  const p = planResume(b, find, e);
  if (!p.ok) throw new Error(p.reason);
  return p.args;
};

describe('planResume', () => {
  test('resumes in the session folder with its config folder and its own model', () => {
    const a = resumeArgs({ sessionId: SID, model: '' });
    expect(a[0]).toBe('--working-directory=/w/proj');
    expect(a).toContain('CLAUDE_CONFIG_DIR=/h/.claude-personal');
    expect(a.slice(-4)).toEqual(['claude', '--model=claude-opus-5-5', '--resume', SID]);
  });
  test('the default config folder unsets CLAUDE_CONFIG_DIR', () => {
    const a = resumeArgs({ sessionId: SID, model: '' }, finder(entry({ configDir: '/h/.claude' })));
    expect(a).toEqual(expect.arrayContaining(['-u', 'CLAUDE_CONFIG_DIR']));
    expect(a.some(x => x.startsWith('CLAUDE_CONFIG_DIR='))).toBe(false);
  });
  test('an alias overrides the model; no recorded model, or a bad one, passes none', () => {
    expect(resumeArgs({ sessionId: SID, model: 'sonnet' }).slice(-3)).toEqual(['--model=sonnet', '--resume', SID]);
    expect(resumeArgs({ sessionId: SID, model: '' }, finder(entry({ model: undefined }))).slice(-3)).toEqual(['claude', '--resume', SID]);
    expect(resumeArgs({ sessionId: SID, model: '' }, finder(entry({ model: '<synthetic>' }))).slice(-3)).toEqual(['claude', '--resume', SID]);
  });
  test('bad requests and unknown models are refused', () => {
    expect(planResume({ sessionId: SID, model: 'gpt' }, finder(), env())).toEqual({ ok: false, reason: 'unknown model' });
    expect(planResume('junk', finder(), env())).toEqual({ ok: false, reason: 'bad request' });
    expect(planResume({ sessionId: SID }, finder(), env())).toEqual({ ok: false, reason: 'bad request' });
    expect(planResume({ model: '' }, finder(), env())).toEqual({ ok: false, reason: 'bad request' });
  });
  test('review focus 2: the finder refusal is returned', () => {
    expect(planResume({ sessionId: SID, model: '' }, finder('session is already running'), env()))
      .toEqual({ ok: false, reason: 'session is already running' });
  });
  test('review focus 3: folder and config folder in the request are ignored', () => {
    const a = resumeArgs({ sessionId: SID, model: '', cwd: '/w/evil', configDir: '/h/.claude' });
    expect(a[0]).toBe('--working-directory=/w/proj');
    expect(a).toContain('CLAUDE_CONFIG_DIR=/h/.claude-personal');
    expect(a.join(' ')).not.toContain('/w/evil');
  });
});

describe('Launcher.resume', () => {
  test('ok once a new wrapper session exists', async () => {
    const d = fake({ tmuxSessions: seq([], ['0v5-7']) });
    expect(await new Launcher(env(), d).resume({ sessionId: SID, model: '' }, finder())).toEqual({ ok: true });
    expect(d.runs).toHaveLength(1);
    expect(d.runs[0].args).toEqual(resumeArgs({ sessionId: SID, model: '' }));
  });
  test('a refused plan runs nothing', async () => {
    const d = fake();
    expect(await new Launcher(env(), d).resume({ sessionId: SID, model: '' }, finder('folder not found')))
      .toEqual({ ok: false, reason: 'folder not found' });
    expect(d.runs).toHaveLength(0);
  });
  test('one resume at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const d = fake({ run: async () => { await gate; }, tmuxSessions: seq([], ['0v5-1'], [], ['0v5-1', '0v5-2']) });
    const l = new Launcher(env(), d);
    const first = l.resume({ sessionId: SID, model: '' }, finder());
    expect(await l.resume({ sessionId: SID, model: '' }, finder())).toEqual({ ok: false, reason: 'a resume is already starting' });
    release();
    expect(await first).toEqual({ ok: true });
    expect(await l.resume({ sessionId: SID, model: '' }, finder())).toEqual({ ok: true });
  });
});

test('realLaunchDeps: tmuxSessions rejects when tmux is not found', async () => {
  const { realLaunchDeps } = await import('./launch.js');
  await expect(realLaunchDeps(() => undefined).tmuxSessions()).rejects.toThrow('tmux not found');
});

describe('checkLaunch and checkResume', () => {
  test('give what to run where, independent of the terminal', async () => {
    const { checkLaunch, checkResume } = await import('./launch.js');
    expect(checkLaunch(body({ extraArgs: '-c' }), env())).toEqual({
      ok: true, spec: { cwd: '/w/proj', configDir: '/h/.claude-personal', args: ['--model=opus', '--name=n', '-c'] },
    });
    for (const configDir of ['/h/.claude']) {
      expect(checkLaunch(body({ configDir }), env())).toMatchObject({ ok: true, spec: { configDir: null } });
    }
    expect(checkLaunch(body({ configDir: '/h/.claude/' }), env({ configDirs: ['/h/.claude/'] }))).toMatchObject({ spec: { configDir: null } });
    expect(checkLaunch(body({ cwd: '/nope' }), env())).toEqual({ ok: false, reason: 'folder not found' });
    expect(checkLaunch(body({ cwd: '/nope' }), env())).toEqual(planLaunch(body({ cwd: '/nope' }), env()));
    expect(checkResume({ sessionId: SID, model: '', cwd: '/w/evil', configDir: '/w/evil' }, finder(), env())).toEqual({
      ok: true, spec: { cwd: '/w/proj', configDir: '/h/.claude-personal', args: ['--model=claude-opus-5-5', '--resume', SID] },
    });
    expect(checkResume({ sessionId: SID, model: '' }, finder(entry({ configDir: '/h/.claude' })), env())).toMatchObject({ spec: { configDir: null } });
    expect(checkResume({ sessionId: SID, model: '' }, finder('folder not found'), env())).toEqual({ ok: false, reason: 'folder not found' });
  });
});

describe('Launcher with a platform opener and folder picker', () => {
  test('launch and resume hand the spec to the opener and never run the Linux terminal', async () => {
    const specs: unknown[] = [];
    const d = fake({ open: async s => { specs.push(s); return { ok: false, reason: 'from the opener' }; }, tmuxSessions: async () => { throw new Error('not asked'); } });
    const l = new Launcher(env(), d);
    expect(await l.launch(body({ extraArgs: '' }))).toEqual({ ok: false, reason: 'from the opener' });
    expect(await l.resume({ sessionId: SID, model: 'opus' }, finder())).toEqual({ ok: false, reason: 'from the opener' });
    expect(specs).toEqual([
      { cwd: '/w/proj', configDir: '/h/.claude-personal', args: ['--model=opus', '--name=n'] },
      { cwd: '/w/proj', configDir: '/h/.claude-personal', args: ['--model=opus', '--resume', SID] },
    ]);
    expect(d.runs).toHaveLength(0);
  });
  test('a refused request does not reach the opener', async () => {
    let called = 0;
    const l = new Launcher(env(), fake({ open: async () => { called++; return { ok: true }; } }));
    expect(await l.launch(body({ model: 'gpt' }))).toEqual({ ok: false, reason: 'unknown model' });
    expect(await l.resume({ sessionId: SID, model: '' }, finder('folder not found'))).toEqual({ ok: false, reason: 'folder not found' });
    expect(called).toBe(0);
  });
  test('one resume at a time also with an opener', async () => {
    let release!: (v: { ok: boolean }) => void;
    const l = new Launcher(env(), fake({ open: () => new Promise(r => { release = r; }) }));
    const first = l.resume({ sessionId: SID, model: '' }, finder());
    expect(await l.resume({ sessionId: SID, model: '' }, finder())).toEqual({ ok: false, reason: 'a resume is already starting' });
    release({ ok: true });
    expect(await first).toEqual({ ok: true });
  });
  test('browse hands the start folder and the signal to the picker; zenity is not run', async () => {
    const got: Array<[string, AbortSignal]> = [];
    const ac = new AbortController();
    const d = fake({ pickFolder: async (from, signal) => { got.push([from, signal]); return { ok: true, path: '/w/a' }; } });
    const l = new Launcher(env(), d);
    expect(await l.browse('~/work', ac.signal)).toEqual({ ok: true, path: '/w/a' });
    await l.browse('rel', ac.signal);
    await l.browse('/w/proj/', ac.signal);
    expect(got.map(g => g[0])).toEqual(['/h/work', '/h', '/w/proj/']);
    expect(got[0][1]).toBe(ac.signal);
    expect(d.picks).toHaveLength(0);
  });
  test('one dialog at a time also with a picker, and a throwing picker is a failure', async () => {
    let finish!: (v: { ok: false; cancelled: true }) => void;
    const l = new Launcher(env(), fake({ pickFolder: () => new Promise(r => { finish = r; }) }));
    const first = l.browse('/h', never);
    expect(await l.browse('/h', never)).toEqual({ ok: false, reason: 'a folder dialog is already open' });
    finish({ ok: false, cancelled: true });
    expect(await first).toEqual({ ok: false, cancelled: true });
    const bad = new Launcher(env(), fake({ pickFolder: async () => { throw new Error('x'); } }));
    expect(await bad.browse('/h', never)).toEqual({ ok: false, reason: 'the folder dialog failed' });
  });
});
