// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

vi.mock('./api', () => ({
  fetchGit: vi.fn(), fetchTree: vi.fn(), fetchFile: vi.fn(), fetchDiff: vi.fn(),
}));
import * as api from './api';
import { formatHash, parseHash, type Route } from './route';
import { Workspaces, workspacesOf } from './Workspaces';

const mk = (key: string, name: string, cwd: string, state: SessionView['state'] = 'idle'): SessionView => ({
  key, name, cwd, folder: cwd.split('/').pop()!, kind: 'interactive', state, column: 'idle',
  hooked: true, line: '', since: 5, stateSince: 5, rev: 1, control: 'none', asks: [], awaitingAnswer: false, color: 0, background: [], held: false,
});
const VIEWS = [mk('1', 'fix-quit', '/w/repo', 'working'), mk('2', 'review', '/w/repo'), mk('3', 'solo', '/w/alpha')];
const GIT = { repo: true as const, branch: 'main', head: true, changed: [{ path: 'src/a.ts', status: 'M' as const }, { path: 'newdir/', status: '?' as const }], more: 0 };
const WS: Route = { tab: 'workspaces' };
const at = (root: string): Route => ({ tab: 'workspaces', root });
const show = (route: Route, views = VIEWS, hidden = false, onOpenSession = vi.fn()) =>
  render(<Workspaces views={views} route={route} hidden={hidden} onOpenSession={onOpenSession} />);

beforeEach(() => {
  for (const f of Object.values(api)) vi.mocked(f as never as ReturnType<typeof vi.fn>).mockReset();
  vi.mocked(api.fetchGit).mockResolvedValue(GIT);
  vi.mocked(api.fetchTree).mockResolvedValue({ entries: [{ name: 'f.ts', type: 'file' }], more: 0 });
  vi.mocked(api.fetchFile).mockResolvedValue({ kind: 'text', text: 'hello\n', size: 6 });
  vi.mocked(api.fetchDiff).mockResolvedValue({ diff: '@@ -1 +1 @@\n-a\n+b\n', truncated: false });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.useRealTimers(); history.replaceState(null, '', '#/'); });

describe('workspacesOf', () => {
  it('gives one workspace per folder, ordered by folder name', () => {
    const w = workspacesOf(VIEWS);
    expect(w.map(x => x.cwd)).toEqual(['/w/alpha', '/w/repo']);
    expect(w[1].sessions.map(s => s.key)).toEqual(['1', '2']);
    expect(w[1].folder).toBe('repo');
  });
});

