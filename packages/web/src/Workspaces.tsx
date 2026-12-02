import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SessionView } from '@0v5rvi5w/service/store';
import type { GitSummary } from '@0v5rvi5w/service/workspaces';
import { fetchGit } from './api';
import { navigate, type Route } from './route';
import { Tree } from './Tree';
import { Viewer } from './Viewer';

export interface WorkspacesProps {
  views: SessionView[];
  route: Route;
  hidden: boolean;
  onOpenSession: (key: string) => void;
  /** Opens the resume dialog on this workspace's folder. */
  onResume?: (cwd: string) => void;
}
export interface Workspace { cwd: string; folder: string; sessions: SessionView[] }

/** How often the changed-files list is fetched again while it is on screen. */
export const GIT_POLL_MS = 5000;

/** One workspace per folder that has a running session, by folder name. */
export function workspacesOf(views: SessionView[]): Workspace[] {
  const by = new Map<string, Workspace>();
  for (const v of views) {
    if (!v.cwd) continue;
    let w = by.get(v.cwd);
    if (!w) { w = { cwd: v.cwd, folder: v.folder, sessions: [] }; by.set(v.cwd, w); }
    w.sessions.push(v);
  }
  return [...by.values()].sort((a, b) => a.folder.localeCompare(b.folder) || a.cwd.localeCompare(b.cwd));
}

function Section({ ws, git, open, route, refresh, onToggle, onOpenSession, onResume }: {
  ws: Workspace; git: GitSummary | undefined; open: boolean; route: Route; refresh: number;
  onToggle: () => void; onOpenSession: (key: string) => void; onResume?: (cwd: string) => void;
}) {
  const [all, setAll] = useState(false);
  const here = route.tab === 'workspaces' && route.root === ws.cwd ? route : undefined;
  const head = useRef<HTMLButtonElement>(null);
  // Arriving from a link to this workspace brings it into view.
  useEffect(() => { if (here) head.current?.scrollIntoView({ block: 'nearest' }); }, [here?.root]);
  const go = (r: { path: string; view?: 'diff' } | { dir: string }) =>
    navigate({ tab: 'workspaces', root: ws.cwd, ...r }, { replace: true });
  const repo = git?.repo ? git : undefined;
  return (
    <section class="ws">
      <button class="ws-head" ref={head} aria-expanded={open} title={ws.cwd} onClick={onToggle}>
        <span class="tree-mark">{open ? '▾' : '▸'}</span>
        <span class="ws-name">{ws.folder}</span>
        {repo && (repo.branch || repo.detached) && <span class="ws-branch">{`⎇ ${repo.branch ?? repo.detached}`}</span>}
      </button>
      {open && (
        <div class="ws-body">
          {onResume && <button class="ws-resume" onClick={() => onResume(ws.cwd)}>Resume…</button>}
          {ws.sessions.map(s => (
            <button class={`ws-session state-${s.held ? 'working' : s.state}`} key={s.key} onClick={() => onOpenSession(s.key)}>
              {/* Held: the turn is over but its background agents still run, so it is not done. */}
              <span class="ws-state">{s.held ? 'working' : s.state === 'done-unseen' ? 'done' : s.state}</span>
              <span class="ws-session-name">{s.name}</span>
            </button>
          ))}
          {repo && (
            <>
              <div class="ws-label">{`Changed (${repo.changed.length + repo.more})`}</div>
              {repo.changed.map(c => {
                const dir = c.path.endsWith('/');
                const path = dir ? c.path.replace(/\/+$/, '') : c.path;
                const sel = !!here && (here.path === path || here.dir === path);
                return (
                  <button
                    class={`ws-change${sel ? ' selected' : ''}`} key={c.path} title={c.path}
                    onClick={() => go(dir ? { dir: path } : c.status === '?' ? { path } : { path, view: 'diff' })}
                  >
                    <span class={`ws-status st-${c.status === '?' ? 'new' : c.status}`}>{c.status}</span>
                    <span class="ws-path">{c.path}</span>
                  </button>
                );
              })}
              {repo.more > 0 && <div class="tree-note">{`and ${repo.more} more`}</div>}
            </>
          )}
          <div class="ws-label">
            <span>Files</span>
            <label class="toggle">
              show all
              <button role="switch" aria-label="show all" aria-checked={all} onClick={() => setAll(!all)}>{all ? 'on' : 'off'}</button>
            </label>
          </div>
          <Tree
            root={ws.cwd} all={all} refresh={refresh}
            selected={here?.path} reveal={here?.path ?? here?.dir} revealDir={!here?.path && !!here?.dir}
            onOpen={path => go({ path })}
          />
        </div>
      )}
    </section>
  );
}

