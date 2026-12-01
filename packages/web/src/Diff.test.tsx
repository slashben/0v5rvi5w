// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/preact';
import { Diff, parseDiff } from './Diff';

afterEach(cleanup);
const D = [
  'diff --git a/a.txt b/a.txt', 'index 111..222 100644', '--- a/a.txt', '+++ b/a.txt',
  '@@ -1,3 +1,4 @@ function x()', ' one', '-two', '+TWO', '+two and a half', ' three',
  '@@ -10,2 +11,2 @@', '--- not a header', '+++ also content', ' ten',
  '\\ No newline at end of file', '',
].join('\n');

describe('parseDiff', () => {
  it('drops the file header and numbers the lines of each hunk', () => {
    const l = parseDiff(D);
    expect(l.map(x => x.kind)).toEqual(['hunk', 'ctx', 'del', 'add', 'add', 'ctx', 'hunk', 'del', 'add', 'ctx', 'note']);
    expect(l[1]).toEqual({ kind: 'ctx', text: 'one', oldNo: 1, newNo: 1 });
    expect(l[2]).toEqual({ kind: 'del', text: 'two', oldNo: 2 });
    expect(l[3]).toEqual({ kind: 'add', text: 'TWO', newNo: 2 });
    expect(l[5]).toEqual({ kind: 'ctx', text: 'three', oldNo: 3, newNo: 4 });
    expect(l[6].text).toBe('@@ -10,2 +11,2 @@');
  });
  it('reads a content line that looks like a header as content', () => {
    const l = parseDiff(D);
    expect(l[7]).toEqual({ kind: 'del', text: '-- not a header', oldNo: 10 });
    expect(l[8]).toEqual({ kind: 'add', text: '++ also content', newNo: 11 });
    expect(l[9]).toEqual({ kind: 'ctx', text: 'ten', oldNo: 11, newNo: 12 });
  });
  it('keeps the no-newline marker as a note', () => {
    expect(parseDiff(D).at(-1)).toEqual({ kind: 'note', text: 'No newline at end of file' });
  });
  it('handles a hunk header without counts and CRLF content', () => {
    const l = parseDiff('@@ -1 +1 @@\n-a\r\n+b\r\n');
    expect(l.slice(1)).toEqual([{ kind: 'del', text: 'a', oldNo: 1 }, { kind: 'add', text: 'b', newNo: 1 }]);
  });
  it('says so for a binary file and for no difference', () => {
    expect(parseDiff('diff --git a/x b/x\nBinary files a/x and b/x differ\n')).toEqual([{ kind: 'note', text: 'Binary file, not shown' }]);
    expect(parseDiff('')).toEqual([{ kind: 'note', text: 'No changes against HEAD' }]);
  });
});

describe('Diff', () => {
  it('draws rows with both line numbers and marks a cut', () => {
    const { container } = render(<Diff diff={D} truncated={true} />);
    expect(container.querySelectorAll('.diff-row.add')).toHaveLength(3);
    expect(container.querySelectorAll('.diff-row.del')).toHaveLength(2);
    const ctx = container.querySelectorAll('.diff-row.ctx')[1];
    expect([...ctx.querySelectorAll('.ln')].map(e => e.textContent)).toEqual(['3', '4']);
    expect(screen.getByText('Diff is too large; the rest is not shown.')).toBeTruthy();
  });
  it('shows content as text', () => {
    const { container } = render(<Diff diff={'@@ -1 +1 @@\n+<script>x</script>\n'} truncated={false} />);
    expect(container.querySelector('script')).toBeNull();
    expect(screen.queryByText('Diff is too large; the rest is not shown.')).toBeNull();
  });
});
