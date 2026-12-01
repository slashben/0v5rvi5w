// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

const mk = (key: string, name: string): SessionView => ({
  key, name, cwd: '/w/' + name, folder: name + '-dir', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 5, stateSince: 5, rev: 1, control: 'none', asks: [], awaitingAnswer: false, color: 0,
});
vi.mock('./api', () => ({
  subscribe: (onViews: (v: SessionView[]) => void) => { onViews([mk('a', 'alpha'), mk('b', 'beta')]); return () => {}; },
  fetchTranscript: vi.fn((key: string) =>
    key === 'a' ? Promise.resolve([{ kind: 'user', id: 'u', at: 1, text: 'secret-from-A' }]) : new Promise(() => {})),
  markSeen: vi.fn(async () => {}),
  jump: vi.fn(async () => ({ ok: true })),
  fetchLaunchOptions: vi.fn(async () => undefined),
  launchSession: vi.fn(),
  browseFolder: vi.fn(),
  resolveFiles: vi.fn(async (_key: string, c: string[]) => c.map(() => null)),
}));
import { Board } from './Board';
import { navigate } from './route';

afterEach(() => { cleanup(); history.replaceState(null, '', '#/'); });

describe('Board', () => {
  it("switching the open session drops the previous session's transcript while the new fetch is pending", async () => {
    render(<Board />);
    fireEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText('secret-from-A')).toBeTruthy());
    fireEvent.click(screen.getByText('beta'));
    expect(screen.queryByText('secret-from-A')).toBeNull();
  });

  it('the New session button opens the form and Cancel removes it', () => {
    render(<Board />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a workspace label on the grouped board opens that workspace', () => {
    render(<Board />);
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'alpha-dir' }));
    expect(location.hash).toBe('#/workspaces?root=%2Fw%2Falpha');
  });

  describe('tabs', () => {
    const tab = (name: string) => screen.getByRole('tab', { name });

    it('shows Sessions by default', () => {
      const { container } = render(<Board />);
      expect(tab('Sessions').getAttribute('aria-selected')).toBe('true');
      expect(tab('Workspaces').getAttribute('aria-selected')).toBe('false');
      expect((container.querySelector('.main') as HTMLElement).hidden).toBe(false);
    });

    it('Workspaces hides the board without unmounting it, and loads the tab', async () => {
      const { container } = render(<Board />);
      fireEvent.click(screen.getByText('alpha'));
      await waitFor(() => expect(screen.getByText('secret-from-A')).toBeTruthy());
      const panel = container.querySelector('.panel');
      fireEvent.click(tab('Workspaces'));
      expect(location.hash).toBe('#/workspaces');
      expect(tab('Workspaces').getAttribute('aria-selected')).toBe('true');
      expect((container.querySelector('.main') as HTMLElement).hidden).toBe(true);
      await waitFor(() => expect(container.querySelector('.workspaces')).toBeTruthy());
      expect((container.querySelector('.workspaces') as HTMLElement).hidden).toBe(false);
      fireEvent.click(tab('Sessions'));
      expect(location.hash).toBe('#/');
      expect((container.querySelector('.main') as HTMLElement).hidden).toBe(false);
      expect(container.querySelector('.panel')).toBe(panel);
      expect(screen.getByText('secret-from-A')).toBeTruthy();
      expect((container.querySelector('.workspaces') as HTMLElement).hidden).toBe(true);
    });

    it('shows the group toggle only on Sessions', () => {
      render(<Board />);
      expect(screen.getByRole('switch')).toBeTruthy();
      fireEvent.click(tab('Workspaces'));
      expect(screen.queryByRole('switch')).toBeNull();
    });

    it('the Workspaces tab returns to the last place in it', () => {
      render(<Board />);
      act(() => navigate({ tab: 'workspaces', root: '/w/alpha', path: 'a.ts', line: 3 }));
      const there = location.hash;
      fireEvent.click(tab('Sessions'));
      expect(location.hash).toBe('#/');
      fireEvent.click(tab('Workspaces'));
      expect(location.hash).toBe(there);
    });

    it('opens on the tab named in the address', () => {
      history.replaceState(null, '', '#/workspaces');
      const { container } = render(<Board />);
      expect(tab('Workspaces').getAttribute('aria-selected')).toBe('true');
      expect((container.querySelector('.main') as HTMLElement).hidden).toBe(true);
    });
  });
});
