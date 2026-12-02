import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listDir, MAX_FILE_BYTES, readFileView, resolveInside } from './workspace.js';

let base: string; let root: string; let outside: string;
const none = async (): Promise<Set<string>> => new Set();

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'ws-')));
  root = join(base, 'root'); outside = join(base, 'outside');
  mkdirSync(join(root, 'a'), { recursive: true });
  mkdirSync(join(root, '.git'));
  mkdirSync(join(root, 'sub', '.git'), { recursive: true });
  mkdirSync(join(root, '.github'));
  mkdirSync(outside);
  writeFileSync(join(root, 'a', 'b.txt'), 'hello');
  writeFileSync(join(root, '.git', 'config'), 'secret');
  writeFileSync(join(root, 'sub', '.git', 'HEAD'), 'ref');
  writeFileSync(join(root, '.gitignore'), 'x');
  writeFileSync(join(root, '.github', 'x'), 'x');
  writeFileSync(join(outside, 'f'), 'out');
  symlinkSync(outside, join(root, 'out'));
  symlinkSync(join(root, 'a'), join(root, 'in'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('resolveInside', () => {
  it('resolves a file and the root itself', () => {
    expect(resolveInside(root, 'a/b.txt')).toBe(join(root, 'a', 'b.txt'));
    expect(resolveInside(root, '')).toBe(root);
  });
  it('refuses paths that leave the root', () => {
    for (const p of ['../x', '../outside/f', '/etc/passwd', 'a/../../outside/f', 'a/b\0.txt']) expect(resolveInside(root, p)).toBeUndefined();
  });
  it('refuses anything under a .git segment but not names that only start with it', () => {
    expect(resolveInside(root, '.git/config')).toBeUndefined();
    expect(resolveInside(root, '.git')).toBeUndefined();
    expect(resolveInside(root, 'sub/.git/HEAD')).toBeUndefined();
    expect(resolveInside(root, '.gitignore')).toBe(join(root, '.gitignore'));
    expect(resolveInside(root, '.github/x')).toBe(join(root, '.github', 'x'));
  });
  it('refuses .git in any letter case (the same folder on a case-insensitive disk)', () => {
    for (const p of ['.GIT/config', '.Git/config', '.GIT', 'sub/.gIt/HEAD']) {
      expect(resolveInside(root, p)).toBeUndefined();
      expect(readFileView(root, p)).toEqual({ kind: 'error', reason: 'File not found' });
    }
  });
  it('refuses a symlink that leads outside and follows one that stays inside', () => {
    expect(resolveInside(root, 'out')).toBeUndefined();
    expect(resolveInside(root, 'out/f')).toBeUndefined();
    expect(resolveInside(root, 'in/b.txt')).toBe(join(root, 'a', 'b.txt'));
  });
  it('refuses a symlink into a .git folder', () => {
    symlinkSync(join(root, '.git'), join(root, 'g'));
    expect(resolveInside(root, 'g/config')).toBeUndefined();
  });
  it('works when the root is given through a symlink', () => {
    const link = join(base, 'rootlink');
    symlinkSync(root, link);
    expect(resolveInside(link, 'a/b.txt')).toBe(join(root, 'a', 'b.txt'));
  });
  it('returns undefined for a missing file or a missing root', () => {
    expect(resolveInside(root, 'a/nope.txt')).toBeUndefined();
    expect(resolveInside(join(base, 'nope'), '')).toBeUndefined();
  });
});

describe('listDir', () => {
  it('lists folders first, then files, by name, without .git', async () => {
    writeFileSync(join(root, 'Zeta.txt'), '');
    writeFileSync(join(root, 'alpha.txt'), '');
    const r = await listDir(root, '', { all: true, ignored: none });
    expect(r!.entries.map(e => `${e.type}:${e.name}`)).toEqual([
      'dir:.github', 'dir:a', 'dir:in', 'dir:sub', 'file:.gitignore', 'file:alpha.txt', 'file:out', 'file:Zeta.txt',
    ]);
    expect(r!.more).toBe(0);
  });
  it('hides ignored entries by default and marks them with all', async () => {
    writeFileSync(join(root, 'sub', 'x.ts'), '');
    writeFileSync(join(root, 'sub', 'y.ts'), '');
    const ignored = vi.fn(async () => new Set(['sub/x.ts']));
    const hidden = await listDir(root, 'sub', { all: false, ignored });
    expect(hidden!.entries).toEqual([{ name: 'y.ts', type: 'file' }]);
    expect(ignored).toHaveBeenCalledTimes(1);
    expect(ignored).toHaveBeenCalledWith(root, ['sub/x.ts', 'sub/y.ts']);
    const all = await listDir(root, 'sub', { all: true, ignored });
    expect(all!.entries).toEqual([{ name: 'x.ts', type: 'file', ignored: true }, { name: 'y.ts', type: 'file' }]);
  });
  it('caps a large folder', async () => {
    mkdirSync(join(root, 'big'));
    for (let i = 0; i < 2003; i++) writeFileSync(join(root, 'big', `f${String(i).padStart(4, '0')}`), '');
    const r = await listDir(root, 'big', { all: true, ignored: none });
    expect(r!.entries).toHaveLength(2000);
    expect(r!.more).toBe(3);
    expect(r!.entries[0].name).toBe('f0000');
  });
  it('does not list or open a git folder spelled in another letter case', async () => {
    mkdirSync(join(root, 'other', '.GIT'), { recursive: true });
    writeFileSync(join(root, 'other', 'f'), 'x');
    const r = await listDir(root, 'other', { all: true, ignored: none });
    expect(r!.entries.map(e => e.name)).toEqual(['f']);
    expect(await listDir(root, '.GIT', { all: true, ignored: none })).toBeUndefined();
  });
  it('returns undefined for a file, a missing folder, an outside folder and .git', async () => {
    for (const d of ['a/b.txt', 'nope', '..', 'out', '.git']) expect(await listDir(root, d, { all: true, ignored: none })).toBeUndefined();
  });
});

describe('readFileView', () => {
  it('reads text', () => {
    expect(readFileView(root, 'a/b.txt')).toEqual({ kind: 'text', text: 'hello', size: 5 });
  });
  it('replaces invalid UTF-8', () => {
    writeFileSync(join(root, 'bad.txt'), Buffer.from([0x61, 0xff, 0x62]));
    const v = readFileView(root, 'bad.txt');
    expect(v.kind === 'text' && v.text).toBe('a�b');
  });
  it('detects binary by a NUL in the first 8192 bytes only', () => {
    const early = Buffer.alloc(200, 0x61); early[100] = 0;
    writeFileSync(join(root, 'early.bin'), early);
    expect(readFileView(root, 'early.bin')).toEqual({ kind: 'binary', size: 200 });
    const late = Buffer.alloc(9500, 0x61); late[9000] = 0;
    writeFileSync(join(root, 'late.txt'), late);
    expect(readFileView(root, 'late.txt').kind).toBe('text');
  });
  it('refuses a file over the limit and accepts one at the limit', () => {
    writeFileSync(join(root, 'big'), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));
    expect(readFileView(root, 'big')).toEqual({ kind: 'too-large', size: MAX_FILE_BYTES + 1 });
    writeFileSync(join(root, 'edge'), Buffer.alloc(MAX_FILE_BYTES, 0x61));
    expect(readFileView(root, 'edge').kind).toBe('text');
  });
  it('answers a missing, outside or .git file the same way', () => {
    for (const p of ['nope', '../outside/f', 'out/f', '.git/config']) expect(readFileView(root, p)).toEqual({ kind: 'error', reason: 'File not found' });
  });
  it('says so for a folder', () => {
    expect(readFileView(root, 'a')).toEqual({ kind: 'error', reason: 'Not a file' });
  });
});
