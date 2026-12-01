import { useEffect, useRef, useState } from 'preact/hooks';
import type { TreeEntry } from '@0v5rvi5w/service/workspaces';
import { fetchTree } from './api';

type Listing = { entries: TreeEntry[]; more: number } | 'failed';
const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
/** 'a/b/c.ts' → ['a', 'a/b']; with `self`, the path itself too. */
function ancestors(path: string, self: boolean): string[] {
  const parts = path.split('/').filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length + (self ? 1 : 0); i++) out.push(parts.slice(0, i).join('/'));
  return out;
}

export interface TreeProps {
  root: string;
  /** Also list ignored entries. */
  all: boolean;
  selected?: string;
  /** A path to bring into view: its folders are expanded. With `revealDir` it is a folder and is expanded too. */
  reveal?: string;
  revealDir?: boolean;
  /** Changing this number fetches every open folder again. */
  refresh: number;
  onOpen: (path: string) => void;
}

/** A workspace's files. A folder's entries are fetched when it is first expanded. */
export function Tree({ root, all, selected, reveal, revealDir, refresh, onOpen }: TreeProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(['']));
  const [lists, setLists] = useState<Map<string, Listing>>(() => new Map());
  // Answers that belong to an earlier root, toggle state or refresh are dropped.
  const gen = useRef(0);
  const asked = useRef<Set<string>>(new Set());
  const scrolled = useRef<string | undefined>();

  useEffect(() => {
    gen.current++;
    asked.current = new Set();
    setLists(new Map());
  }, [root, all, refresh]);

  useEffect(() => {
    if (!reveal) return;
    const dirs = ancestors(reveal, !!revealDir);
    setOpen(prev => (dirs.every(d => prev.has(d)) ? prev : new Set([...prev, ...dirs])));
    scrolled.current = undefined;
  }, [reveal, revealDir]);

  useEffect(() => {
    const mine = gen.current;
    for (const dir of open) {
      if (asked.current.has(dir)) continue;
      // A folder is asked for only once its parent is known to list it (or it is the root).
      if (dir !== '' && !ancestors(dir, false).concat(['']).every(a => lists.has(a))) continue;
      asked.current.add(dir);
      void fetchTree(root, dir, all).then(l => {
        if (gen.current !== mine) return;
        setLists(prev => new Map(prev).set(dir, l ?? 'failed'));
      });
    }
  }, [open, lists, root, all, refresh]);

  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!reveal || scrolled.current === reveal || !target.current) return;
    scrolled.current = reveal;
    target.current.scrollIntoView({ block: 'nearest' });
  });

  const toggle = (dir: string) => setOpen(prev => {
    const next = new Set(prev);
    if (next.has(dir)) next.delete(dir); else next.add(dir);
    return next;
  });

  const level = (dir: string, depth: number) => {
    const l = lists.get(dir);
    if (!l) return null;
    const pad = { paddingLeft: `${depth * 14 + 4}px` };
    if (l === 'failed') return <div class="tree-note" style={pad}>Could not list this folder</div>;
    return (
      <>
        {l.entries.map(e => {
          const path = join(dir, e.name);
          const isOpen = e.type === 'dir' && open.has(path);
          const cls = `tree-row${e.ignored ? ' ignored' : ''}${path === selected ? ' selected' : ''}`;
          return (
            <div key={path}>
              <div
                class={cls} style={pad} role="button" tabIndex={0}
                ref={path === reveal ? target : undefined}
                aria-expanded={e.type === 'dir' ? isOpen : undefined}
                onClick={() => (e.type === 'dir' ? toggle(path) : onOpen(path))}
                onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); if (e.type === 'dir') toggle(path); else onOpen(path); } }}
              >
                <span class="tree-mark">{e.type === 'dir' ? (isOpen ? '▾' : '▸') : ' '}</span>
                <span class="tree-name">{e.name}</span>
              </div>
              {isOpen && level(path, depth + 1)}
            </div>
          );
        })}
        {l.more > 0 && <div class="tree-note" style={pad}>{`${l.more} more not shown`}</div>}
      </>
    );
  };

  return <div class="tree">{level('', 0)}</div>;
}
