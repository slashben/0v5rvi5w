// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

vi.mock('./api', () => ({
  sendPrompt: vi.fn(async () => ({ ok: true })),
  interrupt: vi.fn(async () => ({ ok: true })),
}));
import * as api from './api';
import { PromptBox } from './PromptBox';

const view: SessionView = {
  key: 'k', name: 'n', cwd: '/a/b', folder: 'b', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 0, stateSince: 0, rev: 1, control: 'tmux', asks: [], awaitingAnswer: false,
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
  it('control none shows the explanation and no textarea', () => {
    render(<PromptBox view={{ ...view, control: 'none' }} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('No remote input for this terminal. Start the session with "0v5rvi5w claude" or in a VS Code terminal.')).toBeTruthy();
  });
});
