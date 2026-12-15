// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';
import type { RestoreView } from '@0v5rvi5w/service/history';

const mk = (key: string): SessionView => ({
  key, name: key, cwd: '/w/' + key, folder: key, kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 5, stateSince: 5, rev: 1, control: 'none', asks: [], awaitingAnswer: false, color: 0, background: [], held: false,
});
let push: (v: SessionView[]) => void = () => {};
vi.mock('./api', () => ({
  subscribe: (onViews: (v: SessionView[]) => void) => { push = onViews; return () => {}; },
  fetchRestoreList: vi.fn(),
  forgetRestore: vi.fn(async () => ({ ok: true })),
  resumeSession: vi.fn(async () => ({ ok: true })),
  fetchTranscript: vi.fn(() => new Promise(() => {})),
  markSeen: vi.fn(async () => {}),
  fetchCommands: vi.fn(async () => ({ commands: [], available: false })),
  fetchSettings: vi.fn(async () => undefined),
}));
import * as api from './api';
import { Board } from './Board';

const restorable: RestoreView = { home: '/h', sessions: [{ sessionId: 'a', restorable: true, cwd: '/h/w', name: 'alpha-old', lastPrompt: 'p', lastActive: 1 }] };
const dialog = () => screen.queryByRole('dialog', { name: 'Restore last sessions?' });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear() };
}
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.mocked(api.fetchRestoreList).mockResolvedValue(restorable);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); history.replaceState(null, '', '#/'); });

describe('Board restore prompt', () => {
  it('does not ask before the first sessions event', async () => {
    render(<Board />);
    await flush();
    expect(api.fetchRestoreList).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it('opens when the first event has no sessions and a row is restorable', async () => {
    render(<Board />);
    act(() => push([]));
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(screen.getByText('alpha-old')).toBeTruthy();
  });

  it('does not ask when the first event has sessions', async () => {
    render(<Board />);
    act(() => push([mk('x')]));
    await flush();
    expect(api.fetchRestoreList).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it('does not open when every row is unrestorable, or the list is empty', async () => {
    vi.mocked(api.fetchRestoreList).mockResolvedValueOnce({ home: '/h', sessions: [{ sessionId: 'z', restorable: false, reason: 'session not found' }] });
    const first = render(<Board />);
    act(() => push([]));
    await flush();
    expect(api.fetchRestoreList).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    first.unmount();
    vi.mocked(api.fetchRestoreList).mockResolvedValueOnce({ home: '/h', sessions: [] });
    render(<Board />);
    act(() => push([]));
    await flush();
    expect(dialog()).toBeNull();
  });

  it('asks again when the board becomes empty', async () => {
    render(<Board />);
    act(() => push([mk('x')]));
    act(() => push([]));
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(api.fetchRestoreList).toHaveBeenCalledTimes(1);
  });

  it('staying empty does not ask again, and closing the dialog does not reopen it', async () => {
    render(<Board />);
    act(() => push([]));
    await waitFor(() => expect(dialog()).not.toBeNull());
    act(() => screen.getByRole('button', { name: 'Not now' }).click());
    expect(dialog()).toBeNull();
    act(() => push([]));
    await flush();
    expect(api.fetchRestoreList).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it('ignores an answer that arrives after sessions appeared', async () => {
    let resolve!: (v: RestoreView) => void;
    vi.mocked(api.fetchRestoreList).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    render(<Board />);
    act(() => push([]));
    act(() => push([mk('x')]));
    await act(async () => { resolve(restorable); await Promise.resolve(); });
    expect(dialog()).toBeNull();
  });
});
