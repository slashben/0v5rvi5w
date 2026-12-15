import type { FunctionComponent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { loadTheme, setTheme, type Theme } from './theme';
import { Settings } from './Settings';
import type { Column } from '@0v5rvi5w/core';
import type { SessionView } from '@0v5rvi5w/service/store';
import { fetchRestoreList, subscribe } from './api';
import type { RestoreView } from '@0v5rvi5w/service/history';
import { Box } from './Box';
import { NewSession } from './NewSession';
import { ResumeSession } from './ResumeSession';
import { RestoreSessions } from './RestoreSessions';
import { grouped, ordered } from './order';
import { Panel } from './Panel';
import { navigate, useRoute, type Route } from './route';
import type { WorkspacesProps } from './Workspaces';

const COLUMNS: { id: Column; title: string }[] = [
  { id: 'waiting', title: 'WAITING' },
  { id: 'working', title: 'WORKING' },
  { id: 'idle', title: 'IDLE' },
];
const GROUP_KEY = '0v5rvi5w.group';

function loadGroup(): boolean {
  try { return localStorage.getItem(GROUP_KEY) === '1'; } catch { return false; }
}

export function Board() {
  const [views, setViews] = useState<SessionView[]>([]);
  const [up, setUp] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [group, setGroup] = useState(loadGroup);
  const [theme, setThemeName] = useState(loadTheme);
  const [openKey, setOpenKey] = useState<string | undefined>();
  const [creating, setCreating] = useState(false);
  // Open while the resume dialog shows; `cwd` is the workspace it starts on (absent: the newest).
  const [resumeFrom, setResumeFrom] = useState<{ cwd?: string } | undefined>();
  // The panel widens while you work in it, and opens narrow.
  const [wide, setWide] = useState(false);
  const select = (key: string | undefined) => { setOpenKey(key); setWide(false); };
  const route = useRoute();
  const onSessions = route.tab === 'sessions';
  const onWorkspaces = route.tab === 'workspaces';
  // The Workspaces code is fetched on the first visit and then stays mounted, as the board does.
  const [Ws, setWs] = useState<FunctionComponent<WorkspacesProps> | undefined>();
  const lastWs = useRef<Route>({ tab: 'workspaces' });
  if (route.tab === 'workspaces') lastWs.current = route;
  useEffect(() => {
    if (!onWorkspaces || Ws) return;
    let live = true;
    void import('./Workspaces').then(m => { if (live) setWs(() => m.Workspaces); });
    return () => { live = false; };
  }, [onWorkspaces, Ws]);

  useEffect(() => {
    // Escape collapses the panel, unless something else handled it or it would clear typed text.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target;
      if ((t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) && t.value !== '') return;
      setWide(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  // The restore offer: asked when the first update shows no sessions, and each time the board becomes empty.
  const [restoreView, setRestoreView] = useState<RestoreView | undefined>();
  const count = useRef<number | undefined>(undefined);
  useEffect(() => subscribe(v => {
    setViews(v); setNow(Date.now());
    const before = count.current;
    count.current = v.length;
    if (v.length > 0 || before === 0) return;
    void fetchRestoreList().then(r => {
      // Sessions appeared meanwhile: the offer no longer applies.
      if (r && count.current === 0 && r.sessions.some(s => s.restorable)) setRestoreView(r);
    });
  }, setUp), []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const waiting = views.filter(v => v.column === 'waiting').length;
  useEffect(() => { document.title = waiting > 0 ? `(${waiting}) 0v5rvi5w` : '0v5rvi5w'; }, [waiting]);

  const chooseGroup = (next: boolean) => {
    setGroup(next);
    try { localStorage.setItem(GROUP_KEY, next ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  const chooseTheme = (next: Theme) => { setTheme(next); setThemeName(next); };

  const openView = views.find(v => v.key === openKey);
  const box = (v: SessionView) => <Box key={v.key} view={v} now={now} selected={v.key === openKey} onOpen={select} />;

  return (
    <div class={`app${up ? '' : ' down'}${openView ? ' has-panel' : ''}${openView && wide ? ' panel-wide' : ''}`}>
      {!up && <div class="banner" role="alert">Service unreachable. Retrying…</div>}
      <header class="top">
        <div class="top-left">
          <h1>0v5rvi5w</h1>
          <div class="tabs" role="tablist">
            <button role="tab" aria-selected={onSessions} onClick={() => navigate({ tab: 'sessions' })}>Sessions</button>
            <button role="tab" aria-selected={onWorkspaces} onClick={() => navigate(lastWs.current)}>Workspaces</button>
            <button role="tab" aria-selected={route.tab === 'settings'} onClick={() => navigate({ tab: 'settings' })}>Settings</button>
          </div>
        </div>
        <div class="top-actions">
          <button class="newbtn" onClick={() => setResumeFrom({})}>Resume…</button>
          <button class="newbtn" onClick={() => setCreating(true)}>New session</button>
        </div>
      </header>
      <div class="main" hidden={!onSessions}>
        <div class="board" onClick={() => setWide(false)}>
          {COLUMNS.map(c => {
            const count = views.filter(v => v.column === c.id).length;
            return (
              <section class="column" key={c.id}>
                <h2>{`${c.title} (${count})`}</h2>
                {group
                  ? grouped(views, c.id).map(g => (
                      <div class="frame" key={g.cwd}>
                        <button class="frame-label" title={g.cwd} onClick={() => navigate({ tab: 'workspaces', root: g.cwd })}>{g.folder}</button>
                        {g.items.map(box)}
                      </div>
                    ))
                  : ordered(views, c.id).map(box)}
              </section>
            );
          })}
        </div>
        {openView && <Panel key={openView.key} view={openView} now={now} onClose={() => select(undefined)} onActivate={() => setWide(true)} active={onSessions} />}
      </div>
      {Ws && (
        <Ws
          views={views} route={route} hidden={!onWorkspaces}
          onOpenSession={key => { select(key); navigate({ tab: 'sessions' }); }}
          onResume={cwd => setResumeFrom({ cwd })}
        />
      )}
      {/* Mounted only while it shows, so it asks the service again each time it opens. */}
      {route.tab === 'settings' && <Settings theme={theme} onTheme={chooseTheme} group={group} onGroup={chooseGroup} />}
      {creating && <NewSession onClose={() => setCreating(false)} />}
      {restoreView && <RestoreSessions view={restoreView} onClose={() => setRestoreView(undefined)} />}
      {resumeFrom && <ResumeSession initialCwd={resumeFrom.cwd} onClose={() => setResumeFrom(undefined)} />}
    </div>
  );
}
