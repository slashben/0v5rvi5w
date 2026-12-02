import { describe, expect, it } from 'vitest';
import { candidatesOf, isCandidate, toolFile } from './links';

describe('isCandidate', () => {
  it('accepts path-like spans', () => {
    for (const s of ['Board.tsx', 'packages/web/src/Board.tsx:42', 'src/a.ts#L3', 'docs/', 'Makefile/x', '/abs/path/a.ts:1-9', './a', '.gitignore', 'a.ts:3:7']) {
      expect(isCandidate(s), s).toBe(true);
    }
  });
  it('refuses everything else', () => {
    for (const s of ['npm run build', 'https://a.b/c.ts', 'mailto:a@b.co', 'foo', 'a'.repeat(301) + '.ts', '', 'x = y', 'a\tb.ts', '42', '...']) {
      expect(isCandidate(s), s).toBe(false);
    }
  });
  it('refuses a slash command, but not a path that only looks like one', () => {
    const isCommand = (n: string) => n === 'remote-control' || n === 'superpowers:brainstorming';
    expect(isCandidate('/remote-control', isCommand)).toBe(false);
    expect(isCandidate('/superpowers:brainstorming', isCommand)).toBe(false);
    expect(isCandidate('/etc', isCommand)).toBe(true);
    expect(isCandidate('/remote-control/a.ts', isCommand)).toBe(true);
    expect(isCandidate('/remote-control')).toBe(true);
  });
});

describe('candidatesOf', () => {
  it('takes code spans and file links, once each', () => {
    const md = 'See `src/a.ts:3` and `foo` and [doc](docs/x.md) and [web](https://e.example/a.ts) and `src/a.ts:3` again.\n\n- item `b.ts`\n\n| h |\n|---|\n| `c.ts` |\n\n> quote `d.ts`\n';
    expect(candidatesOf(md)).toEqual(['src/a.ts:3', 'docs/x.md', 'b.ts', 'c.ts', 'd.ts']);
  });
  it('skips fenced blocks, prose and plain text paths', () => {
    expect(candidatesOf('```\nsrc/a.ts\n`b.ts`\n```\n\nplain src/c.ts in prose and <code>d.ts</code>\n')).toEqual([]);
  });
  it('leaves out slash commands, in code spans and in links', () => {
    expect(candidatesOf('Run `/compact`, see [x](/compact) and `/etc/hosts`.', n => n === 'compact')).toEqual(['/etc/hosts']);
  });
  it('returns nothing for text without candidates', () => {
    expect(candidatesOf('')).toEqual([]);
    expect(candidatesOf('hello **world**')).toEqual([]);
  });
});

describe('toolFile', () => {
  it('finds the file of the file tools', () => {
    expect(toolFile({ name: 'Read', input: { file_path: '/w/repo/src/a.ts' } }, '/w/repo')).toEqual({ name: 'a.ts', path: 'src/a.ts' });
    expect(toolFile({ name: 'Edit', input: { file_path: '/w/repo/b.ts' } }, '/w/repo/')).toEqual({ name: 'b.ts', path: 'b.ts' });
    expect(toolFile({ name: 'Write', input: { file_path: '/w/repo/c d.ts' } }, '/w/repo')).toEqual({ name: 'c d.ts', path: 'c d.ts' });
    expect(toolFile({ name: 'NotebookEdit', input: { notebook_path: '/w/repo/n.ipynb' } }, '/w/repo')).toEqual({ name: 'n.ipynb', path: 'n.ipynb' });
  });
  it('gives no path for a file outside the folder', () => {
    expect(toolFile({ name: 'Read', input: { file_path: '/w/repo2/a.ts' } }, '/w/repo')).toEqual({ name: 'a.ts' });
    expect(toolFile({ name: 'Read', input: { file_path: '/w/repo/../x/a.ts' } }, '/w/repo')).toEqual({ name: 'a.ts' });
    expect(toolFile({ name: 'Read', input: { file_path: '/etc/passwd' } }, '/w/repo')).toEqual({ name: 'passwd' });
  });
  it('ignores other tools and bad input', () => {
    expect(toolFile({ name: 'Bash', input: { command: 'cat /w/repo/a.ts' } }, '/w/repo')).toBeUndefined();
    expect(toolFile({ name: 'Read', input: {} }, '/w/repo')).toBeUndefined();
    expect(toolFile({ name: 'Read', input: null }, '/w/repo')).toBeUndefined();
    expect(toolFile({ name: 'Read', input: { file_path: 'relative.ts' } }, '/w/repo')).toBeUndefined();
    expect(toolFile({ name: 'Read', input: { file_path: '/w/repo' } }, '/w/repo')).toBeUndefined();
  });
});
