// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

const mk = (key: string, name: string): SessionView => ({
  key, name, cwd: '/w/' + name, folder: name + '-dir', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 5, stateSince: 5, rev: 1, control: 'none', asks: [], awaitingAnswer: false,
});
vi.mock('./api', () => ({
  subscribe: (onViews: (v: SessionView[]) => void) => { onViews([mk('a', 'alpha'), mk('b', 'beta')]); return () => {}; },
  fetchTranscript: vi.fn((key: string) =>
    key === 'a' ? Promise.resolve([{ kind: 'user', id: 'u', at: 1, text: 'secret-from-A' }]) : new Promise(() => {})),
  markSeen: vi.fn(async () => {}),
  jump: vi.fn(async () => ({ ok: true })),
}));
import { Board } from './Board';

afterEach(cleanup);

describe('Board', () => {
  it("switching the open session drops the previous session's transcript while the new fetch is pending", async () => {
    render(<Board />);
    fireEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText('secret-from-A')).toBeTruthy());
    fireEvent.click(screen.getByText('beta'));
    expect(screen.queryByText('secret-from-A')).toBeNull();
  });
});
