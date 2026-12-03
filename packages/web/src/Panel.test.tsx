// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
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
  quitSession: vi.fn(async () => ({ ok: true })),
  connectRemote: vi.fn(async () => ({ ok: true })),
  resolveFiles: vi.fn(async (_key: string, c: string[]) => c.map(() => null)),
}));
import * as api from './api';
import { Panel } from './Panel';
import { formatHash, parseHash } from './route';

const view: SessionView = {
  key: '1', name: 'n', cwd: '/a/b', folder: 'b', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 0, stateSince: 0, rev: 1,
  control: 'none', asks: [], awaitingAnswer: false, color: 0, background: [], held: false,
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

  it('a background task notification is a dim event line, details on click', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([
      { kind: 'event', id: 'e', at: 1, text: 'Background command "Build" completed (exit code 0)', event: { status: 'completed', detail: 'Task: b1\nOutput: /tmp/b1.output' } },
      { kind: 'event', id: 'f', at: 2, text: 'Agent "Review" failed', event: { status: 'failed', detail: 'Task: a1' } },
    ]);
    const { container } = render(<Panel view={view} now={0} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('⚙ Background command "Build" completed (exit code 0)')).toBeTruthy());
    const [ok, bad] = [...container.querySelectorAll('.item.event')];
    expect(ok.querySelector('.who')).toBeNull();
    expect(ok.classList.contains('event-bad')).toBe(false);
    expect(bad.classList.contains('event-bad')).toBe(true);
    expect(container.querySelector('.tooldetail')).toBeNull();
    fireEvent.click(ok.querySelector('button')!);
    expect(ok.querySelector('.tooldetail pre')!.textContent).toBe('Task: b1\nOutput: /tmp/b1.output');
  });

  it('a compaction marker is a divider line without a speaker', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([
      { kind: 'marker', id: 'm', at: 1, text: 'Conversation compacted' },
    ]);
    const { container } = render(<Panel view={view} now={0} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('Conversation compacted')).toBeTruthy());
    const m = container.querySelector('.item.marker')!;
    expect(m.textContent).toBe('Conversation compacted');
    expect(m.querySelector('.who')).toBeNull();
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

  describe('Remote Control', () => {
    const ctl = { ...view, control: 'tmux' as const };
    const URL = 'https://claude.ai/code/session_abc';
    const NOT_CONNECTED = 'Remote Control did not connect. Finish in the terminal.';
    const open = (v: SessionView = ctl) => {
      vi.mocked(api.fetchTranscript).mockResolvedValue([]);
      vi.mocked(api.connectRemote).mockReset().mockResolvedValue({ ok: true });
      return render(<Panel key={v.key} view={v} now={0} onClose={() => {}} />);
    };
    const btn = () => screen.getByText('Remote Control') as HTMLButtonElement;

    it('on the message route: no Remote Control or Quit session button; Jump stays', () => {
      open({ ...view, control: 'message' as const });
      expect(screen.queryByText('Remote Control')).toBeNull();
      expect(screen.queryByText('Quit session')).toBeNull();
      expect(screen.getByText('Jump to terminal')).toBeTruthy();
    });
    it('on the tmux route: Remote Control and Quit session are shown', () => {
      open(ctl);
      expect(screen.getByText('Remote Control')).toBeTruthy();
      expect(screen.getByText('Quit session')).toBeTruthy();
    });

    it('shows no Remote Control button without a control route', () => {
      open(view);
      expect(screen.queryByText('Remote Control')).toBeNull();
    });

    it('shows the link and no button when remoteUrl is set', () => {
      open({ ...ctl, remoteUrl: URL });
      expect((screen.getByText('Open on claude.ai') as HTMLAnchorElement).href).toBe(URL);
      expect(screen.queryByText('Remote Control')).toBeNull();
    });

    it('is disabled, with the title, while blocked', () => {
      open({ ...ctl, state: 'blocked' });
      expect(btn().disabled).toBe(true);
      expect(btn().title).toBe('Answer the pending request first');
    });

    it('is disabled, with the title, while asks are pending', () => {
      open({ ...ctl, state: 'working', asks: [{} as SessionView['asks'][number]] });
      expect(btn().disabled).toBe(true);
      expect(btn().title).toBe('Answer the pending request first');
    });

    it('is enabled while working', () => {
      open({ ...ctl, state: 'working' });
      expect(btn().disabled).toBe(false);
      expect(btn().title).toBe('');
    });

    it('a click posts once and shows Connecting…', async () => {
      open();
      vi.mocked(api.connectRemote).mockReturnValue(new Promise(() => {}));
      const b = btn();
      fireEvent.click(b);
      fireEvent.click(b); // a double click, before the first render after the click
      await waitFor(() => expect(screen.getByText('Connecting…')).toBeTruthy());
      expect(screen.queryByText('Remote Control')).toBeNull();
      expect(api.connectRemote).toHaveBeenCalledTimes(1);
      expect(api.connectRemote).toHaveBeenCalledWith('1');
    });

    it('a refusal shows the reason and brings the button back', async () => {
      open();
      vi.mocked(api.connectRemote).mockResolvedValue({ ok: false, reason: NOT_CONNECTED });
      fireEvent.click(btn());
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(NOT_CONNECTED));
      expect(btn().disabled).toBe(false);
      expect(screen.queryByText('Connecting…')).toBeNull();
    });

    it('Connecting… stays after ok until remoteUrl arrives, then the link shows', async () => {
      let answer!: (r: { ok: boolean }) => void;
      const r = open();
      vi.mocked(api.connectRemote).mockReturnValue(new Promise(res => { answer = res; }));
      fireEvent.click(btn());
      await act(async () => { answer({ ok: true }); });
      expect(screen.getByText('Connecting…')).toBeTruthy();
      expect(screen.queryByText('Remote Control')).toBeNull();
      r.rerender(<Panel key="1" view={{ ...ctl, remoteUrl: URL }} now={0} onClose={() => {}} />);
      expect(screen.getByText('Open on claude.ai')).toBeTruthy();
      expect(screen.queryByText('Connecting…')).toBeNull();
    });

    it('after a disconnect the button is back, not Connecting…', async () => {
      const r = open();
      fireEvent.click(btn());
      await waitFor(() => expect(screen.getByText('Connecting…')).toBeTruthy());
      r.rerender(<Panel key="1" view={{ ...ctl, remoteUrl: URL }} now={0} onClose={() => {}} />);
      expect(screen.getByText('Open on claude.ai')).toBeTruthy();
      r.rerender(<Panel key="1" view={ctl} now={0} onClose={() => {}} />);
      expect(screen.queryByText('Connecting…')).toBeNull();
      expect(btn().disabled).toBe(false);
    });

    it('Connecting… gives way to the button when the link never arrives', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        open();
        fireEvent.click(btn());
        await waitFor(() => expect(api.connectRemote).toHaveBeenCalled());
        // Let the service's ok land and the grace timer start.
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(screen.getByText('Connecting…')).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
        expect(screen.getByText('Connecting…')).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
        expect(screen.queryByText('Connecting…')).toBeNull();
        expect(btn()).toBeTruthy();
      } finally { vi.useRealTimers(); }
    });

    it('a late connect removes the did-not-connect line', async () => {
      const r = open();
      vi.mocked(api.connectRemote).mockResolvedValue({ ok: false, reason: NOT_CONNECTED });
      fireEvent.click(btn());
      await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
      r.rerender(<Panel key="1" view={{ ...ctl, remoteUrl: URL }} now={0} onClose={() => {}} />);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a failure is cleared by the next click', async () => {
      open();
      vi.mocked(api.connectRemote).mockResolvedValueOnce({ ok: false, reason: NOT_CONNECTED });
      fireEvent.click(btn());
      await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
      vi.mocked(api.connectRemote).mockReturnValue(new Promise(() => {}));
      fireEvent.click(btn());
      await waitFor(() => expect(screen.getByText('Connecting…')).toBeTruthy());
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a pending connect does not carry to another session', async () => {
      let answer!: (r: { ok: boolean; reason?: string }) => void;
      const r = open();
      vi.mocked(api.connectRemote).mockReturnValue(new Promise(res => { answer = res; }));
      fireEvent.click(btn());
      await waitFor(() => expect(screen.getByText('Connecting…')).toBeTruthy());
      // Board keys the panel by session, so another session gets a fresh panel.
      r.rerender(<Panel key="2" view={{ ...ctl, key: '2' }} now={0} onClose={() => {}} />);
      expect(screen.queryByText('Connecting…')).toBeNull();
      expect(btn().disabled).toBe(false);
      await act(async () => { answer({ ok: false, reason: NOT_CONNECTED }); });
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  describe('Quit session', () => {
    const ctl = { ...view, control: 'tmux' as const };
    const STILL = '/quit was sent, but the session is still running';
    const open = (v: SessionView = ctl) => {
      vi.mocked(api.fetchTranscript).mockResolvedValue([]);
      vi.mocked(api.quitSession).mockReset().mockResolvedValue({ ok: true });
      const r = render(<Panel view={v} now={0} onClose={() => {}} />);
      return r;
    };
    const quitBtn = () => screen.getByText('Quit session') as HTMLButtonElement;

    it('shows no Quit session button without a control route', () => {
      open(view);
      expect(screen.queryByText('Quit session')).toBeNull();
      expect(screen.getByText('Jump to terminal')).toBeTruthy();
    });

    it('Quit session is disabled, with the title, while waiting for an answer', () => {
      open({ ...ctl, state: 'blocked', awaitingAnswer: true });
      expect(quitBtn().disabled).toBe(true);
      expect(quitBtn().title).toBe('Answer the pending request first');
    });

    it('Quit session is enabled while an approved tool runs', () => {
      open({ ...ctl, state: 'blocked', awaitingAnswer: false });
      expect(quitBtn().disabled).toBe(false);
      expect(quitBtn().title).toBe('');
    });

    it('a click asks for confirmation and sends nothing; Cancel restores the buttons', () => {
      open();
      fireEvent.click(quitBtn());
      expect(screen.getByText('Quit this session?')).toBeTruthy();
      expect(screen.queryByText('Jump to terminal')).toBeNull();
      expect(screen.queryByText('Quit session')).toBeNull();
      expect(api.quitSession).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Cancel'));
      expect(screen.queryByText('Quit this session?')).toBeNull();
      expect(screen.getByText('Jump to terminal')).toBeTruthy();
      expect(quitBtn()).toBeTruthy();
      expect(api.quitSession).not.toHaveBeenCalled();
    });

    it('says a turn will be interrupted when the session is working, not when idle', () => {
      const LINE = 'A turn is running; it will be interrupted.';
      open();
      fireEvent.click(quitBtn());
      expect(screen.queryByText(LINE)).toBeNull();
      cleanup();
      open({ ...ctl, state: 'working' });
      fireEvent.click(quitBtn());
      expect(screen.getByText(LINE)).toBeTruthy();
      cleanup();
      open({ ...ctl, state: 'blocked', awaitingAnswer: false });
      fireEvent.click(quitBtn());
      expect(screen.getByText(LINE)).toBeTruthy();
    });

    it('Quit posts once and shows Quitting… with both buttons disabled', async () => {
      open();
      vi.mocked(api.quitSession).mockReturnValue(new Promise(() => {}));
      fireEvent.click(quitBtn());
      fireEvent.click(screen.getByText('Quit'));
      await waitFor(() => expect(screen.getByText('Quitting…')).toBeTruthy());
      expect((screen.getByText('Quit') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByText('Cancel') as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByText('Quit'));
      expect(api.quitSession).toHaveBeenCalledTimes(1);
      expect(api.quitSession).toHaveBeenCalledWith('1');
    });

    it('Remote Control cannot be clicked while a quit is confirmed or running', async () => {
      open();
      vi.mocked(api.quitSession).mockReturnValue(new Promise(() => {}));
      vi.mocked(api.connectRemote).mockClear();
      const remote = () => screen.getByText('Remote Control') as HTMLButtonElement;
      expect(remote().disabled).toBe(false);
      fireEvent.click(quitBtn());
      expect(remote().disabled).toBe(true);
      fireEvent.click(screen.getByText('Quit'));
      await waitFor(() => expect(screen.getByText('Quitting…')).toBeTruthy());
      expect(remote().disabled).toBe(true);
      fireEvent.click(remote());
      expect(api.connectRemote).not.toHaveBeenCalled();
    });

    it('a refusal shows the reason and restores the buttons; it is still there after 7 s', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        open();
        vi.mocked(api.quitSession).mockResolvedValue({ ok: false, reason: STILL });
        fireEvent.click(quitBtn());
        fireEvent.click(screen.getByText('Quit'));
        await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(STILL));
        expect(quitBtn()).toBeTruthy();
        expect(screen.getByText('Jump to terminal')).toBeTruthy();
        await vi.advanceTimersByTimeAsync(7000);
        expect(screen.getByRole('alert').textContent).toBe(STILL);
      } finally { vi.useRealTimers(); }
    });

    it('the reason is cleared by the next click on Quit session', async () => {
      open();
      vi.mocked(api.quitSession).mockResolvedValue({ ok: false });
      fireEvent.click(quitBtn());
      fireEvent.click(screen.getByText('Quit'));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('quit failed'));
      fireEvent.click(quitBtn());
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('unmounting while the quit is pending does not throw or warn', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { unmount } = open();
      let done!: (r: { ok: boolean; reason?: string }) => void;
      vi.mocked(api.quitSession).mockReturnValue(new Promise(r => { done = r; }));
      fireEvent.click(quitBtn());
      fireEvent.click(screen.getByText('Quit'));
      unmount();
      done({ ok: false, reason: STILL });
      await new Promise(r => setTimeout(r, 0));
      expect(err).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a panel for another session starts without a confirmation', () => {
      const { rerender } = open();
      fireEvent.click(quitBtn());
      expect(screen.getByText('Quit this session?')).toBeTruthy();
      const other = { ...ctl, key: '2' };
      rerender(<Panel key={other.key} view={other} now={0} onClose={() => {}} />);
      expect(screen.queryByText('Quit this session?')).toBeNull();
      expect(quitBtn()).toBeTruthy();
    });
  
  it('panel header links to claude.ai only while Remote Control is on', () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    const { container, rerender } = render(<Panel view={view} now={Date.now()} onClose={() => {}} />);
    expect(container.querySelector('a.remote-link')).toBeNull();
    rerender(<Panel view={{ ...view, remoteUrl: 'https://claude.ai/code/session_abc' }} now={Date.now()} onClose={() => {}} />);
    const a = container.querySelector('a.remote-link') as HTMLAnchorElement;
    expect(a.textContent).toBe('Open on claude.ai');
    expect(a.getAttribute('href')).toBe('https://claude.ai/code/session_abc');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.title).toBe('Remote Control on, open on claude.ai (may be reconnecting)');
  });
});

