// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/preact';

const count = { rows: 0, diff: 0 };
vi.mock('./api', () => ({ fetchFile: vi.fn(), fetchDiff: vi.fn() }));
vi.mock('./Code', () => ({ CodeRows: () => { count.rows++; return <div class="code" />; } }));
vi.mock('./Diff', () => ({ Diff: () => { count.diff++; return <div class="diff" />; } }));
import * as api from './api';
import { Viewer } from './Viewer';

afterEach(cleanup);

// The board re-renders on every session event, and the viewer is mounted below it even while hidden.
describe('Viewer re-render', () => {
  it('does not draw an open file again when nothing about it changed', async () => {
    vi.mocked(api.fetchFile).mockResolvedValue({ kind: 'text', text: 'a\nb\n', size: 4 });
    const props = { root: '/w', path: 'a.ts', hasHead: true, refresh: 0 };
    const r = render(<Viewer {...props} onRefresh={() => {}} />);
    await waitFor(() => expect(count.rows).toBe(1));
    for (let i = 0; i < 3; i++) r.rerender(<Viewer {...props} onRefresh={() => {}} />);
    expect(count.rows).toBe(1);
    r.rerender(<Viewer {...props} line={2} onRefresh={() => {}} />);
    expect(count.rows).toBe(2);
  });
  it('does not draw an open diff again either', async () => {
    vi.mocked(api.fetchDiff).mockResolvedValue({ diff: '@@ -1 +1 @@\n-a\n+b\n', truncated: false });
    const props = { root: '/w', path: 'a.ts', hasHead: true, refresh: 0, view: 'diff' as const, changed: 'M' as const };
    const r = render(<Viewer {...props} onRefresh={() => {}} />);
    await waitFor(() => expect(count.diff).toBe(1));
    for (let i = 0; i < 3; i++) r.rerender(<Viewer {...props} onRefresh={() => {}} />);
    expect(count.diff).toBe(1);
  });
});
