import { useEffect, useState } from 'preact/hooks';

/** Where the page is. The location hash is the only source of it, so Back and reload work. */
export type Route =
  | { tab: 'sessions' }
  | { tab: 'settings' }
  | { tab: 'workspaces'; root?: string; path?: string; dir?: string; line?: number; endLine?: number; view?: 'diff' };

const CHANGE = '0v5rvi5w:route';
const positive = (s: string | null): number | undefined => {
  if (s === null || !/^\d+$/.test(s)) return undefined;
  const n = Number(s);
  return n > 0 && Number.isSafeInteger(n) ? n : undefined;
};

export function parseHash(hash: string): Route {
  if (hash === '#/settings') return { tab: 'settings' };
  const m = /^#\/workspaces(?:\?(.*))?$/s.exec(hash);
  if (!m) return { tab: 'sessions' };
  const q = new URLSearchParams(m[1] ?? '');
  const root = q.get('root') || undefined;
  if (!root) return { tab: 'workspaces' };
  const path = q.get('path') || undefined;
  if (!path) {
    const dir = q.get('dir') || undefined;
    return { tab: 'workspaces', root, ...(dir ? { dir } : {}) };
  }
  const line = positive(q.get('line'));
  const end = line !== undefined ? positive(q.get('end')) : undefined;
  return {
    tab: 'workspaces', root, path,
    ...(line !== undefined ? { line } : {}),
    ...(end !== undefined && line !== undefined && end > line ? { endLine: end } : {}),
    ...(q.get('view') === 'diff' ? { view: 'diff' as const } : {}),
  };
}

export function formatHash(r: Route): string {
  if (r.tab === 'sessions') return '#/';
  if (r.tab === 'settings') return '#/settings';
  if (!r.root) return '#/workspaces';
  const q = new URLSearchParams();
  q.set('root', r.root);
  if (r.path) {
    q.set('path', r.path);
    if (r.line) { q.set('line', String(r.line)); if (r.endLine) q.set('end', String(r.endLine)); }
    if (r.view) q.set('view', r.view);
  } else if (r.dir) q.set('dir', r.dir);
  return `#/workspaces?${q.toString()}`;
}

/** Goes to a route. A push can be undone with the browser's Back; a replace cannot. */
export function navigate(r: Route, opts: { replace?: boolean } = {}): void {
  const hash = formatHash(r);
  if (opts.replace) history.replaceState(null, '', hash);
  else if (hash !== (location.hash || '#/')) history.pushState(null, '', hash);
  window.dispatchEvent(new Event(CHANGE));
}

export function useRoute(): Route {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    on();
    window.addEventListener(CHANGE, on);
    window.addEventListener('hashchange', on);
    window.addEventListener('popstate', on);
    return () => {
      window.removeEventListener(CHANGE, on);
      window.removeEventListener('hashchange', on);
      window.removeEventListener('popstate', on);
    };
  }, []);
  return parseHash(hash);
}