describe('seen marking while the Sessions tab is hidden', () => {
  const done: SessionView = { ...view, state: 'done-unseen', column: 'waiting' };
  it('waits until the panel is active again', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { rerender } = render(<Panel view={done} now={0} onClose={() => {}} active={false} />);
    await waitFor(() => expect(api.fetchTranscript).toHaveBeenCalled());
    window.dispatchEvent(new Event('focus'));
    expect(api.markSeen).not.toHaveBeenCalled();
    rerender(<Panel view={done} now={0} onClose={() => {}} active={true} />);
    expect(api.markSeen).toHaveBeenCalledTimes(1);
    expect(api.markSeen).toHaveBeenCalledWith('1');
  });
  it('marks as before when active is not given', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    render(<Panel view={done} now={0} onClose={() => {}} />);
    expect(api.markSeen).toHaveBeenCalledTimes(1);
  });
});
});

describe('file links', () => {
  const v: SessionView = { ...view, key: 'links', cwd: '/w/repo' };
  const open = () => render(<Panel view={v} now={0} onClose={() => {}} />);
  afterEach(() => { history.replaceState(null, '', '#/'); });

  it('a file reference in Claude\'s text becomes a link once the service confirms it', async () => {
    let answer!: (r: unknown) => void;
    vi.mocked(api.resolveFiles).mockImplementationOnce(() => new Promise(res => { answer = res; }) as never);
    vi.mocked(api.fetchTranscript).mockResolvedValue([
      { kind: 'user', id: 'u', at: 1, text: 'look at `src/a.ts:12`' },
      { kind: 'assistant', id: 'a', at: 2, text: 'See `src/a.ts:12`, `/etc/hosts` and `nope.ts`.' },
    ]);
    const { container } = open();
    await waitFor(() => expect(api.resolveFiles).toHaveBeenCalledWith('links', ['src/a.ts:12', '/etc/hosts', 'nope.ts']));
    expect(container.querySelector('a.file-link')).toBeNull();
    answer([{ kind: 'file', path: 'src/a.ts', line: 12 }, { kind: 'outside' }, null]);
    await waitFor(() => expect(container.querySelector('a.file-link')).toBeTruthy());
    expect(container.querySelectorAll('a.file-link')).toHaveLength(1);
    const off = container.querySelector('.disabled-link')!;
    expect(off.textContent).toBe('/etc/hosts');
    expect(off.getAttribute('title')).toBe("Outside this session's workspace");
    const n = history.length;
    fireEvent.click(container.querySelector('a.file-link')!);
    expect(location.hash).toBe(formatHash({ tab: 'workspaces', root: '/w/repo', path: 'src/a.ts', line: 12 }));
    expect(history.length).toBe(n + 1);
  });

  it('a slash command in Claude\'s text is plain code, not a path to resolve', async () => {
    vi.mocked(api.fetchCommands).mockResolvedValueOnce({ commands: [{ name: 'compact', description: '', argumentHint: '', builtin: true }], available: true });
    vi.mocked(api.resolveFiles).mockImplementation(async (_k, c) => c.map(() => ({ kind: 'outside' as const })));
    vi.mocked(api.fetchTranscript).mockResolvedValue([
      { kind: 'assistant', id: 'a', at: 2, text: 'Use `/remote-control` or `/compact`, not `/etc/hosts`.' },
    ]);
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.disabled-link')).toHaveLength(1));
    await waitFor(() => expect(container.querySelector('.disabled-link')!.textContent).toBe('/etc/hosts'));
    expect(vi.mocked(api.resolveFiles).mock.calls.flatMap(c => c[1])).not.toContain('/remote-control');
    vi.mocked(api.resolveFiles).mockImplementation(async (_k, c) => c.map(() => null));
  });

  it('a folder reference opens the tree at that folder', async () => {
    vi.mocked(api.resolveFiles).mockResolvedValueOnce([{ kind: 'dir', path: 'packages/web' }]);
    vi.mocked(api.fetchTranscript).mockResolvedValue([{ kind: 'assistant', id: 'a', at: 2, text: 'In `packages/web/`.' }]);
    const { container } = open();
    await waitFor(() => expect(container.querySelector('a.file-link')).toBeTruthy());
    fireEvent.click(container.querySelector('a.file-link')!);
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w/repo', dir: 'packages/web' });
  });

  it('a file tool line links its file without toggling the detail', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([
      { kind: 'tool', id: 't1', at: 1, tool: { name: 'Read', summary: 'Reading a.ts', input: { file_path: '/w/repo/src/a.ts' } } },
      { kind: 'tool', id: 't2', at: 2, tool: { name: 'Edit', summary: 'Editing hosts', input: { file_path: '/etc/hosts' } } },
      { kind: 'tool', id: 't3', at: 3, tool: { name: 'Bash', summary: 'ls', input: { command: 'ls' } } },
    ]);
    const { container } = open();
    const link = await screen.findByRole('link', { name: 'a.ts' });
    fireEvent.click(link);
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w/repo', path: 'src/a.ts' });
    expect(container.querySelector('.tooldetail')).toBeNull();
    const off = container.querySelector('.item.tool .disabled-link')!;
    expect(off.textContent).toBe('hosts');
    expect(off.getAttribute('title')).toBe("Outside this session's workspace");
    expect(container.querySelectorAll('.item.tool a, .item.tool .disabled-link')).toHaveLength(2);
    fireEvent.click(screen.getByText('▸ Read: Reading a.ts'));
    expect(container.querySelector('.tooldetail')).toBeTruthy();
  });

  it('the folder path opens the workspace', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    open();
    fireEvent.click(screen.getByRole('button', { name: '/w/repo' }));
    expect(parseHash(location.hash)).toEqual({ tab: 'workspaces', root: '/w/repo' });
  });
});

