// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

vi.mock('./api', () => ({
  sendPrompt: vi.fn(async () => ({ ok: true })),
  fetchCommands: vi.fn(async () => ({ commands: [], available: false })),
  interrupt: vi.fn(async () => ({ ok: true })),
}));
// The Nemotron engine and the microphone check are stood in for; the tests below drive them.
const nemo = vi.hoisted(() => ({
  canCapture: true,
  h: undefined as undefined | { onPhase(p: string): void; onText(t: string): void; onEnd(f?: string): void },
  starts: 0, stops: 0, cancels: 0,
}));
vi.mock('./capture', () => ({ canCapture: () => nemo.canCapture }));
vi.mock('./nemotron', () => ({
  listenNemotron: (h: NonNullable<typeof nemo.h>) => {
    nemo.h = h; nemo.starts += 1;
    return { stop: () => { nemo.stops += 1; h.onPhase('finishing'); }, cancel: () => { nemo.cancels += 1; h.onEnd(); } };
  },
}));
import * as api from './api';
import { PromptBox } from './PromptBox';
import { HOLD_MS } from './dictation';
import { FakeRecognizer } from './dictation.fake';
import { resetVoiceForTests, setVoice } from './voiceApi';

const view: SessionView = {
  key: 'k', name: 'n', cwd: '/a/b', folder: 'b', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 0, stateSince: 0, rev: 1, control: 'tmux', asks: [], awaitingAnswer: false, color: 0, background: [], held: false,
};
afterEach(() => { cleanup(); vi.mocked(api.sendPrompt).mockReset(); vi.mocked(api.interrupt).mockReset(); vi.mocked(api.sendPrompt).mockResolvedValue({ ok: true }); vi.mocked(api.interrupt).mockResolvedValue({ ok: true }); });
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (t: string) => fireEvent.input(box(), { target: { value: t } });

