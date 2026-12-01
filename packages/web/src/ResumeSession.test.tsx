// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { ResumeList } from '@0v5rvi5w/service/history';

vi.mock('./api', () => ({
  fetchResumeList: vi.fn(),
  resumeSession: vi.fn(),
}));
import * as api from './api';
import { ResumeSession } from './ResumeSession';

const NOW = Date.now();
const list: ResumeList = {
  home: '/h',
  models: ['opus', 'fable', 'sonnet', 'haiku'],
  workspaces: [
    {
      cwd: '/h/w/a', lastActive: NOW - 2 * 3600_000, sessions: [
        { sessionId: 'a1', configDir: '/h/.claude-personal', name: 'issue-14-fix', title: 'ignored', lastPrompt: 'merge to main', model: 'claude-opus-5-5', lastActive: NOW - 2 * 3600_000 },
        { sessionId: 'a2', configDir: '/h/.claude', title: 'SUB analysis', lastPrompt: 'hub readme', lastActive: NOW - 3 * 86400_000 },
        { sessionId: 'a3', configDir: '/h/.claude', lastPrompt: 'run the build', lastActive: NOW - 4 * 86400_000 },
      ],
    },
    { cwd: '/h/w/b', lastActive: NOW - 5 * 86400_000, sessions: [
      { sessionId: 'b1', configDir: '/h/.claude', name: 'bee', lastPrompt: 'b prompt', lastActive: NOW - 5 * 86400_000 },
    ] },
  ],
};

beforeEach(() => {
  vi.mocked(api.fetchResumeList).mockResolvedValue(list);
  vi.mocked(api.resumeSession).mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const ws = () => screen.getByLabelText('Workspace') as HTMLInputElement;
const radios = () => screen.queryAllByRole('radio') as HTMLInputElement[];
const loaded = () => waitFor(() => expect(radios().length).toBeGreaterThan(0));

describe('ResumeSession', () => {
  it('starts on the newest workspace, its sessions newest first, the first selected', async () => {
    render(<ResumeSession onClose={() => {}} />);
    await loaded();
    expect(ws().value).toBe('~/w/a');
    expect(radios().map(r => r.value)).toEqual(['a1', 'a2', 'a3']);
    expect(radios()[0].checked).toBe(true);
  });

  it('review focus 4: a workspace passed in with a trailing slash is chosen', async () => {
    render(<ResumeSession initialCwd="/h/w/b/" onClose={() => {}} />);
    await loaded();
    expect(radios().map(r => r.value)).toEqual(['b1']);
  });

  it('typing another workspace switches the rows; an unknown one shows none and disables Resume', async () => {
    render(<ResumeSession onClose={() => {}} />);
    await loaded();
    fireEvent.input(ws(), { target: { value: '~/w/b' } });
    expect(radios().map(r => r.value)).toEqual(['b1']);
    expect(radios()[0].checked).toBe(true);
    fireEvent.input(ws(), { target: { value: '/h/w/zzz' } });
    expect(radios()).toHaveLength(0);
    expect(screen.getByText('No closed sessions here.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('labels rows by name, else title, else untitled, with the prompt and config folder', async () => {
    render(<ResumeSession onClose={() => {}} />);
    await loaded();
    expect(screen.getByText('issue-14-fix')).toBeTruthy();
    expect(screen.queryByText('ignored')).toBeNull();
    expect(screen.getByText('SUB analysis')).toBeTruthy();
    expect(screen.getByText('(untitled)')).toBeTruthy();
    expect(screen.getByText('merge to main')).toBeTruthy();
    expect(screen.getByText('~/.claude-personal')).toBeTruthy();
    expect(screen.getByText('2h ago')).toBeTruthy();
  });

  it("the model starts at the session's own, then the aliases", async () => {
    render(<ResumeSession onClose={() => {}} />);
    await loaded();
    const sel = screen.getByLabelText('Model') as HTMLSelectElement;
    expect(sel.value).toBe('');
    expect([...sel.options].map(o => o.value)).toEqual(['', 'opus', 'fable', 'sonnet', 'haiku']);
    expect(sel.options[0].textContent).toContain('claude-opus-5-5');
    fireEvent.click(radios()[1]);
    expect(sel.options[0].textContent).not.toContain('claude-opus-5-5');
  });

  it('Resume posts the session and model and closes on ok', async () => {
    const onClose = vi.fn();
    render(<ResumeSession onClose={onClose} />);
    await loaded();
    fireEvent.click(radios()[1]);
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'sonnet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(api.resumeSession).toHaveBeenCalledWith({ sessionId: 'a2', model: 'sonnet' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows Resuming… while pending and keeps the dialog on a refusal', async () => {
    let finish!: (v: { ok: false; reason: string }) => void;
    vi.mocked(api.resumeSession).mockReturnValue(new Promise(r => { finish = r; }));
    const onClose = vi.fn();
    render(<ResumeSession onClose={onClose} />);
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.getByRole('button', { name: 'Resuming…' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resuming…' }));
    expect(api.resumeSession).toHaveBeenCalledTimes(1);
    finish({ ok: false, reason: 'session is already running' });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('session is already running'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Esc and Cancel close; a failed list shows service unreachable', async () => {
    const onClose = vi.fn();
    render(<ResumeSession onClose={onClose} />);
    await loaded();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    cleanup();
    vi.mocked(api.fetchResumeList).mockResolvedValue(undefined);
    render(<ResumeSession onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('service unreachable'));
  });
});
