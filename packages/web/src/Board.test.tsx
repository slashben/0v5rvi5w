// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

const mk = (key: string, name: string): SessionView => ({
  key, name, cwd: '/w/' + name, folder: name + '-dir', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 5, stateSince: 5, rev: 1, control: 'none', asks: [], awaitingAnswer: false, color: 0, background: [], held: false,
});
vi.mock('./api', () => ({
  subscribe: (onViews: (v: SessionView[]) => void) => { onViews([{ ...mk('a', 'alpha'), control: 'tmux' }, mk('b', 'beta')]); return () => {}; },
  fetchTranscript: vi.fn((key: string) =>
    key === 'a' ? Promise.resolve([{ kind: 'user', id: 'u', at: 1, text: 'secret-from-A' }]) : new Promise(() => {})),
  markSeen: vi.fn(async () => {}),
  fetchCommands: vi.fn(async () => ({ commands: [], available: false })),
  sendPrompt: vi.fn(),
  interrupt: vi.fn(),
  jump: vi.fn(async () => ({ ok: true })),
  fetchLaunchOptions: vi.fn(async () => undefined),
  launchSession: vi.fn(),
  browseFolder: vi.fn(),
  fetchResumeList: vi.fn(async () => ({ home: '/h', models: ['opus'], workspaces: [
    { cwd: '/w/beta', lastActive: 2, sessions: [{ sessionId: 'b1', configDir: '/h/.claude', name: 'old-beta', lastPrompt: 'p', lastActive: 2 }] },
    { cwd: '/w/alpha', lastActive: 1, sessions: [{ sessionId: 'a1', configDir: '/h/.claude', name: 'old-alpha', lastPrompt: 'p', lastActive: 1 }] },
  ] })),
  resumeSession: vi.fn(),
  fetchGit: vi.fn(async () => ({ repo: false })),
  fetchTree: vi.fn(async () => ({ entries: [], more: 0 })),
  resolveFiles: vi.fn(async (_key: string, c: string[]) => c.map(() => null)),
}));
import { Board } from './Board';
import { navigate } from './route';

// The test environment has no working localStorage (the page code treats that as "storage unavailable"), so the tests bring one.
function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear() };
}
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); history.replaceState(null, '', '#/'); vi.unstubAllGlobals(); delete document.documentElement.dataset.theme; });