describe('Workspaces', () => {
  it('lists workspaces collapsed and asks nothing until one is expanded', () => {
    show(WS);
    expect(screen.getByText('alpha')).toBeTruthy();
    expect(screen.getByText('repo').getAttribute('title') ?? screen.getByText('repo').closest('[title]')!.getAttribute('title')).toBe('/w/repo');
    expect(api.fetchGit).not.toHaveBeenCalled();
    expect(screen.getByText('Choose a file.')).toBeTruthy();
  });

  it('a session held by its background agents reads as working, not done', async () => {
    show(WS, [{ ...mk('1', 'fix-quit', '/w/repo', 'done-unseen'), column: 'working', held: true }, mk('2', 'review', '/w/repo', 'done-unseen')]);
    fireEvent.click(screen.getByText('repo'));
    await waitFor(() => expect(screen.getByText('fix-quit')).toBeTruthy());
    expect(screen.getByText('fix-quit').closest('.ws-session')!.querySelector('.ws-state')!.textContent).toBe('working');
    expect(screen.getByText('review').closest('.ws-session')!.querySelector('.ws-state')!.textContent).toBe('done');
  });

  it('an expanded workspace shows sessions, branch, changes and files', async () => {
    show(WS);
    fireEvent.click(screen.getByText('repo'));
    await waitFor(() => expect(screen.getByText('Changed (2)')).toBeTruthy());
    expect(api.fetchGit).toHaveBeenCalledWith('/w/repo');
    expect(screen.getByText('fix-quit')).toBeTruthy();
    expect(screen.getByText('review')).toBeTruthy();
    expect(screen.getByText(/main/)).toBeTruthy();
    expect(screen.getByText('src/a.ts')).toBeTruthy();
    expect(screen.getByText('Files')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('f.ts')).toBeTruthy());
  });

  it('an open workspace offers Resume… for its folder', async () => {
    const onResume = vi.fn();
    render(<Workspaces views={VIEWS} route={at('/w/repo')} hidden={false} onOpenSession={() => {}} onResume={onResume} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume…' }));
    expect(onResume).toHaveBeenCalledWith('/w/repo');
  });

  it('the workspace in the address is expanded', async () => {
    show(at('/w/repo'));
    await waitFor(() => expect(screen.getByText('Changed (2)')).toBeTruthy());
    expect(screen.queryByText('solo')).toBeNull();
  });

  it('a folder that is not a repository has no branch and no Changed list', async () => {
    vi.mocked(api.fetchGit).mockResolvedValue({ repo: false });
    show(at('/w/alpha'));
    await waitFor(() => expect(screen.getByText('f.ts')).toBeTruthy());
    expect(screen.queryByText(/Changed/)).toBeNull();
    expect(screen.queryByText(/⎇/)).toBeNull();
  });

  it('a session row opens that session', async () => {
    const onOpen = vi.fn();
    show(at('/w/repo'), VIEWS, false, onOpen);
    fireEvent.click(await screen.findByText('review'));
    expect(onOpen).toHaveBeenCalledWith('2');
  });

  it('a changed file opens as a diff without adding a history step', async () => {
    show(at('/w/repo'));
    const n = history.length;
    fireEvent.click(await screen.findByText('src/a.ts'));
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w/repo', path: 'src/a.ts', view: 'diff' });
    expect(history.length).toBe(n);
    fireEvent.click(screen.getByText('newdir/'));
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w/repo', dir: 'newdir' });
  });

  it('a tree file opens as a file', async () => {
    show(at('/w/repo'));
    fireEvent.click(await screen.findByText('f.ts'));
    expect(location.hash).toBe(formatHash({ tab: 'workspaces', root: '/w/repo', path: 'f.ts' }));
  });

  it('says how many changes are not listed', async () => {
    vi.mocked(api.fetchGit).mockResolvedValue({ ...GIT, more: 7 });
    show(at('/w/repo'));
    expect(await screen.findByText('Changed (9)')).toBeTruthy();
    expect(screen.getByText('and 7 more')).toBeTruthy();
  });

  it('show all asks the tree for ignored entries', async () => {
    show(at('/w/repo'));
    await screen.findByText('f.ts');
    fireEvent.click(screen.getByRole('switch', { name: 'show all' }));
    await waitFor(() => expect(api.fetchTree).toHaveBeenLastCalledWith('/w/repo', '', true));
  });

  it('polls the changed list while visible and expanded only', async () => {
    vi.useFakeTimers();
    const r = show(at('/w/repo'));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.fetchGit).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.fetchGit).toHaveBeenCalledTimes(2);
    r.rerender(<Workspaces views={VIEWS} route={at('/w/repo')} hidden={true} onOpenSession={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(api.fetchGit).toHaveBeenCalledTimes(2);
    r.rerender(<Workspaces views={VIEWS} route={at('/w/repo')} hidden={false} onOpenSession={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.fetchGit).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByText('repo'));
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(api.fetchGit).toHaveBeenCalledTimes(3);
  });

  it('a workspace goes away with its last session, and an open file says so', async () => {
    const route: Route = { tab: 'workspaces', root: '/w/alpha', path: 'f.ts' };
    const r = show(route);
    await screen.findByText('solo');
    r.rerender(<Workspaces views={VIEWS.slice(0, 2)} route={route} hidden={false} onOpenSession={() => {}} />);
    expect(screen.queryByText('alpha')).toBeNull();
    expect(screen.getByText('This workspace has no running session any more.')).toBeTruthy();
  });

  it('opens the file named in the address, with the Diff switch when it is changed', async () => {
    show({ tab: 'workspaces', root: '/w/repo', path: 'src/a.ts', line: 1 });
    await waitFor(() => expect(screen.getByText('hello')).toBeTruthy());
    expect(api.fetchFile).toHaveBeenCalledWith('/w/repo', 'src/a.ts');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Diff' })).toBeTruthy());
    cleanup();
    show({ tab: 'workspaces', root: '/w/repo', path: 'f.ts' });
    await waitFor(() => expect(screen.getByText('hello')).toBeTruthy());
    await screen.findByText('Changed (2)');
    expect(screen.queryByRole('button', { name: 'Diff' })).toBeNull();
  });

  it('Refresh re-reads the file, the changed list and the tree', async () => {
    show({ tab: 'workspaces', root: '/w/repo', path: 'f.ts' });
    await waitFor(() => expect(screen.getByText('hello')).toBeTruthy());
    await screen.findByText('Changed (2)');
    const before = [api.fetchFile, api.fetchGit, api.fetchTree].map(f => vi.mocked(f).mock.calls.length);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      const after = [api.fetchFile, api.fetchGit, api.fetchTree].map(f => vi.mocked(f).mock.calls.length);
      expect(after.every((n, k) => n > before[k])).toBe(true);
    });
  });

  it('is hidden without being unmounted', () => {
    const { container } = show(WS, VIEWS, true);
    expect((container.querySelector('.workspaces') as HTMLElement).hidden).toBe(true);
  });
});
