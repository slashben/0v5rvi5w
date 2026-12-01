// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';
import type { PanelItem } from '@0v5rvi5w/core';

vi.mock('./api', () => ({
  fetchTranscript: vi.fn(),
  markSeen: vi.fn(async () => {}),
  jump: vi.fn(async () => ({ ok: true })),
  answerAsk: vi.fn(async () => ({ ok: true })),
  sendPrompt: vi.fn(async () => ({ ok: true })),
  fetchCommands: vi.fn(async () => ({ commands: [], available: false })),
  interrupt: vi.fn(async () => ({ ok: true })),
}));
import * as api from './api';
import { Panel } from './Panel';

const view: SessionView = {
  key: '1', name: 'n', cwd: '/a/b', folder: 'b', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 0, stateSince: 0, rev: 1,
  control: 'none', asks: [], awaitingAnswer: false,
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.mocked(api.markSeen).mockClear(); vi.mocked(api.jump).mockClear(); });

describe('Panel', () => {
  it('review focus 5: a message containing <script>alert(1)</script><b>x</b> renders as literal text', async () => {
    const evil = '<script>alert(1)</script><b>x</b>';
    const items: PanelItem[] = [
      { kind: 'user', id: 'u', at: 1, text: evil },
      { kind: 'tool', id: 't', at: 2, tool: { name: 'Bash', summary: evil, input: { c: evil }, result: evil } },
    ];
    vi.mocked(api.fetchTranscript).mockResolvedValue(items);
    const { container } = render(<Panel view={view} now={Date.now()} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText(evil, { exact: false }).length).toBeGreaterThan(0));
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
  });

  it('shows the reason when jump fails', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    vi.mocked(api.jump).mockResolvedValueOnce({ ok: false, reason: 'window not found' });
    render(<Panel view={view} now={Date.now()} onClose={() => {}} />);
    fireEvent.click(screen.getByText('Jump to terminal'));
    await waitFor(() => expect(screen.getByText('window not found')).toBeTruthy());
  });

  const done = { ...view, state: 'done-unseen' as const, column: 'waiting' as const };

  it('C1: done-unseen in a visible but unfocused page is not marked seen; a focus event marks it once', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    let focused = false;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
    render(<Panel view={done} now={Date.now()} onClose={() => {}} />);
    await Promise.resolve();
    expect(api.markSeen).not.toHaveBeenCalled();
    focused = true;
    fireEvent.focus(window);
    await waitFor(() => expect(api.markSeen).toHaveBeenCalledTimes(1));
    expect(api.markSeen).toHaveBeenCalledWith('1');
  });

  it('C1: done-unseen in a visible, focused page is marked seen', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    render(<Panel view={done} now={Date.now()} onClose={() => {}} />);
    await waitFor(() => expect(api.markSeen).toHaveBeenCalledWith('1'));
  });

  it('C2: a failed jump does not mark the session seen', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    vi.mocked(api.jump).mockResolvedValueOnce({ ok: false, reason: 'window not found' });
    render(<Panel view={view} now={Date.now()} onClose={() => {}} />);
    fireEvent.click(screen.getByText('Jump to terminal'));
    await waitFor(() => expect(screen.getByText('window not found')).toBeTruthy());
    expect(api.markSeen).not.toHaveBeenCalled();
  });

  it('C2: a successful jump marks the session seen', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    vi.mocked(api.jump).mockResolvedValueOnce({ ok: true });
    render(<Panel view={view} now={Date.now()} onClose={() => {}} />);
    fireEvent.click(screen.getByText('Jump to terminal'));
    await waitFor(() => expect(api.markSeen).toHaveBeenCalledWith('1'));
  });

  it('renders an AskCard per ask and the prompt box', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    const mk = (id: string, tool: string) => ({ id, kind: 'permission' as const, tool, summary: 's', input: {}, suggestions: [], at: 1 });
    const v = { ...view, state: 'blocked' as const, control: 'tmux' as const, asks: [mk('a1', 'Bash'), mk('a2', 'Edit')], awaitingAnswer: true };
    render(<Panel view={v} now={Date.now()} onClose={() => {}} />);
    expect(screen.getByText('Permission: Bash')).toBeTruthy();
    expect(screen.getByText('Permission: Edit')).toBeTruthy();
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.getByText('control: tmux')).toBeTruthy();
  });
  it('command output is labelled as output and shown as plain text', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([
      { kind: 'user', id: 'u', at: 1, text: '/model fable' },
      { kind: 'output', id: 'o', at: 2, text: 'Set model to `Fable 5.2` **now**' },
    ]);
    const { container } = render(<Panel view={view} now={0} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('/model fable')).toBeTruthy());
    const out = container.querySelector('.item.output')!;
    expect(out.querySelector('.who')!.textContent).toBe('output');
    expect(out.querySelector('.text')!.textContent).toBe('Set model to `Fable 5.2` **now**');
    expect(out.querySelector('code, strong')).toBeNull();
  });

  it('shows the model name in the header, with the raw ID as its title', () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    const { container } = render(<Panel view={{ ...view, model: 'claude-opus-5-5' }} now={0} onClose={() => {}} />);
    const el = container.querySelector('.panel-meta .model')!;
    expect(el.textContent).toBe('Opus 5.5');
    expect(el.getAttribute('title')).toBe('claude-opus-5-5');
    expect(container.querySelector('.panel-meta .jumpbtn')).not.toBeNull();
  });

  it('shows no model element when the model is unknown', () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    const { container } = render(<Panel view={view} now={0} onClose={() => {}} />);
    expect(container.querySelector('.model')).toBeNull();
  });
});
