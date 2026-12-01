// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';

vi.mock('./api', () => ({ fetchFile: vi.fn(), fetchDiff: vi.fn() }));
import * as api from './api';
import { parseHash } from './route';
import { Viewer, type ViewerProps } from './Viewer';

const text = (t: string) => ({ kind: 'text' as const, text: t, size: t.length });
const base: ViewerProps = { root: '/w', path: 'src/a.ts', hasHead: true, refresh: 0, onRefresh: () => {} };
const show = (over: Partial<ViewerProps> = {}) => render(<Viewer {...base} {...over} />);
const rows = (c: Element) => [...c.querySelectorAll('.code-row')];

beforeEach(() => {
  vi.mocked(api.fetchFile).mockReset();
  vi.mocked(api.fetchDiff).mockReset();
  vi.mocked(api.fetchFile).mockResolvedValue(text('one\ntwo\nthree\nfour\nfive\n'));
  vi.mocked(api.fetchDiff).mockResolvedValue({ diff: '@@ -1 +1 @@\n-a\n+b\n', truncated: false });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); history.replaceState(null, '', '#/'); });

describe('Viewer', () => {
  it('shows a text file with line numbers', async () => {
    const { container } = show();
    await waitFor(() => expect(rows(container)).toHaveLength(5));
    expect(api.fetchFile).toHaveBeenCalledWith('/w', 'src/a.ts');
    expect(rows(container)[1].querySelector('.ln')!.textContent).toBe('2');
    expect(rows(container)[1].querySelector('.lc')!.textContent).toBe('two');
    expect(screen.getByText('src/a.ts')).toBeTruthy();
  });

  it('marks a line and scrolls to it', async () => {
    const { container } = show({ line: 4 });
    await waitFor(() => expect(container.querySelectorAll('.code-row.marked')).toHaveLength(1));
    expect(container.querySelector('.code-row.marked .ln')!.textContent).toBe('4');
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'center' }));
  });

  it('marks a range', async () => {
    const { container } = show({ line: 2, endLine: 4 });
    await waitFor(() => expect(container.querySelectorAll('.code-row.marked')).toHaveLength(3));
  });

  it('numbers CRLF text and text without a final newline correctly', async () => {
    vi.mocked(api.fetchFile).mockResolvedValue(text('a\r\nb\r\nc'));
    const { container } = show({ path: 'x.txt' });
    await waitFor(() => expect(rows(container)).toHaveLength(3));
    expect(rows(container).map(r => r.querySelector('.lc')!.textContent)).toEqual(['a', 'b', 'c']);
  });

  it('shows the limit and error messages', async () => {
    const cases: [unknown, string][] = [
      [{ kind: 'binary', size: 9 }, 'Binary file, not shown'],
      [{ kind: 'too-large', size: 1_572_864 }, 'File is too large to show (1.5 MB)'],
      [{ kind: 'error', reason: 'File not found' }, 'File not found'],
      [{ kind: 'error', reason: 'Not a file' }, 'Not a file'],
      [{ kind: 'error', reason: 'Could not read the file' }, 'Could not read the file'],
    ];
    for (const [answer, copy] of cases) {
      vi.mocked(api.fetchFile).mockResolvedValue(answer as never);
      const r = show();
      await waitFor(() => expect(screen.getByText(copy)).toBeTruthy());
      r.unmount();
    }
  });

  it('offers File/Diff only for a changed, tracked file in a repository with a commit', async () => {
    const has = () => screen.queryByRole('button', { name: 'Diff' }) !== null;
    let r = show({ changed: 'M' });
    await waitFor(() => expect(has()).toBe(true));
    r.unmount();
    for (const over of [{}, { changed: '?' as const }, { changed: 'M' as const, hasHead: false }]) {
      r = show(over);
      await waitFor(() => expect(api.fetchFile).toHaveBeenCalled());
      expect(has()).toBe(false);
      r.unmount();
    }
  });

  it('shows the diff when asked, and switches through the address', async () => {
    history.replaceState(null, '', '#/workspaces?root=%2Fw&path=src%2Fa.ts&view=diff');
    const { container } = show({ changed: 'M', view: 'diff' });
    await waitFor(() => expect(container.querySelector('.diff-row.add')).toBeTruthy());
    expect(api.fetchDiff).toHaveBeenCalledWith('/w', 'src/a.ts');
    expect(api.fetchFile).not.toHaveBeenCalled();
    const n = history.length;
    fireEvent.click(screen.getByRole('button', { name: 'File' }));
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w', path: 'src/a.ts' });
    expect(history.length).toBe(n);
  });

  it('a deleted file is a diff only', async () => {
    const { container } = show({ changed: 'D' });
    await waitFor(() => expect(container.querySelector('.diff-row')).toBeTruthy());
    expect(api.fetchFile).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'File' })).toBeNull();
  });

  it('a diff that git cannot give shows the reason', async () => {
    vi.mocked(api.fetchDiff).mockResolvedValue({ kind: 'error', reason: 'File not found' });
    show({ changed: 'M', view: 'diff' });
    await waitFor(() => expect(screen.getByText('File not found')).toBeTruthy());
  });

  it('renders Markdown first, and the source when a line is given', async () => {
    vi.mocked(api.fetchFile).mockResolvedValue(text('# Title\n\nbody\n'));
    let r = show({ path: 'docs/a.md' });
    await waitFor(() => expect(r.container.querySelector('h1')!.textContent).toBe('Title'));
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(rows(r.container)).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Rendered' }));
    expect(r.container.querySelector('h1')).toBeTruthy();
    r.unmount();
    r = show({ path: 'docs/a.md', line: 3 });
    await waitFor(() => expect(rows(r.container)).toHaveLength(3));
    expect(r.container.querySelector('h1')).toBeNull();
  });

  it('links between Markdown files stay inside the workspace', async () => {
    vi.mocked(api.fetchFile).mockResolvedValue(text('[up](../b.md#L7) [in](sub/c%20d.md) [out](../../x.md) [top](#title) [web](https://e.example/)\n'));
    show({ path: 'docs/a.md' });
    const up = await screen.findByText('up');
    fireEvent.click(up);
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w', path: 'b.md', line: 7 });
    fireEvent.click(screen.getByText('in'));
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w', path: 'docs/sub/c d.md' });
    const out = screen.getByText('out');
    expect(out.tagName).toBe('SPAN');
    expect(out.getAttribute('title')).toBe("Outside this session's workspace");
    expect(screen.queryByText('top')).toBeNull();
    expect(screen.getByText('web').getAttribute('href')).toBe('https://e.example/');
  });

  it('Refresh re-reads, and a file that has gone shows the error', async () => {
    const onRefresh = vi.fn();
    const r = show({ onRefresh });
    await waitFor(() => expect(rows(r.container)).toHaveLength(5));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    vi.mocked(api.fetchFile).mockResolvedValue({ kind: 'error', reason: 'File not found' });
    r.rerender(<Viewer {...base} onRefresh={onRefresh} refresh={1} />);
    await waitFor(() => expect(screen.getByText('File not found')).toBeTruthy());
    expect(rows(r.container)).toHaveLength(0);
    expect(api.fetchFile).toHaveBeenCalledTimes(2);
  });

  it('ignores an answer for a file that is no longer the open one', async () => {
    let first!: (v: unknown) => void;
    vi.mocked(api.fetchFile).mockImplementationOnce(() => new Promise(res => { first = res; }) as never);
    const r = show({ path: 'slow.txt' });
    vi.mocked(api.fetchFile).mockResolvedValue(text('second\n'));
    r.rerender(<Viewer {...base} path="fast.txt" />);
    await waitFor(() => expect(screen.getByText('second')).toBeTruthy());
    first(text('first\n'));
    await new Promise(res => setTimeout(res, 0));
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.getByText('second')).toBeTruthy();
  });
});