describe('width changes', () => {
  let fire: (() => void) | undefined;
  const RO = globalThis.ResizeObserver;
  afterEach(() => { fire = undefined; (globalThis as { ResizeObserver?: unknown }).ResizeObserver = RO; });
  const installRO = () => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      constructor(cb: () => void) { fire = cb; }
      observe() {}
      disconnect() {}
    };
  };
  const items: PanelItem[] = ['one', 'two', 'three'].map((t, i) => ({ kind: 'user', id: 'u' + i, at: i, text: t }));
  const size = (el: HTMLElement, prop: 'scrollHeight' | 'clientHeight', v: number) =>
    Object.defineProperty(el, prop, { configurable: true, value: v });
  const rect = (el: Element, top: number, bottom: number) =>
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top, bottom } as DOMRect);
  const open = async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue(items);
    const { container } = render(<Panel view={view} now={0} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('three')).toBeTruthy());
    return container.querySelector('.panel-body') as HTMLElement;
  };

  it('stuck to the bottom: a resize re-pins to the bottom', async () => {
    installRO();
    const body = await open();
    size(body, 'scrollHeight', 1000); size(body, 'clientHeight', 200);
    body.scrollTop = 800;
    fireEvent.scroll(body);
    size(body, 'scrollHeight', 700);
    fire!();
    expect(body.scrollTop).toBe(700);
  });

  it('scrolled up: a resize keeps the top visible item in place', async () => {
    installRO();
    const body = await open();
    size(body, 'scrollHeight', 1000); size(body, 'clientHeight', 200);
    const kids = Array.from(body.children);
    rect(body, 0, 200);
    rect(kids[0], -80, 0); rect(kids[1], 0, 80); rect(kids[2], 80, 160);
    body.scrollTop = 100;
    fireEvent.scroll(body);
    rect(kids[1], -40, 20);
    fire!();
    expect(body.scrollTop).toBe(60);
  });

  it('without ResizeObserver the panel still renders', async () => {
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    expect(await open()).toBeTruthy();
  });
});

