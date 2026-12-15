// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { RestoreView } from '@0v5rvi5w/service/history';

vi.mock('./api', () => ({
  resumeSession: vi.fn(),
  forgetRestore: vi.fn(),
}));
import * as api from './api';
import { RestoreSessions } from './RestoreSessions';

const NOW = Date.now();
const view: RestoreView = {
  home: '/h',
  sessions: [
    { sessionId: 'a', restorable: true, cwd: '/h/w/a', configDir: '/h/.claude', name: 'issue-14-fix', title: 't', lastPrompt: 'p', lastActive: NOW - 2 * 3600_000 },
    { sessionId: 'b', restorable: true, cwd: '/h/w/b', configDir: '/h/.claude', title: 'SUB analysis', lastPrompt: 'p', lastActive: NOW - 3 * 3600_000 },
    { sessionId: 'c', restorable: true, cwd: '/w/c', configDir: '/h/.claude', lastPrompt: 'p', lastActive: NOW - 4 * 3600_000 },
    { sessionId: 'd', restorable: false, reason: 'folder not found', cwd: '/h/tmp/x', title: 'gone', lastPrompt: 'p', lastActive: NOW - 5 * 3600_000 },
    { sessionId: 'e', restorable: false, reason: 'session not found' },
  ],
};

let onClose: ReturnType<typeof vi.fn>;
beforeEach(() => {
  onClose = vi.fn();
  vi.mocked(api.resumeSession).mockResolvedValue({ ok: true });
  vi.mocked(api.forgetRestore).mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const boxes = () => screen.getAllByRole('checkbox') as HTMLInputElement[];
const restoreBtn = () => screen.getByRole('button', { name: /^Restore/ }) as HTMLButtonElement;
const show = () => render(<RestoreSessions view={view} onClose={onClose} />);

describe('RestoreSessions', () => {
  it('lists rows with label, ~ folder and relative time; restorable ticked, others disabled with their reason', () => {
    show();
    expect(screen.getByText('issue-14-fix')).toBeTruthy();
    expect(screen.getByText('SUB analysis')).toBeTruthy();
    expect(screen.getAllByText('(untitled)')).toHaveLength(2);
    expect(screen.getByText('~/w/a')).toBeTruthy();
    expect(screen.getByText('2h ago')).toBeTruthy();
    expect(boxes().map(b => [b.checked, b.disabled])).toEqual([[true, false], [true, false], [true, false], [false, true], [false, true]]);
    expect(screen.getByText('folder not found')).toBeTruthy();
    expect(screen.getByText('session not found')).toBeTruthy();
  });

  it('reads "Restore N" with N ticked, updates on untick, disabled at 0', () => {
    show();
    expect(restoreBtn().textContent).toBe('Restore 3');
    fireEvent.click(boxes()[0]);
    expect(restoreBtn().textContent).toBe('Restore 2');
    fireEvent.click(boxes()[1]); fireEvent.click(boxes()[2]);
    expect(restoreBtn().textContent).toBe('Restore 0');
    expect(restoreBtn().disabled).toBe(true);
  });

  it('resumes ticked rows one at a time, in the listed order, with the session\'s own model', async () => {
    const resolvers: ((r: { ok: boolean }) => void)[] = [];
    vi.mocked(api.resumeSession).mockImplementation(() => new Promise(r => resolvers.push(r)));
    show();
    fireEvent.click(boxes()[1]);
    fireEvent.click(restoreBtn());
    await waitFor(() => expect(api.resumeSession).toHaveBeenCalledTimes(1));
    expect(api.resumeSession).toHaveBeenLastCalledWith({ sessionId: 'a', model: '' });
    expect(screen.getByText('starting…')).toBeTruthy();
    resolvers[0]({ ok: true });
    await waitFor(() => expect(api.resumeSession).toHaveBeenCalledTimes(2));
    expect(api.resumeSession).toHaveBeenLastCalledWith({ sessionId: 'c', model: '' });
    expect(screen.getByText('restored')).toBeTruthy();
    resolvers[1]({ ok: true });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('forgets unticked and unrestorable IDs on Restore, not failed ones', async () => {
    vi.mocked(api.resumeSession).mockImplementation(async ({ sessionId }) => (sessionId === 'c' ? { ok: false, reason: 'boom' } : { ok: true }));
    show();
    fireEvent.click(boxes()[1]);
    fireEvent.click(restoreBtn());
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy());
    expect(api.forgetRestore).toHaveBeenCalledTimes(1);
    expect(api.forgetRestore).toHaveBeenCalledWith(['b', 'd', 'e']);
  });

  it('stays open with a Close button when any restore failed', async () => {
    vi.mocked(api.resumeSession).mockResolvedValueOnce({ ok: false, reason: 'boom' });
    show();
    fireEvent.click(restoreBtn());
    await waitFor(() => expect(api.resumeSession).toHaveBeenCalledTimes(3));
    const close = await screen.findByRole('button', { name: 'Close' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalled();
  });

  it('Not now forgets every listed ID and closes', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(api.forgetRestore).toHaveBeenCalledWith(['a', 'b', 'c', 'd', 'e']);
    expect(onClose).toHaveBeenCalled();
  });

  it('Esc does the same as Not now', () => {
    show();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(api.forgetRestore).toHaveBeenCalledWith(['a', 'b', 'c', 'd', 'e']);
    expect(onClose).toHaveBeenCalled();
  });

  it('takes focus when it opens, so Esc works without clicking into it', () => {
    show();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });

  it('a click on the backdrop closes without forgetting anything', () => {
    const { container } = show();
    fireEvent.mouseDown(container.querySelector('.overlay')!);
    expect(onClose).toHaveBeenCalled();
    expect(api.forgetRestore).not.toHaveBeenCalled();
  });

  it('a double click on Restore starts one pass only', async () => {
    show();
    fireEvent.click(restoreBtn());
    fireEvent.click(restoreBtn());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.resumeSession).toHaveBeenCalledTimes(3);
    expect(api.forgetRestore).toHaveBeenCalledTimes(1);
  });
});
