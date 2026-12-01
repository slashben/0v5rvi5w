import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FILES_TTL_MS, Git, GIT_SAFE, MAX_DIFF_BYTES, realGitRun, type GitRun } from './git.js';

let dir: string;
const sh = (args: string[], cwd = dir): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }, stdio: 'ignore' });
};
const write = (rel: string, text: string): void => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const commit = (): void => { sh(['add', '-A']); sh(['commit', '-m', 'c']); };

beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'git-'))); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('Git against a real repository', () => {
  const git = (): Git => new Git(realGitRun('git'));
  const init = (): void => { sh(['init', '-q', '-b', 'main']); };

  it('reports a folder that is not a repository', async () => {
    const g = git();
    expect(await g.summary(dir)).toEqual({ repo: false });
    expect(await g.files(dir)).toBeUndefined();
    expect(await g.ignored(dir, ['a'])).toEqual(new Set());
    expect(await g.diff(dir, 'a')).toBeUndefined();
  });

  it('reports the branch and a clean tree', async () => {
    init(); write('a.txt', 'one\n'); commit();
    expect(await git().summary(dir)).toEqual({ repo: true, branch: 'main', head: true, changed: [], more: 0 });
  });

  it('reports a detached head', async () => {
    init(); write('a.txt', 'one\n'); commit(); sh(['checkout', '-q', '--detach']);
    const s = await git().summary(dir);
    expect(s.repo && s.branch).toBeUndefined();
    expect(s.repo && s.detached).toMatch(/^[0-9a-f]{7,}$/);
  });

  it('handles a repository with no commit', async () => {
    init(); write('a.txt', 'one\n');
    const g = git();
    expect(await g.summary(dir)).toEqual({ repo: true, branch: 'main', head: false, changed: [{ path: 'a.txt', status: '?' }], more: 0 });
    expect(await g.diff(dir, 'a.txt')).toBeUndefined();
  });

  it('reports each kind of change', async () => {
    init();
    write('mod.txt', 'one\n'); write('del.txt', 'x\n'); write('old.txt', 'a long enough line to be detected as a rename\n'); commit();
    write('mod.txt', 'two\n');
    rmSync(join(dir, 'del.txt'));
    sh(['mv', 'old.txt', 'new.txt']);
    write('staged.txt', 's\n'); sh(['add', 'staged.txt']);
    write('a b ü#?.txt', 'u\n');
    const s = await git().summary(dir);
    const byPath = Object.fromEntries((s.repo ? s.changed : []).map(c => [c.path, c.status]));
    expect(byPath).toEqual({ 'mod.txt': 'M', 'del.txt': 'D', 'new.txt': 'R', 'staged.txt': 'A', 'a b ü#?.txt': '?' });
  });

  it('gives paths relative to a subfolder root and leaves out the rest', async () => {
    init(); write('top.txt', '1\n'); write('pkg/in.txt', '1\n'); commit();
    write('top.txt', '2\n'); write('pkg/in.txt', '2\n'); write('pkg/new.txt', 'n\n');
    const g = git();
    const s = await g.summary(join(dir, 'pkg'));
    expect(s.repo && s.changed).toEqual([{ path: 'in.txt', status: 'M' }, { path: 'new.txt', status: '?' }]);
    expect((await g.files(join(dir, 'pkg')))!.sort()).toEqual(['in.txt', 'new.txt']);
    expect((await g.diff(join(dir, 'pkg'), 'in.txt'))!.diff).toContain('+2');
  });

  it('diffs a modified file against HEAD', async () => {
    init(); write('a.txt', 'one\n'); commit(); write('a.txt', 'two\n');
    const d = await git().diff(dir, 'a.txt');
    expect(d!.truncated).toBe(false);
    expect(d!.diff).toContain('@@');
    expect(d!.diff).toContain('-one');
    expect(d!.diff).toContain('+two');
  });

  it('lists tracked and untracked files but not ignored ones', async () => {
    init(); write('.gitignore', 'node_modules\n'); write('src/a.ts', ''); commit();
    write('new.ts', ''); write('node_modules/x/index.js', '');
    const g = git();
    expect((await g.files(dir))!.sort()).toEqual(['.gitignore', 'new.ts', 'src/a.ts']);
    expect(await g.ignored(dir, ['node_modules', 'src/a.ts', 'new.ts'])).toEqual(new Set(['node_modules']));
    expect(await g.ignored(dir, ['src/a.ts'])).toEqual(new Set());
    write('.gitignore', 'node_modules\n:secret\n'); write(':secret', ''); write(':(top)src', '');
    expect(await g.ignored(dir, [':secret', ':(top)src', 'src'])).toEqual(new Set([':secret']));
  });

  it('takes a diff path literally, never as a pathspec', async () => {
    init(); write('top.txt', '1\n'); write('pkg/in.txt', '1\n'); write('pkg/ab.txt', '1\n'); write('pkg/a?.txt', '1\n'); write('pkg/:x', '1\n'); commit();
    write('top.txt', 'TOP\n'); write('pkg/in.txt', 'IN\n'); write('pkg/ab.txt', 'AB\n'); write('pkg/a?.txt', 'Q\n'); write('pkg/:x', 'COLON\n');
    const g = git();
    const root = join(dir, 'pkg');
    for (const p of [':/', ':(top)top.txt', ':(glob)**', '*', ':!in.txt']) {
      const d = await g.diff(root, p);
      expect(d?.diff ?? '', p).toBe('');
    }
    const q = (await g.diff(root, 'a?.txt'))!.diff;
    expect(q).toContain('+Q');
    expect(q).not.toContain('+AB');
    expect((await g.diff(root, ':x'))!.diff).toContain('+COLON');
  });

  it('does not run a program named in the repository config', async () => {
    init(); write('a.txt', 'one\n'); commit(); write('a.txt', 'two\n');
    const marker = join(dir, 'ran');
    const prog = join(dir, 'prog.sh');
    writeFileSync(prog, `#!/bin/sh\ntouch '${marker}'\n`); chmodSync(prog, 0o755);
    sh(['config', 'core.fsmonitor', prog]);
    sh(['config', 'diff.external', prog]);
    const g = git();
    await g.summary(dir); await g.diff(dir, 'a.txt'); await g.files(dir);
    expect(() => readFileSync(marker)).toThrow();
  });
});