describe('working spinner', () => {
  const T0 = new Date('2026-12-01T10:00:00Z').getTime();
  const live: SessionView = { ...view, key: 'w', control: 'tmux' };
  const status = () => screen.queryByRole('status');
  const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
  const out = (id: string): PanelItem => ({ kind: 'output', id, at: 1, text: 'Set model to x' });
  const draw = (v: SessionView) => <Panel view={v} now={Date.now()} onClose={() => {}} />;
  const send = async () => {
    fireEvent.input(screen.getByRole('textbox'), { target: { value: 'hello' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await flush();
  };
  const stop = async () => { fireEvent.click(screen.getByLabelText('Interrupt')); await flush(); };
  const working = { ...live, state: 'working' as const, line: 'Thinking…', since: T0, stateSince: T0 };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.mocked(api.fetchTranscript).mockResolvedValue([]);
    vi.mocked(api.sendPrompt).mockResolvedValue({ ok: true });
    vi.mocked(api.interrupt).mockResolvedValue({ ok: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('shows the activity and elapsed time while working', async () => {
    render(draw({ ...live, state: 'working', line: 'Running npm test', since: T0 - 12_000 }));
    await flush();
    expect(status()?.textContent).toContain('Running npm test');
    expect(status()?.textContent).toContain('12s');
  });

  it('no spinner when idle', async () => {
    render(draw(live));
    await flush();
    expect(status()).toBeNull();
  });

  it('no spinner when blocked on a question', async () => {
    render(draw({ ...live, state: 'blocked', blockedKind: 'question', line: 'Which?', awaitingAnswer: true,
      asks: [{ id: 'a', kind: 'question', tool: 'AskUserQuestion', summary: 'Which?', input: {}, suggestions: [], at: 1 }] }));
    await flush();
    expect(status()).toBeNull();
  });

  it('shows Working… right after a successful send on an idle session', async () => {
    render(draw(live));
    await flush();
    await send();
    expect(status()?.textContent).toContain('Working…');
    expect(status()?.textContent).toContain('0s');
  });

  it('no spinner after a failed send', async () => {
    vi.mocked(api.sendPrompt).mockResolvedValueOnce({ ok: false, reason: 'VS Code did not respond' });
    render(draw(live));
    await flush();
    await send();
    expect(status()).toBeNull();
  });

  it('a new command output entry ends the pending spinner', async () => {
    const { rerender } = render(draw(live));
    await flush();
    await send();
    vi.mocked(api.fetchTranscript).mockResolvedValue([out('o2')]);
    rerender(draw({ ...live, rev: 2 }));
    await flush();
    expect(status()).toBeNull();
  });

  it('an output entry already present at send does not end it', async () => {
    vi.mocked(api.fetchTranscript).mockResolvedValue([out('o1')]);
    const { rerender } = render(draw(live));
    await flush();
    await send();
    rerender(draw({ ...live, rev: 2 }));
    await flush();
    expect(status()?.textContent).toContain('Working…');
  });

  it('pending hands over to working and hides when the turn ends', async () => {
    const { rerender } = render(draw(live));
    await flush();
    await send();
    rerender(draw({ ...working, line: 'Reading transcript.ts' }));
    await flush();
    expect(status()?.textContent).toContain('Reading transcript.ts');
    rerender(draw({ ...live, state: 'idle', since: T0 + 1, stateSince: T0 + 1 }));
    await flush();
    expect(status()).toBeNull();
  });

  it('review focus 1: a prompt sent during a turn does not linger after the turn ends', async () => {
    const { rerender } = render(draw(working));
    await flush();
    await send();
    rerender(draw({ ...live, state: 'idle', since: T0 + 1, stateSince: T0 + 1 }));
    await flush();
    expect(status()).toBeNull();
  });

  it('hides right after a successful interrupt while still working, and comes back with the next turn', async () => {
    const { rerender } = render(draw(working));
    await flush();
    await stop();
    expect(status()).toBeNull();
    rerender(draw({ ...live, state: 'idle', stateSince: T0 + 1 }));
    await flush();
    rerender(draw({ ...working, stateSince: T0 + 2 }));
    await flush();
    expect(status()?.textContent).toContain('Thinking…');
  });

  it('review focus 5: stays when the interrupt fails', async () => {
    vi.mocked(api.interrupt).mockResolvedValueOnce({ ok: false, reason: 'no pane' });
    render(draw(working));
    await flush();
    await stop();
    expect(status()?.textContent).toContain('Thinking…');
  });

  const agentTask = { id: 'a1', kind: 'agent' as const, label: 'Review branch', startedAt: T0 - 60_000 };

  it('held: the spinner shows the waiting line and the task list sits above the prompt box', async () => {
    render(draw({ ...live, state: 'done-unseen', column: 'working', held: true, background: [agentTask],
      line: 'Waiting on 1 background agent', since: T0 - 30_000 }));
    await flush();
    expect(status()?.textContent).toContain('Waiting on 1 background agent');
    expect(status()?.textContent).toContain('30s');
    const list = screen.getByRole('list', { name: 'Background tasks' });
    expect(list.closest('.panel-foot')).not.toBeNull();
    expect(list.compareDocumentPosition(screen.getByRole('textbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('not held with a background command: the list shows, the spinner does not', async () => {
    render(draw({ ...live, background: [{ id: 'b1', kind: 'command', label: 'npm run dev', startedAt: T0 }] }));
    await flush();
    expect(status()).toBeNull();
    expect(screen.getByRole('list', { name: 'Background tasks' })).toBeTruthy();
  });

  it('held: nothing to interrupt, and a prompt can be sent', async () => {
    render(draw({ ...live, state: 'idle', column: 'working', held: true, background: [agentTask], line: 'Waiting on 1 background agent' }));
    await flush();
    expect((screen.getByLabelText('Interrupt') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
  });

  it('backstop: the pending spinner goes 15 s after the send with nothing new', async () => {
    render(draw(live));
    await flush();
    await send();
    act(() => { vi.advanceTimersByTime(14_999); });
    expect(status()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(status()).toBeNull();
  });

  it('backstop: a new transcript entry restarts the 15 s', async () => {
    const { rerender } = render(draw(live));
    await flush();
    await send();
    act(() => { vi.advanceTimersByTime(10_000); });
    vi.mocked(api.fetchTranscript).mockResolvedValue([{ kind: 'user', id: 'u1', at: 1, text: 'hello' }]);
    rerender(draw({ ...live, rev: 2 }));
    await flush();
    act(() => { vi.advanceTimersByTime(14_999); });
    expect(status()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(status()).toBeNull();
  });
});
