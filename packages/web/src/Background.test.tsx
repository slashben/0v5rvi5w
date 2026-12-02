// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/preact';
import { Background } from './Background';

afterEach(cleanup);

describe('Background', () => {
  it('renders nothing without tasks', () => {
    expect(render(<Background tasks={[]} now={0} />).container.firstChild).toBeNull();
  });

  it('one row per task: label, running time, and the agent activity', () => {
    render(<Background now={75_000} tasks={[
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
});