describe('Git with a fake runner', () => {
  const ok = (s: string | Buffer = ''): { code: number; stdout: Buffer } => ({ code: 0, stdout: Buffer.from(s) });
  /** Answers by the git subcommand. */
  const fake = (answers: Record<string, () => { code: number; stdout: Buffer }>, calls: string[][] = []): GitRun =>
    async args => { calls.push(args); return (answers[args[0]] ?? (() => ({ code: 1, stdout: Buffer.alloc(0) })))(); };

  it('caps the changed list', async () => {
    const status = Array.from({ length: 503 }, (_, i) => ` M f${i}`).join('\0') + '\0';
    const g = new Git(fake({ 'rev-parse': () => ok('\n'), 'symbolic-ref': () => ok('main\n'), status: () => ok(status) }));
    const s = await g.summary('/r');
    expect(s.repo && s.changed.length).toBe(500);
    expect(s.repo && s.more).toBe(3);
  });

  it('marks conflicts', async () => {
    const g = new Git(fake({ 'rev-parse': () => ok('\n'), status: () => ok('UU a\0AA b\0DD c\0 T d\0') }));
    const s = await g.summary('/r');
    expect(s.repo && s.changed).toEqual([
      { path: 'a', status: 'U' }, { path: 'b', status: 'U' }, { path: 'c', status: 'U' }, { path: 'd', status: 'M' },
    ]);
  });

  it('cuts a diff over the limit', async () => {
    const big = 'diff\n' + '+line of text\n'.repeat(160_000);
    const g = new Git(fake({ 'rev-parse': () => ok('\n'), diff: () => ok(big) }));
    const d = await g.diff('/r', 'a');
    expect(d!.truncated).toBe(true);
    expect(Buffer.byteLength(d!.diff)).toBeLessThanOrEqual(MAX_DIFF_BYTES);
    expect(d!.diff.endsWith('\n')).toBe(true);
  });

  it('passes the path only after --, with the safe diff flags', async () => {
    const calls: string[][] = [];
    const g = new Git(fake({ 'rev-parse': () => ok('\n'), diff: () => ok('') }, calls));
    await g.diff('/r', '--output=/tmp/x');
    const diff = calls.find(c => c[0] === 'diff')!;
    expect(diff.slice(0, diff.indexOf('--'))).toEqual(expect.arrayContaining(['--no-ext-diff', '--no-textconv', 'HEAD']));
    expect(diff.slice(diff.indexOf('--') + 1)).toEqual(['--output=/tmp/x']);
    expect(diff.filter(a => a === '--output=/tmp/x')).toHaveLength(1);
  });

  it('caches the file list for a few seconds per root', async () => {
    const calls: string[][] = [];
    let now = 1000;
    const g = new Git(fake({ 'ls-files': () => ok('a\0b\0') }, calls), () => now);
    expect(await g.files('/r')).toEqual(['a', 'b']);
    now += FILES_TTL_MS;
    await g.files('/r');
    expect(calls.filter(c => c[0] === 'ls-files')).toHaveLength(1);
    await g.files('/other');
    expect(calls.filter(c => c[0] === 'ls-files')).toHaveLength(2);
    now += 1;
    await g.files('/r');
    expect(calls.filter(c => c[0] === 'ls-files')).toHaveLength(3);
  });

  it('survives a runner that fails', async () => {
    const g = new Git(async () => { throw new Error('spawn failed'); });
    expect(await g.summary('/r')).toEqual({ repo: false });
    expect(await g.diff('/r', 'a')).toBeUndefined();
    expect(await g.files('/r')).toBeUndefined();
    expect(await g.ignored('/r', ['a'])).toEqual(new Set());
  });
});

describe('realGitRun', () => {
  it('prefixes the safe options and sets the environment', async () => {
    const out = join(dir, 'out');
    const script = join(dir, 'fakegit');
    writeFileSync(script, `#!/bin/sh\n{ for a in "$@"; do echo "$a"; done; echo "P=$GIT_TERMINAL_PROMPT L=$GIT_OPTIONAL_LOCKS"; } > '${out}'\nexit 3\n`);
    chmodSync(script, 0o755);
    const r = await realGitRun(script)(['status', '--x'], dir);
    expect(r.code).toBe(3);
    const lines = readFileSync(out, 'utf8').trim().split('\n');
    expect(lines.slice(0, GIT_SAFE.length)).toEqual([...GIT_SAFE]);
    expect(lines.slice(GIT_SAFE.length)).toEqual(['status', '--x', 'P=0 L=0']);
  });

  it('rejects when the program is missing', async () => {
    await expect(realGitRun(join(dir, 'nope'))(['status'], dir)).rejects.toBeTruthy();
  });

  it('feeds stdin', async () => {
    const script = join(dir, 'cat');
    writeFileSync(script, '#!/bin/sh\ncat\n'); chmodSync(script, 0o755);
    renameSync(script, join(dir, 'cat2'));
    const r = await realGitRun(join(dir, 'cat2'))(['x'], dir, 'a\0b');
    expect(r.stdout.toString()).toBe('a\0b');
  });
});
