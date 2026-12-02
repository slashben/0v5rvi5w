// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/preact';
import { Background } from './Background';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(75_000); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Background', () => {
  it('renders nothing without tasks', () => {
    expect(render(<Background tasks={[]} />).container.firstChild).toBeNull();
  });

  it('one row per task: label, running time, and the agent activity', () => {
    render(<Background tasks={[
      { id: 'a1', kind: 'agent', label: 'Review branch', agentType: 'general-purpose', startedAt: 0, activity: 'Reading store.ts' },
      { id: 'b1', kind: 'command', label: 'npm run dev', startedAt: 70_000 }]} />);
    const rows = within(screen.getByRole('list', { name: 'Background tasks' })).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Review branch');
    expect(rows[0].textContent).toContain('1m 15s');
    expect(rows[0].textContent).toContain('Reading store.ts');
    expect(rows[1].textContent).toContain('npm run dev');
    expect(rows[1].textContent).toContain('5s');
  });

  it('the running time ticks every second by itself', () => {
    render(<Background tasks={[{ id: 'b1', kind: 'command', label: 'npm run dev', startedAt: 70_000 }]} />);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('5s');
    act(() => { vi.advanceTimersByTime(3000); });
    expect(row.textContent).toContain('8s');
  });
});
