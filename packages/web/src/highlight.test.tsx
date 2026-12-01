// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import { highlightLines, languageOf, MAX_HIGHLIGHT_BYTES, MAX_HIGHLIGHT_LINES, splitLines } from './highlight';

afterEach(cleanup);
const draw = (lines: ReturnType<typeof highlightLines>) =>
  render(<div>{lines.map((l, i) => <div class="row" key={i}>{l}</div>)}</div>).container;

describe('splitLines', () => {
  it('handles a final newline, none, and CRLF', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\nb')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb\r\n')).toEqual(['a', 'b']);
    expect(splitLines('a\n\nb\n\n')).toEqual(['a', '', 'b', '']);
    expect(splitLines('')).toEqual([]);
  });
});

describe('languageOf', () => {
  it('maps extensions and well-known names', () => {
    expect(languageOf('a/b.ts')).toBe('typescript');
    expect(languageOf('a/b.TSX')).toBe('typescript');
    expect(languageOf('x.py')).toBe('python');
    expect(languageOf('pkg/Makefile')).toBe('makefile');
    expect(languageOf('x.unknownext')).toBeUndefined();
    expect(languageOf('noext')).toBeUndefined();
  });
});

describe('highlightLines', () => {
  it('gives one entry per line with token classes', () => {
    const text = 'const a = 1;\nlet b;\n';
    const c = draw(highlightLines(text, 'x.ts', text.length));
    const rows = c.querySelectorAll('.row');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.hljs-keyword')!.textContent).toBe('const');
    expect(rows[0].textContent).toBe('const a = 1;');
    expect(rows[1].textContent).toBe('let b;');
  });
  it('keeps a token that spans lines on every line', () => {
    const text = '/* one\n   two\n   three */\nconst a = 1;';
    const rows = draw(highlightLines(text, 'x.ts', text.length)).querySelectorAll('.row');
    expect(rows).toHaveLength(4);
    for (const i of [0, 1, 2]) expect(rows[i].querySelector('.hljs-comment')).toBeTruthy();
    expect(rows[1].textContent).toBe('   two');
    expect(rows[3].querySelector('.hljs-comment')).toBeNull();
  });
  it('is plain text for an unknown language and above the limits', () => {
    expect(highlightLines('const a = 1;', 'x.unknownext', 12)).toEqual(['const a = 1;']);
    expect(highlightLines('const a = 1;', 'x.ts', MAX_HIGHLIGHT_BYTES + 1)).toEqual(['const a = 1;']);
    const many = 'let a;\n'.repeat(MAX_HIGHLIGHT_LINES + 1);
    const out = highlightLines(many, 'x.ts', many.length);
    expect(out).toHaveLength(MAX_HIGHLIGHT_LINES + 1);
    expect(out.every(l => typeof l === 'string')).toBe(true);
    const ok = 'let a;\n'.repeat(MAX_HIGHLIGHT_LINES);
    expect(typeof highlightLines(ok, 'x.ts', ok.length)[0]).not.toBe('string');
  });
  it('never produces markup from file content', () => {
    const text = '<script>alert(1)</script>\n<b>x</b>';
    for (const name of ['x.html', 'x.ts', 'x.txt']) {
      const c = draw(highlightLines(text, name, text.length));
      expect(c.querySelector('script')).toBeNull();
      expect(c.querySelector('b')).toBeNull();
      expect(c.textContent).toBe('<script>alert(1)</script><b>x</b>');
    }
  });
});
