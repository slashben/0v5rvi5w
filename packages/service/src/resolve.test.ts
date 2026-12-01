import { describe, expect, it, vi } from 'vitest';
import { parseCandidate, resolveCandidates, type ResolveDeps } from './resolve.js';

describe('parseCandidate', () => {
  it('splits off line forms', () => {
    expect(parseCandidate('a.ts')).toEqual({ path: 'a.ts' });
    expect(parseCandidate('a.ts:12')).toEqual({ path: 'a.ts', line: 12 });
    expect(parseCandidate('a.ts:12:5')).toEqual({ path: 'a.ts', line: 12 });
    expect(parseCandidate('a.ts:12-20')).toEqual({ path: 'a.ts', line: 12, endLine: 20 });
    expect(parseCandidate('a.ts#L12')).toEqual({ path: 'a.ts', line: 12 });
    expect(parseCandidate('a.ts#L12-L20')).toEqual({ path: 'a.ts', line: 12, endLine: 20 });
  });
  it('ignores a line of zero and a backwards range end', () => {
    expect(parseCandidate('a.ts:0')).toEqual({ path: 'a.ts' });
    expect(parseCandidate('a.ts:20-12')).toEqual({ path: 'a.ts', line: 20 });
  });
  it('strips file://', () => {
    expect(parseCandidate('file:///r/a%20b.ts')).toEqual({ path: '/r/a b.ts' });
    expect(parseCandidate('file:///r/a.ts#L3')).toEqual({ path: '/r/a.ts', line: 3 });
  });
  it('refuses other URLs, whitespace, NUL and empty text', () => {
    for (const s of ['https://x.y/a.ts', 'mailto:a@b.c', 'a b.ts', 'a\0.ts', '', ':12']) expect(parseCandidate(s)).toBeUndefined();
  });
  it('does not take a drive-like colon for a line', () => {
    expect(parseCandidate('C:')).toEqual({ path: 'C:' });
  });
});

describe('resolveCandidates', () => {
  const FILES = ['packages/web/src/Board.tsx', 'packages/web/src/Panel.tsx', 'packages/service/src/index.ts', 'packages/core/src/index.ts', 'README.md'];
  const DIRS = ['packages', 'packages/web', 'packages/web/src', 'docs'];
  const deps = (files: string[] | null = FILES): ResolveDeps & { kind: ReturnType<typeof vi.fn>; files: ReturnType<typeof vi.fn> } => ({
    kind: vi.fn((_root: string, rel: string) => (FILES.includes(rel) ? 'file' : DIRS.includes(rel) ? 'dir' : undefined)),
    files: vi.fn(async () => files ?? undefined),
  });
  const one = async (c: string, d = deps()) => (await resolveCandidates('/root', [c], d))[0];

  it('resolves an exact relative file and a folder', async () => {
    expect(await one('README.md')).toEqual({ kind: 'file', path: 'README.md' });
    expect(await one('packages/web/src/Board.tsx:42')).toEqual({ kind: 'file', path: 'packages/web/src/Board.tsx', line: 42 });
    expect(await one('packages/web/')).toEqual({ kind: 'dir', path: 'packages/web' });
    expect(await one('./README.md')).toEqual({ kind: 'file', path: 'README.md' });
  });
  it('resolves a partial path when exactly one file ends with it', async () => {
    expect(await one('src/Board.tsx:3-9')).toEqual({ kind: 'file', path: 'packages/web/src/Board.tsx', line: 3, endLine: 9 });
    expect(await one('src/index.ts')).toBeNull();
    expect(await one('rc/Board.tsx')).toBeNull();
  });
  it('resolves a bare name when exactly one file has it', async () => {
    expect(await one('Board.tsx')).toEqual({ kind: 'file', path: 'packages/web/src/Board.tsx' });
    expect(await one('index.ts')).toBeNull();
    expect(await one('nope.ts')).toBeNull();
  });
  it('resolves only exact paths when there is no file list', async () => {
    const d = deps(null);
    expect(await one('README.md', d)).toEqual({ kind: 'file', path: 'README.md' });
    expect(await one('Board.tsx', d)).toBeNull();
    expect(await one('src/Board.tsx', d)).toBeNull();
  });
  it('makes an absolute path inside the root relative', async () => {
    expect(await one('/root/README.md:7')).toEqual({ kind: 'file', path: 'README.md', line: 7 });
    expect(await one('/root/nope.md')).toBeNull();
    expect(await one('/root')).toBeNull();
  });
  it('answers outside without looking at the disk', async () => {
    const d = deps();
    expect(await resolveCandidates('/root', ['/etc/passwd', '~/x.ts', '/rootx/a.ts', '/root/../etc/passwd', '~'], d))
      .toEqual([{ kind: 'outside' }, { kind: 'outside' }, { kind: 'outside' }, { kind: 'outside' }, { kind: 'outside' }]);
    expect(d.kind).not.toHaveBeenCalled();
    expect(d.files).not.toHaveBeenCalled();
  });
  it('does not resolve a relative path that climbs out', async () => {
    expect(await one('../README.md')).toBeNull();
    expect(await one('packages/../../x')).toBeNull();
  });
  it('keeps the order and fetches the file list once', async () => {
    const d = deps();
    expect(await resolveCandidates('/root', ['Board.tsx', 'bad name', 'Panel.tsx', 'README.md'], d)).toEqual([
      { kind: 'file', path: 'packages/web/src/Board.tsx' }, null, { kind: 'file', path: 'packages/web/src/Panel.tsx' }, { kind: 'file', path: 'README.md' },
    ]);
    expect(d.files).toHaveBeenCalledTimes(1);
  });
});