export function Workspaces({ views, route, hidden, onOpenSession, onResume }: WorkspacesProps) {
  const list = workspacesOf(views);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [gits, setGits] = useState<Record<string, GitSummary>>({});
  const [refresh, setRefresh] = useState(0);
  const root = route.tab === 'workspaces' ? route.root : undefined;
  const known = root !== undefined && list.some(w => w.cwd === root);

  useEffect(() => {
    if (root && known) setOpen(prev => (prev.has(root) ? prev : new Set(prev).add(root)));
  }, [root, known]);

  // The expanded workspaces' git state, kept fresh while this tab is on screen.
  const openKey = list.filter(w => open.has(w.cwd)).map(w => w.cwd).join('\0');
  useEffect(() => {
    if (hidden || !openKey) return;
    let live = true;
    const flying = new Set<string>();
    const load = () => {
      // Nobody is looking while the browser tab is in the background.
      if (document.hidden) return;
      for (const cwd of openKey.split('\0')) {
        // A slow repository must not pile up git processes: one question at a time per folder.
        if (flying.has(cwd)) continue;
        flying.add(cwd);
        void fetchGit(cwd).then(g => {
          flying.delete(cwd);
          if (!live) return;
          setGits(prev => (JSON.stringify(prev[cwd]) === JSON.stringify(g) ? prev : { ...prev, [cwd]: g }));
        });
      }
    };
    load();
    const t = setInterval(load, GIT_POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, [hidden, openKey, refresh]);

  const toggle = (cwd: string) => setOpen(prev => {
    const next = new Set(prev);
    if (next.has(cwd)) next.delete(cwd); else next.add(cwd);
    return next;
  });

  const onRefresh = useCallback(() => setRefresh(n => n + 1), []);
  const file = route.tab === 'workspaces' && known ? route : undefined;
  const repo = root !== undefined && gits[root]?.repo ? gits[root] : undefined;
  const changed = repo && 'changed' in repo ? repo.changed.find(c => c.path === file?.path)?.status : undefined;
  const hasHead = repo && 'head' in repo ? repo.head : false;
  // The same element while nothing about the open file changed: see Viewer.
  const viewer = useMemo(() => (file?.root && file.path
    ? <Viewer
        key={`${file.root}\0${file.path}`}
        root={file.root} path={file.path} line={file.line} endLine={file.endLine} view={file.view}
        changed={changed} hasHead={hasHead} refresh={refresh} onRefresh={onRefresh}
      />
    : null), [file?.root, file?.path, file?.line, file?.endLine, file?.view, changed, hasHead, refresh, onRefresh]);

  return (
    <div class="workspaces" hidden={hidden}>
      <nav class="ws-list" aria-label="Workspaces">
        {list.length === 0 && <div class="tree-note">No running sessions.</div>}
        {list.map(w => (
          <Section
            key={w.cwd} ws={w} git={gits[w.cwd]} open={open.has(w.cwd)} route={route} refresh={refresh}
            onToggle={() => toggle(w.cwd)} onOpenSession={onOpenSession} onResume={onResume}
          />
        ))}
      </nav>
      <div class="ws-view">
        {root !== undefined && !known
          ? <div class="viewer-empty">This workspace has no running session any more.</div>
          : viewer ?? <div class="viewer-empty">Choose a file.</div>}
      </div>
    </div>
  );
}
