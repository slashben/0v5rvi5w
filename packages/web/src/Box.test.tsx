// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

vi.mock('./api', () => ({ markSeen: vi.fn(async () => {}), jump: vi.fn(async () => ({ ok: true })) }));
import { Box } from './Box';

const view: SessionView = {
  key: '1', name: 'n', cwd: '/a/b', folder: 'b', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 0, stateSince: 0, rev: 1, control: 'none', asks: [], awaitingAnswer: false, color: 0,
};
const box = (v: SessionView) => render(<Box view={v} now={0} selected={false} onOpen={() => {}} />).container;
afterEach(cleanup);

describe('Box model label', () => {
  it('shows the family at the end of the bottom line, with the full name as its title', () => {
    const line = box({ ...view, model: 'claude-opus-5-5' }).querySelector('.line')!;
    const el = line.querySelector('.model')!;
    expect(el.textContent).toBe('opus');
    expect(el.getAttribute('title')).toBe('Opus 5.5');
    expect(line.lastElementChild).toBe(el);
    expect(line.textContent).toBe('No activity yetopus');
  });

  it('review focus 5: a blocked box keeps its text and still carries the label', () => {
    const line = box({ ...view, state: 'blocked', column: 'waiting', blockedKind: 'permission', line: 'Bash: rm x', model: 'claude-fable-5-2' }).querySelector('.line')!;
    expect(line.firstChild!.textContent).toBe('⚠ Permission: Bash: rm x');
    expect(line.querySelector('.model')!.textContent).toBe('fable');
  });

  it('shows no label when the model is unknown', () => {
    expect(box(view).querySelector('.model')).toBeNull();
  });
});

describe('Box workspace color', () => {
  it('the stripe uses the color the service assigned', () => {
    const el = box({ ...view, color: 11 }).querySelector('.box') as HTMLElement;
    expect(el.style.getPropertyValue('--stripe')).toBe('var(--ws-11)');
    expect(el.classList.contains('color-shared')).toBe(false);
  });

  it('a color shared with another workspace is marked', () => {
    const el = box({ ...view, color: 3, colorShared: true }).querySelector('.box')!;
    expect(el.classList.contains('color-shared')).toBe(true);
  });
});