describe('PromptBox', () => {
  it('Enter sends and clears; Shift+Enter does not send', async () => {
    render(<PromptBox view={view} />);
    type('hello');
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(api.sendPrompt).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', 'hello'));
    await waitFor(() => expect(box().value).toBe(''));
    expect(screen.getByText('control: tmux')).toBeTruthy();
  });
  it('Send button sends; empty text sends nothing', async () => {
    render(<PromptBox view={view} />);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(api.sendPrompt).not.toHaveBeenCalled();
    type('hi');
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', 'hi'));
  });
  it('keeps the text and shows the reason on failure', async () => {
    vi.mocked(api.sendPrompt).mockResolvedValueOnce({ ok: false, reason: 'VS Code did not respond' });
    render(<PromptBox view={view} />);
    type('hello');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('VS Code did not respond')).toBeTruthy());
    expect(box().value).toBe('hello');
  });
  it('clears the text when it was typed but not submitted, and shows the reason', async () => {
    const reason = 'session started waiting; the text was typed but not submitted — clear it in the terminal';
    vi.mocked(api.sendPrompt).mockResolvedValueOnce({ ok: false, reason });
    render(<PromptBox view={view} />);
    type('hello');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(screen.getByText(reason)).toBeTruthy());
    expect(box().value).toBe('');
  });
  it('is disabled with a hint while a request is pending', () => {
    render(<PromptBox view={{ ...view, asks: [{ id: 'a', kind: 'permission', tool: 'Bash', summary: '', input: {}, suggestions: [], at: 1 }], awaitingAnswer: true }} />);
    expect(box().disabled).toBe(true);
    expect((screen.getByText('Send') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Answer the request above first.')).toBeTruthy();
  });
  it('is disabled with a hint when blocked without asks', () => {
    render(<PromptBox view={{ ...view, state: 'blocked', awaitingAnswer: true }} />);
    expect(box().disabled).toBe(true);
    expect(screen.getByText('Answer the request above first.')).toBeTruthy();
  });
  it('R1: after a panel answer (still blocked, not awaiting) the box is disabled and Interrupt is enabled', async () => {
    render(<PromptBox view={{ ...view, state: 'blocked', awaitingAnswer: false }} />);
    expect(box().disabled).toBe(true);
    expect((screen.getByText('Send') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Answer the request above first.')).toBeTruthy();
    const stop = screen.getByLabelText('Interrupt') as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    fireEvent.click(stop);
    await waitFor(() => expect(api.interrupt).toHaveBeenCalledWith('k'));
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(api.sendPrompt).not.toHaveBeenCalled();
  });
  it('R1: held asks disable the box even when awaitingAnswer is false', () => {
    render(<PromptBox view={{ ...view, state: 'working', awaitingAnswer: false,
      asks: [{ id: 'a', kind: 'permission', tool: 'Bash', summary: '', input: {}, suggestions: [], at: 1 }] }} />);
    expect(box().disabled).toBe(true);
    expect(screen.getByText('Answer the request above first.')).toBeTruthy();
  });
  it('F4: Interrupt is disabled while blocked and awaiting an answer', () => {
    render(<PromptBox view={{ ...view, state: 'blocked', awaitingAnswer: true }} />);
    expect((screen.getByLabelText('Interrupt') as HTMLButtonElement).disabled).toBe(true);
  });
  it('interrupt is enabled only while working', async () => {
    const { rerender } = render(<PromptBox view={view} />);
    const stop = () => screen.getByLabelText('Interrupt') as HTMLButtonElement;
    expect(stop().disabled).toBe(true);
    rerender(<PromptBox view={{ ...view, state: 'working' }} />);
    expect(stop().disabled).toBe(false);
    fireEvent.click(stop());
    await waitFor(() => expect(api.interrupt).toHaveBeenCalledWith('k'));
  });
  it('shows an interrupt failure reason', async () => {
    vi.mocked(api.interrupt).mockResolvedValueOnce({ ok: false, reason: 'no pane' });
    render(<PromptBox view={{ ...view, state: 'working' }} />);
    fireEvent.click(screen.getByLabelText('Interrupt'));
    await waitFor(() => expect(screen.getByText('no pane')).toBeTruthy());
  });
  it('calls onSent after a successful send', async () => {
    const onSent = vi.fn();
    render(<PromptBox view={view} onSent={onSent} />);
    type('hello');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
  });
  it('does not call onSent when sending fails', async () => {
    vi.mocked(api.sendPrompt).mockResolvedValueOnce({ ok: false, reason: 'VS Code did not respond' });
    const onSent = vi.fn();
    render(<PromptBox view={view} onSent={onSent} />);
    type('hello');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('VS Code did not respond')).toBeTruthy());
    expect(onSent).not.toHaveBeenCalled();
  });
  it('calls onInterrupt after a successful interrupt', async () => {
    const onInterrupt = vi.fn();
    render(<PromptBox view={{ ...view, state: 'working' }} onInterrupt={onInterrupt} />);
    fireEvent.click(screen.getByLabelText('Interrupt'));
    await waitFor(() => expect(onInterrupt).toHaveBeenCalledTimes(1));
  });
  it('does not call onInterrupt when interrupt fails', async () => {
    vi.mocked(api.interrupt).mockResolvedValueOnce({ ok: false, reason: 'no pane' });
    const onInterrupt = vi.fn();
    render(<PromptBox view={{ ...view, state: 'working' }} onInterrupt={onInterrupt} />);
    fireEvent.click(screen.getByLabelText('Interrupt'));
    await waitFor(() => expect(screen.getByText('no pane')).toBeTruthy());
    expect(onInterrupt).not.toHaveBeenCalled();
  });
  it('shows the tmux message when control is none and controlHint is tmux-missing', () => {
    const { container } = render(<PromptBox view={{ ...view, control: 'none', controlHint: 'tmux-missing' }} />);
    expect(container.textContent).toBe('tmux is not installed, so this session cannot be typed into from here. Install it (sudo apt install tmux) and start the session again.');
    expect(container.querySelector('code')!.textContent).toBe('sudo apt install tmux');
    expect(screen.queryByRole('textbox')).toBeNull();
  });
  it('names the fix the service sent for its platform, as text', () => {
    const { container } = render(<PromptBox view={{ ...view, control: 'none', controlHint: 'tmux-missing', controlFix: 'brew install <b>tmux</b>' }} />);
    expect(container.querySelector('code')!.textContent).toBe('brew install <b>tmux</b>');
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).not.toContain('apt');
  });
  it('shows no tmux message when control is none without the hint, or when control is tmux', () => {
    const none = render(<PromptBox view={{ ...view, control: 'none' }} />);
    expect(none.container.textContent).not.toContain('tmux is not installed');
    cleanup();
    const tmux = render(<PromptBox view={{ ...view, controlHint: 'tmux-missing' }} />);
    expect(tmux.container.textContent).not.toContain('tmux is not installed');
  });
  it('control none shows the explanation and no textarea', () => {
    render(<PromptBox view={{ ...view, control: 'none' }} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('No remote input for this terminal. Start the session with "0v5rvi5w claude" or in a VS Code terminal.')).toBeTruthy();
  });

  describe('slash commands', () => {
    const cmds = ['copy', 'compact', 'context', 'clear'].map(name => ({ name, description: `does ${name}`, argumentHint: name === 'compact' ? '<instructions>' : '', builtin: true }));
    const ready = async () => {
      vi.mocked(api.fetchCommands).mockResolvedValue({ commands: cmds, available: true });
      render(<PromptBox view={view} />);
      await waitFor(() => expect(api.fetchCommands).toHaveBeenCalledWith('k'));
      type('/');
      await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    };
    const names = () => screen.getAllByRole('option').map(o => o.querySelector('.slash-name')!.textContent);
    afterEach(() => { vi.mocked(api.fetchCommands).mockReset(); vi.mocked(api.fetchCommands).mockResolvedValue({ commands: [], available: false }); });

    it('suggests matching commands with their descriptions while a name is being typed', async () => {
      await ready();
      type('/co');
      expect(names()).toEqual(['/copy', '/compact', '/context']);
      expect(screen.getByText('does compact')).toBeTruthy();
      expect(screen.getByText('<instructions>')).toBeTruthy();
      type('/compact keep');
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    it('Enter on a partial name completes the picked command instead of sending; arrows move the pick', async () => {
      await ready();
      type('/co');
      fireEvent.keyDown(box(), { key: 'ArrowDown' });
      expect(screen.getByRole('option', { selected: true }).textContent).toContain('/compact');
      fireEvent.keyDown(box(), { key: 'ArrowUp' });
      fireEvent.keyDown(box(), { key: 'ArrowUp' });
      expect(screen.getByRole('option', { selected: true }).textContent).toContain('/context');
      fireEvent.keyDown(box(), { key: 'Enter' });
      expect(box().value).toBe('/context ');
      expect(api.sendPrompt).not.toHaveBeenCalled();
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', '/context '));
    });
    it('Enter on a complete name sends it; Tab completes; clicking an option completes', async () => {
      await ready();
      type('/cle');
      fireEvent.keyDown(box(), { key: 'Tab' });
      expect(box().value).toBe('/clear ');
      type('/co');
      fireEvent.mouseDown(screen.getByText('/compact'));
      expect(box().value).toBe('/compact ');
      type('/copy');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', '/copy'));
    });
    it('Escape closes the menu; an unknown command is refused once, then sent on the second try', async () => {
      await ready();
      type('/co');
      fireEvent.keyDown(box(), { key: 'Escape' });
      expect(screen.queryByRole('listbox')).toBeNull();
      fireEvent.keyDown(box(), { key: 'Enter' });
      expect(api.sendPrompt).not.toHaveBeenCalled();
      expect(screen.getByText(/\/co is not in this session's command list/)).toBeTruthy();
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', '/co'));
    });
    it('editing after a refusal asks again; a path is not treated as a command', async () => {
      await ready();
      type('/nope now');
      fireEvent.keyDown(box(), { key: 'Enter' });
      expect(screen.getByText(/\/nope is not in/)).toBeTruthy();
      type('/nope then');
      expect(screen.queryByText(/is not in/)).toBeNull();
      fireEvent.keyDown(box(), { key: 'Enter' });
      expect(api.sendPrompt).not.toHaveBeenCalled();
      type('/home/ben/x is broken');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', '/home/ben/x is broken'));
    });
    it('without a command list nothing is suggested or refused', async () => {
      render(<PromptBox view={view} />);
      type('/whatever');
      expect(screen.queryByRole('listbox')).toBeNull();
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', '/whatever'));
    });
    it('does not fetch commands for a session without remote input', () => {
      render(<PromptBox view={{ ...view, control: 'none' }} />);
      expect(api.fetchCommands).not.toHaveBeenCalled();
    });
  });
});

describe('PromptBox on the message route', () => {
  const msg: SessionView = { ...view, control: 'message' };
  const NOTE = 'Arrives as a message from another session, not as a typed prompt. Slash commands do not work.';

  it('is titled "Message to session" with the note, has no interrupt and fetches no commands', async () => {
    vi.mocked(api.fetchCommands).mockClear();
    render(<PromptBox view={msg} />);
    expect(screen.getByText('Message to session')).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(box().placeholder).toBe('type a message…');
    expect(screen.queryByLabelText('Interrupt')).toBeNull();
    expect(api.fetchCommands).not.toHaveBeenCalled();
    type('hello');
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', 'hello'));
  });
  it('the standard box has no such title or note', () => {
    render(<PromptBox view={view} />);
    expect(screen.queryByText('Message to session')).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(screen.getByLabelText('Interrupt')).toBeTruthy();
  });
  it('typing "/" shows no suggestions and sends as text at the first Enter', async () => {
    vi.mocked(api.fetchCommands).mockResolvedValue({ commands: [{ name: 'status', description: 'd' }], available: true } as any);
    render(<PromptBox view={msg} />);
    // long enough for a command list to arrive, had one been asked for
    await new Promise(r => setTimeout(r, 0));
    type('/sta');
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', '/sta'));
    vi.mocked(api.fetchCommands).mockResolvedValue({ commands: [], available: false });
  });
  it('with the tmux hint, shows the install line next to the box', () => {
    render(<PromptBox view={{ ...msg, controlHint: 'tmux-missing', controlFix: 'brew install tmux' }} />);
    expect(box()).toBeTruthy();
    expect(screen.getByText('brew install tmux')).toBeTruthy();
    expect(screen.getByText(/For a full prompt box, install tmux/)).toBeTruthy();
  });
  it('is still gated while the session waits on a request', () => {
    render(<PromptBox view={{ ...msg, state: 'blocked' }} />);
    expect(box().disabled).toBe(true);
    expect(screen.getByText('Answer the request above first.')).toBeTruthy();
  });
  it('with the wrapper hint, says how to get the full prompt box', () => {
    render(<PromptBox view={{ ...msg, controlHint: 'use-wrapper' }} />);
    expect(screen.getByText('For a full prompt box, start the session with "0v5rvi5w claude" or in a VS Code terminal.')).toBeTruthy();
    expect(screen.queryByText(/install tmux/)).toBeNull();
  });
});

describe('PromptBox dictation', () => {
  beforeEach(() => { FakeRecognizer.reset(); vi.stubGlobal('SpeechRecognition', FakeRecognizer); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const mic = () => screen.getByRole('button', { name: 'Dictate' }) as HTMLButtonElement;
  const on = async () => { fireEvent.click(mic()); await waitFor(() => expect(FakeRecognizer.last?.started).toBe(true)); };

  it('the button toggles listening and shows it', async () => {
    render(<PromptBox view={view} />);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    await on();
    expect(mic().getAttribute('aria-pressed')).toBe('true');
    expect(box().readOnly).toBe(true);
    fireEvent.click(mic());
    await waitFor(() => expect(mic().getAttribute('aria-pressed')).toBe('false'));
    expect(FakeRecognizer.last!.stopped).toBe(true);
    expect(box().readOnly).toBe(false);
  });
  it('puts partial text at the cursor and replaces it as it is revised', async () => {
    render(<PromptBox view={view} />);
    type('fix now'); box().setSelectionRange(3, 3);
    await on();
    FakeRecognizer.last!.say('the tess');
    await waitFor(() => expect(box().value).toBe('fix the tess now'));
    FakeRecognizer.last!.say('the test');
    await waitFor(() => expect(box().value).toBe('fix the test now'));
    fireEvent.click(mic());
    await waitFor(() => expect(box().readOnly).toBe(false));
    expect(box().value).toBe('fix the test now');
    expect(box().selectionStart).toBe('fix the test'.length);
  });
  it('never sends', async () => {
    render(<PromptBox view={view} />);
    await on(); FakeRecognizer.last!.say('deploy it'); FakeRecognizer.last!.end();
    await waitFor(() => expect(box().value).toBe('deploy it'));
    expect(api.sendPrompt).not.toHaveBeenCalled();
  });
  it('dictated slash text opens the command menu', async () => {
    vi.mocked(api.fetchCommands).mockResolvedValueOnce({ available: true, commands: [{ name: 'compact', description: 'd', argumentHint: '', builtin: true }] });
    render(<PromptBox view={view} />);
    await on(); FakeRecognizer.last!.say('/comp');
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
  });
  it('is disabled with a reason where on-device recognition is missing', () => {
    vi.unstubAllGlobals();
    render(<PromptBox view={view} />);
    expect(mic().disabled).toBe(true);
    expect(mic().title).toBe('Voice input needs Chrome or Edge 139 or later');
  });
  it('shows the pack download', async () => {
    FakeRecognizer.availability = 'downloadable';
    FakeRecognizer.install = () => new Promise(() => {});
    render(<PromptBox view={view} />);
    fireEvent.click(mic());
    await waitFor(() => expect(screen.getByText('Downloading the speech pack…')).toBeTruthy());
  });
  it('shows why it failed', async () => {
    render(<PromptBox view={view} />);
    await on(); FakeRecognizer.last!.fail('not-allowed'); FakeRecognizer.last!.end();
    await waitFor(() => expect(screen.getByText(/Microphone access was denied/)).toBeTruthy());
  });
  it('is disabled while a request waits, and stops if one arrives', async () => {
    const { rerender } = render(<PromptBox view={view} />);
    await on();
    rerender(<PromptBox view={{ ...view, state: 'blocked' }} />);
    await waitFor(() => expect(FakeRecognizer.last!.stopped).toBe(true));
    expect(mic().disabled).toBe(true);
  });
  it('stops on a session switch and ignores a late result', async () => {
    const { rerender } = render(<PromptBox view={view} />);
    await on(); const r = FakeRecognizer.last!;
    rerender(<PromptBox view={{ ...view, key: 'other' }} />);
    await waitFor(() => expect(r.stopped).toBe(true));
    r.say('late words');
    expect(box().value).toBe('');
  });
  it('keeps the words the browser delivers after stop', async () => {
    FakeRecognizer.lazyEnd = true;
    render(<PromptBox view={view} />);
    await on(); const r = FakeRecognizer.last!;
    r.say('fix the');
    fireEvent.click(mic());
    r.say('fix the test'); r.end();
    await waitFor(() => expect(mic().getAttribute('aria-pressed')).toBe('false'));
    expect(box().value).toBe('fix the test');
  });
  it('gives up on a recogniser that never ends after stop', async () => {
    FakeRecognizer.lazyEnd = true;
    render(<PromptBox view={view} />);
    await on();
    vi.useFakeTimers();
    fireEvent.click(mic());
    await vi.advanceTimersByTimeAsync(1000);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    expect(box().readOnly).toBe(false);
  });
  it('sending stops listening, and later words do not come back', async () => {
    FakeRecognizer.lazyEnd = true;
    render(<PromptBox view={view} />);
    await on(); const r = FakeRecognizer.last!;
    r.say('run the tests');
    await waitFor(() => expect(box().value).toBe('run the tests'));
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledWith('k', 'run the tests'));
    expect(r.stopped).toBe(true);
    r.say('run the tests again');
    await waitFor(() => expect(box().value).toBe(''));
    expect(mic().getAttribute('aria-pressed')).toBe('false');
  });
  it('a completed command is not overwritten by later words', async () => {
    FakeRecognizer.lazyEnd = true;
    vi.mocked(api.fetchCommands).mockResolvedValueOnce({ available: true, commands: [{ name: 'compact', description: 'd', argumentHint: '', builtin: true }] });
    render(<PromptBox view={view} />);
    await on(); const r = FakeRecognizer.last!;
    r.say('/comp');
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    fireEvent.keyDown(box(), { key: 'Tab' });
    r.say('/comp act');
    await waitFor(() => expect(box().value).toBe('/compact '));
    expect(r.stopped).toBe(true);
  });
  it('scrolls the box to follow the dictated text', async () => {
    render(<PromptBox view={view} />);
    Object.defineProperty(box(), 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(box(), 'clientHeight', { value: 40, configurable: true });
    await on();
    FakeRecognizer.last!.say('a long dictation that no longer fits in the box');
    await waitFor(() => expect(box().scrollTop).toBe(380));
  });
  it('scrolls to the dictated text when it goes in the middle', async () => {
    render(<PromptBox view={view} />);
    type('x'.repeat(100)); box().setSelectionRange(0, 0);
    Object.defineProperty(box(), 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(box(), 'clientHeight', { value: 40, configurable: true });
    box().scrollTop = 300;
    await on();
    FakeRecognizer.last!.say('hi');
    await waitFor(() => expect(box().scrollTop).toBe(0));
  });
  it('the message box has the button too', () => {
    render(<PromptBox view={{ ...view, control: 'message' }} />);
    expect(mic()).toBeTruthy();
  });

  describe('holding Space', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    const down = (init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: ' ', ...init });
    const up = () => fireEvent.keyUp(box(), { key: ' ' });
    /** What the browser does for an unprevented Space: jsdom does not type. */
    const typeSpace = () => { type(box().value + ' '); box().setSelectionRange(box().value.length, box().value.length); };

    it('for 500 ms removes the space and listens until release', async () => {
      render(<PromptBox view={view} />);
      type('fix'); expect(down()).toBe(true); typeSpace();
      await vi.advanceTimersByTimeAsync(0);
      expect(mic().className).toContain('arming');
      expect(down({ repeat: true })).toBe(false);
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(box().value).toBe('fix');
      expect(FakeRecognizer.last!.started).toBe(true);
      expect(mic().className).not.toContain('arming');
      expect(down({ repeat: true })).toBe(false);
      FakeRecognizer.last!.say('the test');
      await vi.advanceTimersByTimeAsync(0);
      expect(box().value).toBe('fix the test');
      up();
      expect(FakeRecognizer.last!.stopped).toBe(true);
    });
    it('a tap leaves one space and does not listen', async () => {
      render(<PromptBox view={view} />);
      type('fix'); down(); typeSpace();
      await vi.advanceTimersByTimeAsync(HOLD_MS - 1); up();
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(box().value).toBe('fix ');
      expect(FakeRecognizer.last).toBeUndefined();
      expect(mic().className).not.toContain('arming');
    });
    it('another key during the hold cancels it and is not swallowed', async () => {
      render(<PromptBox view={view} />);
      down(); typeSpace();
      expect(fireEvent.keyDown(box(), { key: 'b' })).toBe(true);
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(FakeRecognizer.last).toBeUndefined();
    });
    it.each([{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }])('Space with %j is not a hold', async mod => {
      render(<PromptBox view={view} />);
      down(mod);
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(FakeRecognizer.last).toBeUndefined();
    });
    it('blur stops a hold', async () => {
      render(<PromptBox view={view} />);
      down(); typeSpace();
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      fireEvent.blur(box());
      expect(FakeRecognizer.last!.stopped).toBe(true);
    });
    it('Space does not stop listening started by the button', async () => {
      render(<PromptBox view={view} />);
      fireEvent.click(mic()); await vi.advanceTimersByTimeAsync(0);
      down(); up();
      expect(FakeRecognizer.last!.stopped).toBe(false);
    });
    it('a request arriving mid-hold does not swallow the next Space', async () => {
      const { rerender } = render(<PromptBox view={view} />);
      down(); typeSpace();
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      rerender(<PromptBox view={{ ...view, state: 'blocked' }} />);
      await vi.advanceTimersByTimeAsync(0);
      rerender(<PromptBox view={view} />);
      await vi.advanceTimersByTimeAsync(0);
      expect(down()).toBe(true);
    });
    it('a mic click during the hold wins: the space stays and release does not stop it', async () => {
      render(<PromptBox view={view} />);
      type('fix'); down(); typeSpace();
      fireEvent.click(mic());
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(box().value).toBe('fix ');
      up();
      expect(FakeRecognizer.last!.stopped).toBe(false);
    });
    it('repeats as usual where dictation is unsupported', () => {
      vi.unstubAllGlobals();
      render(<PromptBox view={view} />);
      down();
      expect(down({ repeat: true })).toBe(true);
    });
  });
});

describe('PromptBox dictation with the Nemotron engine', () => {
  const INSTALLED = { state: 'installed' as const, bytes: 1 };
  const ABSENT = { state: 'absent' as const };
  beforeEach(() => {
    FakeRecognizer.reset(); vi.stubGlobal('SpeechRecognition', FakeRecognizer);
    resetVoiceForTests();
    Object.assign(nemo, { canCapture: true, h: undefined, starts: 0, stops: 0, cancels: 0 });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); resetVoiceForTests(); });
  const mic = () => screen.getByRole('button', { name: 'Dictate' }) as HTMLButtonElement;
  const show = (voice: Parameters<typeof setVoice>[0]) => { setVoice(voice); return render(<PromptBox view={view} />); };

  it('uses Nemotron when it is the saved engine and installed', async () => {
    show({ engine: 'nemotron', nemotron: INSTALLED });
    expect(mic().title).toBe('Dictate (or hold Space)');
    fireEvent.click(mic());
    expect(nemo.starts).toBe(1);
    expect(FakeRecognizer.last).toBeUndefined();
    nemo.h!.onText('Fix the test.');
    await waitFor(() => expect(box().value).toBe('Fix the test.'));
    expect(box().readOnly).toBe(true);
  });

  it('falls back to the browser engine when Nemotron is saved but not installed, and says so', async () => {
    show({ engine: 'nemotron', nemotron: ABSENT });
    expect(mic().title).toBe('Dictate (or hold Space) — using the browser engine');
    fireEvent.click(mic());
    await waitFor(() => expect(FakeRecognizer.last?.started).toBe(true));
    expect(nemo.starts).toBe(0);
  });

  it('falls back to Nemotron in a browser with no on-device recognition, and says so', () => {
    vi.unstubAllGlobals();
    show({ engine: 'browser', nemotron: INSTALLED });
    expect(mic().disabled).toBe(false);
    expect(mic().title).toBe('Dictate (or hold Space) — using Nemotron');
    fireEvent.click(mic());
    expect(nemo.starts).toBe(1);
  });

  it('does not use Nemotron where the page cannot capture audio', async () => {
    nemo.canCapture = false;
    show({ engine: 'nemotron', nemotron: INSTALLED });
    fireEvent.click(mic());
    await waitFor(() => expect(FakeRecognizer.last?.started).toBe(true));
    expect(nemo.starts).toBe(0);
  });

  it('is disabled with the reason when neither engine can run', () => {
    vi.unstubAllGlobals();
    show({ engine: 'nemotron', nemotron: ABSENT });
    expect(mic().disabled).toBe(true);
    expect(mic().title).toBe('Voice input needs Chrome or Edge 139 or later');
  });

  it('after stop it waits for the last words, however long, and takes them', async () => {
    vi.useFakeTimers();
    show({ engine: 'nemotron', nemotron: INSTALLED });
    fireEvent.click(mic());
    await act(async () => { nemo.h!.onText('one two'); });
    fireEvent.click(mic());
    expect(nemo.stops).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Finishing…')).toBeTruthy();
    expect(box().readOnly).toBe(true);
    expect(mic().getAttribute('aria-pressed')).toBe('true');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); // the browser engine would give up after 1 s
    expect(nemo.cancels).toBe(0);
    await act(async () => { nemo.h!.onText('One, two, three.'); nemo.h!.onEnd(); });
    expect(box().value).toBe('One, two, three.');
    expect(box().readOnly).toBe(false);
    expect(screen.queryByText('Finishing…')).toBeNull();
    expect(api.sendPrompt).not.toHaveBeenCalled();
  });

  it('Escape while finishing keeps the text so far and frees the box', async () => {
    show({ engine: 'nemotron', nemotron: INSTALLED });
    fireEvent.click(mic());
    nemo.h!.onText('one two');
    await waitFor(() => expect(box().value).toBe('one two'));
    fireEvent.click(mic());
    await waitFor(() => expect(screen.getByText('Finishing…')).toBeTruthy());
    fireEvent.keyDown(box(), { key: 'Escape' });
    await waitFor(() => expect(box().readOnly).toBe(false));
    expect(nemo.cancels).toBe(1);
    expect(box().value).toBe('one two');
  });

  it('the mic button while finishing cancels the wait', async () => {
    show({ engine: 'nemotron', nemotron: INSTALLED });
    fireEvent.click(mic());
    fireEvent.click(mic());
    await waitFor(() => expect(screen.getByText('Finishing…')).toBeTruthy());
    fireEvent.click(mic());
    await waitFor(() => expect(mic().getAttribute('aria-pressed')).toBe('false'));
    expect(nemo.stops).toBe(1);
    expect(nemo.cancels).toBe(1);
  });

  it('Escape while listening cancels too', async () => {
    show({ engine: 'nemotron', nemotron: INSTALLED });
    fireEvent.click(mic());
    await waitFor(() => expect(box().readOnly).toBe(true));
    fireEvent.keyDown(box(), { key: 'Escape' });
    await waitFor(() => expect(box().readOnly).toBe(false));
    expect(nemo.cancels).toBe(1);
  });

  it('releasing a held Space asks for the end and does not cancel', async () => {
    vi.useFakeTimers();
    show({ engine: 'nemotron', nemotron: INSTALLED });
    box().focus();
    fireEvent.keyDown(box(), { key: ' ' });
    await act(async () => { await vi.advanceTimersByTimeAsync(HOLD_MS); });
    expect(nemo.starts).toBe(1);
    fireEvent.keyUp(box(), { key: ' ' });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(nemo.stops).toBe(1);
    expect(nemo.cancels).toBe(0);
  });

  it('a failure from the engine is shown', async () => {
    show({ engine: 'nemotron', nemotron: INSTALLED });
    fireEvent.click(mic());
    nemo.h!.onEnd('Dictation is already in use in another tab');
    await waitFor(() => expect(screen.getByText('Dictation is already in use in another tab')).toBeTruthy());
    expect(box().readOnly).toBe(false);
  });

  it('after Nemotron fails the page asks the service again, and falls back when it no longer loads', async () => {
    show({ engine: 'nemotron', nemotron: INSTALLED });
    const broken = { engine: 'nemotron', nemotron: { state: 'failed', reason: 'installed, but it could not be loaded: x', installed: true } };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => broken })));
    fireEvent.click(mic());
    nemo.h!.onEnd('x');
    await waitFor(() => expect(mic().title).toBe('Dictate (or hold Space) — using the browser engine'));
    fireEvent.click(mic());
    await waitFor(() => expect(FakeRecognizer.last?.started).toBe(true));
    expect(nemo.starts).toBe(1);
  });

  it('a page that could not ask the service at first asks again when dictation starts', async () => {
    show(null);
    const fetched = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ engine: 'nemotron', nemotron: INSTALLED }) }));
    vi.stubGlobal('fetch', fetched);
    fireEvent.click(mic()); // this one still goes to the browser engine
    await waitFor(() => expect(FakeRecognizer.last?.started).toBe(true));
    expect(fetched).toHaveBeenCalledTimes(1);
    FakeRecognizer.last!.end();
    await waitFor(() => expect(mic().getAttribute('aria-pressed')).toBe('false'));
    fireEvent.click(mic());
    expect(nemo.starts).toBe(1);
  });
});