describe('Board', () => {
  it('the theme button steps through the themes and remembers the choice', () => {
    render(<Board />);
    const btn = screen.getByRole('button', { name: 'theme: green' });
    expect(btn.textContent).toBe('green');
    fireEvent.click(btn);
    expect(btn.textContent).toBe('dark');
    expect(btn.getAttribute('aria-label')).toBe('theme: dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('0v5rvi5w.theme')).toBe('dark');
    fireEvent.click(btn);
    expect(btn.textContent).toBe('light');
    expect(localStorage.getItem('0v5rvi5w.theme')).toBe('light');
    fireEvent.click(btn);
    expect(btn.textContent).toBe('green');
    expect(document.documentElement.dataset.theme).toBe('green');
  });

  it('the theme button is shown on the Workspaces tab too', () => {
    render(<Board />);
    fireEvent.click(screen.getByRole('tab', { name: 'Workspaces' }));
    expect(screen.queryByText('group by workspace')).toBeNull();
    expect(screen.getByRole('button', { name: 'theme: green' })).toBeTruthy();
  });

  it('the board starts with the stored theme', () => {
    localStorage.setItem('0v5rvi5w.theme', 'light');
    render(<Board />);
    expect(screen.getByRole('button', { name: 'theme: light' }).textContent).toBe('light');
  });

  it("switching the open session drops the previous session's transcript while the new fetch is pending", async () => {
    render(<Board />);
    fireEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText('secret-from-A')).toBeTruthy());
    fireEvent.click(screen.getByText('beta'));
    expect(screen.queryByText('secret-from-A')).toBeNull();
  });

  it('the Resume… button opens the resume dialog and Cancel removes it', async () => {
    render(<Board />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume…' }));
    expect(screen.getByText('Resume session')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Workspace') as HTMLInputElement).value).toBe('/w/beta'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("a workspace's Resume… opens the dialog on that workspace", async () => {
    Element.prototype.scrollIntoView ??= () => {};
    const { container } = render(<Board />);
    act(() => navigate({ tab: 'workspaces', root: '/w/alpha' }));
    await waitFor(() => expect(container.querySelector('.ws-resume')).toBeTruthy());
    fireEvent.click(container.querySelector('.ws-resume')!);
    await waitFor(() => expect((screen.getByLabelText('Workspace') as HTMLInputElement).value).toBe('/w/alpha'));
    expect(screen.getByText('old-alpha')).toBeTruthy();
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

  describe('wide panel', () => {
    const isWide = (c: Element) => c.querySelector('.app')!.classList.contains('panel-wide');
    const openAlpha = () => {
      const r = render(<Board />);
      fireEvent.click(screen.getByText('alpha'));
      return r.container;
    };
    const textarea = (c: Element) => c.querySelector('textarea')!;
    const widen = (c: Element) => { fireEvent.mouseDown(c.querySelector('.panel-body')!); expect(isWide(c)).toBe(true); };

    it('opens narrow', () => {
      expect(isWide(openAlpha())).toBe(false);
    });

    it('a mouse press in the panel widens it', () => {
      widen(openAlpha());
    });

    it('focus in the prompt box widens it', () => {
      const c = openAlpha();
      fireEvent.focusIn(textarea(c));
      expect(isWide(c)).toBe(true);
    });

    it('a click on the board collapses it', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.click(c.querySelector('.board')!);
      expect(isWide(c)).toBe(false);
    });

    it('a mouse press on a box does not collapse before the click lands (layout must not move mid-click)', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.mouseDown(c.querySelector('.board .box')!);
      expect(isWide(c)).toBe(true);
    });

    it('clicking another box switches and collapses', () => {
      const c = openAlpha();
      widen(c);
      const beta = c.querySelector('.board')!.querySelectorAll('.name')[1] as HTMLElement;
      fireEvent.click(beta);
      expect(isWide(c)).toBe(false);
      expect(c.querySelector('.panel-title h2')!.textContent).toBe('beta');
    });

    it('clicking the header does not collapse', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Sessions' }));
      expect(isWide(c)).toBe(true);
    });

    it('Escape collapses when the prompt box is empty', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.keyDown(textarea(c), { key: 'Escape' });
      expect(isWide(c)).toBe(false);
      widen(c);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(isWide(c)).toBe(false);
    });

    it('Escape with text in the prompt box does not collapse', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.input(textarea(c), { target: { value: 'hi' } });
      fireEvent.keyDown(textarea(c), { key: 'Escape' });
      expect(isWide(c)).toBe(true);
    });

    it('Escape already handled (defaultPrevented) does not collapse', () => {
      const c = openAlpha();
      widen(c);
      const prevent = (e: Event) => e.preventDefault();
      document.addEventListener('keydown', prevent, true);
      try {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      } finally {
        document.removeEventListener('keydown', prevent, true);
      }
      expect(isWide(c)).toBe(true);
    });

    it('Escape in the New Session dialog closes only the dialog', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.click(screen.getByRole('button', { name: 'New session' }));
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(isWide(c)).toBe(true);
    });

    it('closing a wide panel and opening another opens it narrow', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
      fireEvent.click(screen.getByText('beta'));
      expect(isWide(c)).toBe(false);
    });

    it('typing in the panel after Escape widens it again', () => {
      const c = openAlpha();
      widen(c);
      fireEvent.keyDown(textarea(c), { key: 'Escape' });
      expect(isWide(c)).toBe(false);
      fireEvent.keyDown(textarea(c), { key: 'a' });
      expect(isWide(c)).toBe(true);
    });
  });
});
