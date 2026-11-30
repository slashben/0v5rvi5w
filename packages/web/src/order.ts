import type { Column } from '@0v5rvi5w/core';
import type { SessionView } from '@0v5rvi5w/service/store';

export function ordered(views: SessionView[], column: Column): SessionView[] {
  const list = views.filter(v => v.column === column);
  if (column === 'idle') return list.sort((a, b) => b.since - a.since);
  if (column === 'working') return list.sort((a, b) => a.since - b.since);
  const rank = (v: SessionView) => (v.state === 'blocked' ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || a.since - b.since);
}

export function grouped(views: SessionView[], column: Column): { folder: string; cwd: string; items: SessionView[] }[] {
  const groups = new Map<string, { folder: string; cwd: string; items: SessionView[] }>();
  for (const v of ordered(views, column)) {
    let g = groups.get(v.cwd);
    if (!g) { g = { folder: v.folder, cwd: v.cwd, items: [] }; groups.set(v.cwd, g); }
    g.items.push(v);
  }
  return [...groups.values()];
}
