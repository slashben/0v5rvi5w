// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';

vi.mock('./api', () => ({ fetchTree: vi.fn() }));
import * as api from './api';
import { Tree } from './Tree';

type Listing = { entries: { name: string; type: 'dir' | 'file'; ignored?: true }[]; more: number };
const FS: Record<string, Listing> = {
  '': { entries: [{ name: 'a', type: 'dir' }, { name: 'top.ts', type: 'file' }], more: 0 },
  'a': { entries: [{ name: 'b', type: 'dir' }, { name: 'x.ts', type: 'file' }], more: 0 },
  'a/b': { entries: [{ name: 'c.ts', type: 'file' }], more: 0 },
};
const dirsAsked = () => vi.mocked(api.fetchTree).mock.calls.map(c => c[1]);

beforeEach(() => {
  vi.mocked(api.fetchTree).mockReset();
  vi.mocked(api.fetchTree).mockImplementation(async (_root, dir) => FS[dir]);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe('Tree', () => {
  it('lists the root and fetches a folder only when it is expanded', async () => {
    render(<Tree root="/w" all={false} refresh={0} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('top.ts')).toBeTruthy());
    expect(dirsAsked()).toEqual(['']);
    expect(screen.queryByText('x.ts')).toBeNull();
    fireEvent.click(screen.getByText('a'));
    await waitFor(() => expect(screen.getByText('x.ts')).toBeTruthy());
    expect(dirsAsked()).toEqual(['', 'a']);
    expect(api.fetchTree).toHaveBeenLastCalledWith('/w', 'a', false);
    fireEvent.click(screen.getByText('a'));
    expect(screen.queryByText('x.ts')).toBeNull();
  });

  it('opens a file with its full path', async () => {
    const onOpen = vi.fn();
    render(<Tree root="/w" all={false} refresh={0} reveal="a/b/c.ts" onOpen={onOpen} />);
    await waitFor(() => expect(screen.getByText('c.ts')).toBeTruthy());
    fireEvent.click(screen.getByText('c.ts'));
    expect(onOpen).toHaveBeenCalledWith('a/b/c.ts');
  });

  it('reveals a path: expands its folders, marks it and scrolls to it', async () => {
    render(<Tree root="/w" all={false} refresh={0} reveal="a/b/c.ts" selected="a/b/c.ts" onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('c.ts')).toBeTruthy());
    expect(dirsAsked().sort()).toEqual(['', 'a', 'a/b']);
    const row = screen.getByText('c.ts').closest('.tree-row')!;
    expect(row.className).toContain('selected');
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
  });

  it('reveals a folder by expanding it too', async () => {
    render(<Tree root="/w" all={false} refresh={0} reveal="a/b" revealDir onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('c.ts')).toBeTruthy());
  });

  it('leaves the tree alone when the revealed file is not listed', async () => {
    render(<Tree root="/w" all={false} refresh={0} reveal="zz/hidden.ts" onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('top.ts')).toBeTruthy());
    expect(screen.queryByText('hidden.ts')).toBeNull();
  });

  it('asks again with all, and dims ignored entries', async () => {
    vi.mocked(api.fetchTree).mockImplementation(async (_r, dir, all) =>
      (dir === '' && all ? { entries: [{ name: 'node_modules', type: 'dir', ignored: true }, { name: 'top.ts', type: 'file' }], more: 0 } : FS[dir]));
    const { rerender } = render(<Tree root="/w" all={false} refresh={0} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('top.ts')).toBeTruthy());
    rerender(<Tree root="/w" all={true} refresh={0} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('node_modules')).toBeTruthy());
    expect(api.fetchTree).toHaveBeenLastCalledWith('/w', '', true);
    expect(screen.getByText('node_modules').closest('.tree-row')!.className).toContain('ignored');
    expect(screen.getByText('top.ts').closest('.tree-row')!.className).not.toContain('ignored');
  });

  it('fetches the open folders again on refresh', async () => {
    const { rerender } = render(<Tree root="/w" all={false} refresh={0} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('top.ts')).toBeTruthy());
    fireEvent.click(screen.getByText('a'));
    await waitFor(() => expect(screen.getByText('x.ts')).toBeTruthy());
    vi.mocked(api.fetchTree).mockClear();
    FS['a'] = { entries: [{ name: 'new.ts', type: 'file' }], more: 0 };
    rerender(<Tree root="/w" all={false} refresh={1} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('new.ts')).toBeTruthy());
    expect(dirsAsked().sort()).toEqual(['', 'a']);
    FS['a'] = { entries: [{ name: 'b', type: 'dir' }, { name: 'x.ts', type: 'file' }], more: 0 };
  });

  it('says when a folder has more entries than are shown', async () => {
    vi.mocked(api.fetchTree).mockResolvedValue({ entries: [{ name: 'f', type: 'file' }], more: 12 });
    render(<Tree root="/w" all={false} refresh={0} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('12 more not shown')).toBeTruthy());
  });

  it('shows a folder that cannot be listed as empty, without failing', async () => {
    vi.mocked(api.fetchTree).mockImplementation(async (_r, dir) => (dir === 'a' ? undefined : FS[dir]));
    render(<Tree root="/w" all={false} refresh={0} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('a')).toBeTruthy());
    fireEvent.click(screen.getByText('a'));
    await waitFor(() => expect(screen.getByText('Could not list this folder')).toBeTruthy());
  });
});
