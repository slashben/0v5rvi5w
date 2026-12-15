// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/preact';
import { formatHash, navigate, parseHash, useRoute, type Route } from './route';

afterEach(() => { cleanup(); history.replaceState(null, '', '#/'); });

describe('parseHash', () => {
  it('falls back to Sessions', () => {
    for (const h of ['', '#', '#/', '#/nonsense', '#/workspacesx', 'workspaces']) expect(parseHash(h)).toEqual({ tab: 'sessions' });
  });
  it('#/settings is the settings tab, and formats back', () => {
    expect(parseHash('#/settings')).toEqual({ tab: 'settings' });
    expect(formatHash({ tab: 'settings' })).toBe('#/settings');
  });
  it('#/settingsx and #/settings?x are the sessions tab', () => {
    expect(parseHash('#/settingsx')).toEqual({ tab: 'sessions' });
    expect(parseHash('#/settings?x=1')).toEqual({ tab: 'sessions' });
  });
  it('reads the workspaces forms', () => {
    expect(parseHash('#/workspaces')).toEqual({ tab: 'workspaces' });
    expect(parseHash('#/workspaces?root=%2Fw%2Fr')).toEqual({ tab: 'workspaces', root: '/w/r' });
    expect(parseHash('#/workspaces?root=%2Fw%2Fr&path=src%2Fa.ts&line=42&end=50&view=diff'))
      .toEqual({ tab: 'workspaces', root: '/w/r', path: 'src/a.ts', line: 42, endLine: 50, view: 'diff' });
    expect(parseHash('#/workspaces?root=%2Fw%2Fr&dir=src')).toEqual({ tab: 'workspaces', root: '/w/r', dir: 'src' });
  });
  it('drops bad values', () => {
    const base = '#/workspaces?root=%2Fw&path=a';
    expect(parseHash(`${base}&line=abc`)).toEqual({ tab: 'workspaces', root: '/w', path: 'a' });
    expect(parseHash(`${base}&line=0`)).toEqual({ tab: 'workspaces', root: '/w', path: 'a' });
    expect(parseHash(`${base}&line=-3`)).toEqual({ tab: 'workspaces', root: '/w', path: 'a' });
    expect(parseHash(`${base}&end=9`)).toEqual({ tab: 'workspaces', root: '/w', path: 'a' });
    expect(parseHash(`${base}&line=9&end=4`)).toEqual({ tab: 'workspaces', root: '/w', path: 'a', line: 9 });
    expect(parseHash(`${base}&view=x`)).toEqual({ tab: 'workspaces', root: '/w', path: 'a' });
    expect(parseHash('#/workspaces?path=a')).toEqual({ tab: 'workspaces' });
  });
});

describe('formatHash', () => {
  it('is the inverse of parseHash for the canonical forms', () => {
    for (const h of ['#/', '#/workspaces', '#/workspaces?root=%2Fw%2Fr', '#/workspaces?root=%2Fw%2Fr&path=src%2Fa.ts&line=42&end=50&view=diff', '#/workspaces?root=%2Fw%2Fr&dir=src']) {
      expect(formatHash(parseHash(h))).toBe(h);
    }
  });
  it('round-trips awkward names', () => {
    const r: Route = { tab: 'workspaces', root: '/w/a b+c', path: 'ü #?&%=\n.txt', line: 3 };
    expect(parseHash(formatHash(r))).toEqual(r);
    const d: Route = { tab: 'workspaces', root: '/w/a b', dir: 'x y/#z' };
    expect(parseHash(formatHash(d))).toEqual(d);
  });
});

function Show() {
  const r = useRoute();
  return <div data-testid="r">{JSON.stringify(r)}</div>;
}

describe('navigate and useRoute', () => {
  it('re-renders on navigate and on Back', async () => {
    render(<Show />);
    expect(screen.getByTestId('r').textContent).toBe('{"tab":"sessions"}');
    act(() => navigate({ tab: 'workspaces', root: '/w', path: 'a.ts' }));
    expect(location.hash).toBe('#/workspaces?root=%2Fw&path=a.ts');
    expect(screen.getByTestId('r').textContent).toContain('"path":"a.ts"');
    act(() => { history.replaceState(null, '', '#/'); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(screen.getByTestId('r').textContent).toBe('{"tab":"sessions"}');
  });
  it('pushes by default and replaces on request', () => {
    const n = history.length;
    navigate({ tab: 'workspaces' });
    expect(history.length).toBe(n + 1);
    navigate({ tab: 'workspaces', root: '/w' }, { replace: true });
    expect(history.length).toBe(n + 1);
    expect(location.hash).toBe('#/workspaces?root=%2Fw');
    navigate({ tab: 'workspaces', root: '/w' });
    expect(history.length).toBe(n + 1);
  });
});
