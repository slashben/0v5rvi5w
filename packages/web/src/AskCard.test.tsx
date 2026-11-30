// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { AskView } from '@0v5rvi5w/core';

vi.mock('./api', () => ({ answerAsk: vi.fn(async () => ({ ok: true })) }));
import * as api from './api';
import { AskCard } from './AskCard';

const perm: AskView = {
  id: 'a1', kind: 'permission', tool: 'Bash', summary: 'npm run migrate', input: { command: 'npm run migrate' },
  suggestions: [{ index: 0, label: 'Always allow Bash(npm run *)' }, { index: 1, label: 'Always allow Bash' }], at: 1,
};
const fruit: AskView = {
  id: 'q1', kind: 'question', tool: 'AskUserQuestion', summary: 'q', input: {}, suggestions: [], at: 1,
  questions: [{ question: 'Which fruit?', header: 'Fruit', options: [{ label: 'Apple', description: 'red' }, { label: 'Banana' }] }],
};
const pizza: AskView = {
  id: 'q2', kind: 'question', tool: 'AskUserQuestion', summary: 'q', input: {}, suggestions: [], at: 1,
  questions: [{ question: 'Toppings?', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Olives' }, { label: 'Ham' }] }],
};
const two: AskView = {
  ...fruit, id: 'q3',
  questions: [...fruit.questions!, { question: 'Size?', options: [{ label: 'S' }, { label: 'L' }] }],
};

afterEach(() => { cleanup(); vi.mocked(api.answerAsk).mockReset(); vi.mocked(api.answerAsk).mockResolvedValue({ ok: true }); });

describe('AskCard permission', () => {
  it('Allow sends an allow answer', async () => {
    render(<AskCard sessionKey="k" ask={perm} />);
    expect(screen.getByText('Permission: Bash')).toBeTruthy();
    expect(screen.getByText('npm run migrate')).toBeTruthy();
    fireEvent.click(screen.getByText('Allow'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k', { askId: 'a1', behavior: 'allow' }));
  });
  it('a suggestion button sends its index', async () => {
    render(<AskCard sessionKey="k" ask={perm} />);
    fireEvent.click(screen.getByText('Always allow Bash'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k', { askId: 'a1', behavior: 'allow', suggestion: 1 }));
  });
  it('input is expandable', () => {
    const { container } = render(<AskCard sessionKey="k" ask={perm} />);
    expect(container.querySelector('pre')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /input/i }));
    expect(container.querySelector('pre')?.textContent).toContain('"command"');
  });
  it('Deny needs confirm and carries the message', async () => {
    render(<AskCard sessionKey="k" ask={perm} />);
    fireEvent.click(screen.getByText('Deny'));
    expect(api.answerAsk).not.toHaveBeenCalled();
    fireEvent.input(screen.getByPlaceholderText('Message (optional)'), { target: { value: 'not now' } });
    fireEvent.click(screen.getByText('Confirm deny'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k', { askId: 'a1', behavior: 'deny', message: 'not now' }));
  });
  it('Confirm deny without a message sends none', async () => {
    render(<AskCard sessionKey="k" ask={perm} />);
    fireEvent.click(screen.getByText('Deny'));
    fireEvent.click(screen.getByText('Confirm deny'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k', { askId: 'a1', behavior: 'deny' }));
  });
  it('shows the failure reason and re-enables the buttons', async () => {
    let release!: (r: { ok: boolean; reason?: string }) => void;
    vi.mocked(api.answerAsk).mockReturnValueOnce(new Promise(r => { release = r; }));
    render(<AskCard sessionKey="k" ask={perm} />);
    fireEvent.click(screen.getByText('Allow'));
    await waitFor(() => expect((screen.getByText('Allow') as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByText('Deny') as HTMLButtonElement).disabled).toBe(true);
    release({ ok: false, reason: 'request no longer pending' });
    await waitFor(() => expect(screen.getByText('request no longer pending')).toBeTruthy());
    expect((screen.getByText('Allow') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('AskCard question', () => {
  it('single question, single select: clicking an option submits it', async () => {
    render(<AskCard sessionKey="k" ask={fruit} />);
    expect(screen.getByText('Which fruit?')).toBeTruthy();
    expect(screen.getByText('red')).toBeTruthy();
    fireEvent.click(screen.getByText('Banana'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k',
      { askId: 'q1', behavior: 'allow', answers: { 'Which fruit?': 'Banana' } }));
  });
  it('multi-select joins labels with ", " on Submit', async () => {
    render(<AskCard sessionKey="k" ask={pizza} />);
    fireEvent.click(screen.getByText('Cheese'));
    fireEvent.click(screen.getByText('Olives'));
    expect(api.answerAsk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Submit'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k',
      { askId: 'q2', behavior: 'allow', answers: { 'Toppings?': 'Cheese, Olives' } }));
  });
  it('multi-select toggles off', () => {
    render(<AskCard sessionKey="k" ask={pizza} />);
    fireEvent.click(screen.getByText('Cheese'));
    expect((screen.getByText('Submit') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText('Cheese'));
    expect((screen.getByText('Submit') as HTMLButtonElement).disabled).toBe(true);
  });
  it('free text replaces the selection', async () => {
    render(<AskCard sessionKey="k" ask={fruit} />);
    fireEvent.input(screen.getByPlaceholderText('Other…'), { target: { value: 'Mango' } });
    fireEvent.click(screen.getByText('Submit'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k',
      { askId: 'q1', behavior: 'allow', answers: { 'Which fruit?': 'Mango' } }));
  });
  it('Submit is disabled until every question is answered', async () => {
    render(<AskCard sessionKey="k" ask={two} />);
    const submit = screen.getByText('Submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByText('Apple'));
    expect(api.answerAsk).not.toHaveBeenCalled();
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByText('L'));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k',
      { askId: 'q3', behavior: 'allow', answers: { 'Which fruit?': 'Apple', 'Size?': 'L' } }));
  });
  it('Dismiss sends deny', async () => {
    render(<AskCard sessionKey="k" ask={fruit} />);
    fireEvent.click(screen.getByText('Dismiss'));
    await waitFor(() => expect(api.answerAsk).toHaveBeenCalledWith('k', { askId: 'q1', behavior: 'deny' }));
  });
  it('shows the failure reason and re-enables the buttons', async () => {
    vi.mocked(api.answerAsk).mockResolvedValueOnce({ ok: false, reason: 'request no longer pending' });
    render(<AskCard sessionKey="k" ask={fruit} />);
    fireEvent.click(screen.getByText('Banana'));
    await waitFor(() => expect(screen.getByText('request no longer pending')).toBeTruthy());
    expect((screen.getByText('Banana').closest('button') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('AskCard subagent tag', () => {
  it('M7: shows a subagent tag in the heading when the request comes from a subagent', () => {
    const { container, unmount } = render(<AskCard sessionKey="k" ask={{ ...perm, agentId: 'agent-1' }} />);
    expect(container.querySelector('.ask-title')?.textContent).toContain('subagent');
    unmount();
    const q = render(<AskCard sessionKey="k" ask={{ ...fruit, agentId: 'agent-1' }} />);
    expect(q.container.querySelector('.ask-title')?.textContent).toContain('subagent');
  });
  it('M7: no tag for the main agent', () => {
    render(<AskCard sessionKey="k" ask={perm} />);
    expect(screen.queryByText('subagent')).toBeNull();
  });
});
