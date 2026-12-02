// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/preact';
import type { SessionView } from '@0v5rvi5w/service/store';

const count = { viewer: 0 };
vi.mock('./api', () => ({ fetchGit: vi.fn(), fetchTree: vi.fn(async () => ({ entries: [], more: 0 })) }));
vi.mock('./Viewer', () => ({ Viewer: () => { count.viewer++; return <div class="viewer" />; } }));
import * as api from './api';
import type { Route } from './route';
import { Workspaces } from './Workspaces';

const view: SessionView = {
  key: '1', name: 'n', cwd: '/w/repo', folder: 'repo', kind: 'interactive', state: 'idle', column: 'idle',
  hooked: true, line: '', since: 5, stateSince: 5, rev: 1, control: 'none', asks: [], awaitingAnswer: false, color: 0, background: [], held: false,
};
const route: Route = { tab: 'workspaces', root: '/w/repo', path: 'a.ts' };
const git = () => ({ repo: true as const, branch: 'main', head: true, changed: [{ path: 'a.ts', status: 'M' as const }], more: 0 });
const show = () => render(<Workspaces views={[view]} route={route} hidden={false} onOpenSession={() => {}} />);
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let hidden = false;

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.mocked(api.fetchGit).mockReset();
  vi.mocked(api.fetchGit).mockImplementation(async () => git());
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Workspaces git poll', () => {
  it('does not ask while the browser tab is in the background, and asks at once when it returns', async () => {
    show();
    await tick(0);
    expect(api.fetchGit).toHaveBeenCalledTimes(1);
    hidden = true;
    await tick(20_000);
    expect(api.fetchGit).toHaveBeenCalledTimes(1);
    hidden = false;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0); });
    expect(api.fetchGit).toHaveBeenCalledTimes(2);
  });

  it('does not ask again while the last answer is still on its way', async () => {
    let answer!: (g: ReturnType<typeof git>) => void;
    vi.mocked(api.fetchGit).mockImplementation(() => new Promise(res => { answer = res; }));
    show();
    await tick(20_000);
    expect(api.fetchGit).toHaveBeenCalledTimes(1);
    await act(async () => { answer(git()); await vi.advanceTimersByTimeAsync(0); });
    await tick(5000);
    expect(api.fetchGit).toHaveBeenCalledTimes(2);
  });

  it('does not redraw when a poll brings nothing new', async () => {
    show();
    await tick(0);
    const drawn = count.viewer;
    expect(drawn).toBeGreaterThan(0);
    await tick(15_000);
    expect(api.fetchGit).toHaveBeenCalledTimes(4);
    expect(count.viewer).toBe(drawn);
  });
});
