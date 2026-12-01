import { useEffect, useState } from 'preact/hooks';
import type { Column } from '@0v5rvi5w/core';
import type { SessionView } from '@0v5rvi5w/service/store';
import { subscribe } from './api';
import { Box } from './Box';
import { NewSession } from './NewSession';
import { grouped, ordered } from './order';
import { Panel } from './Panel';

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
  const [openKey, setOpenKey] = useState<string | undefined>();
  const [creating, setCreating] = useState(false);

  useEffect(() => subscribe(v => { setViews(v); setNow(Date.now()); }, setUp), []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const waiting = views.filter(v => v.column === 'waiting').length;
  useEffect(() => { document.title = waiting > 0 ? `(${waiting}) 0v5rvi5w` : '0v5rvi5w'; }, [waiting]);

  const toggle = () => {
    const next = !group;
    setGroup(next);
    try { localStorage.setItem(GROUP_KEY, next ? '1' : '0'); } catch { /* storage unavailable */ }
  };

  const openView = views.find(v => v.key === openKey);
  const box = (v: SessionView) => <Box key={v.key} view={v} now={now} selected={v.key === openKey} onOpen={setOpenKey} />;

  return (
    <div class={`app${up ? '' : ' down'}${openView ? ' has-panel' : ''}`}>
      {!up && <div class="banner" role="alert">Service unreachable. Retrying…</div>}
      <header class="top">
        <h1>0v5rvi5w</h1>
        <div class="top-actions">
          <button class="newbtn" onClick={() => setCreating(true)}>New session</button>
          <label class="toggle">
            group by workspace
            <button role="switch" aria-checked={group} onClick={toggle}>{group ? 'on' : 'off'}</button>
          </label>
        </div>
      </header>
      <div class="main">
        <div class="board">
          {COLUMNS.map(c => {
            const count = views.filter(v => v.column === c.id).length;
            return (
              <section class="column" key={c.id}>
                <h2>{`${c.title} (${count})`}</h2>
                {group
                  ? grouped(views, c.id).map(g => (
                      <div class="frame" key={g.cwd}>
                        <div class="frame-label" title={g.cwd}>{g.folder}</div>
                        {g.items.map(box)}
                      </div>
                    ))
                  : ordered(views, c.id).map(box)}
              </section>
            );
          })}
        </div>
        {openView && <Panel key={openView.key} view={openView} now={now} onClose={() => setOpenKey(undefined)} />}
      </div>
      {creating && <NewSession onClose={() => setCreating(false)} />}
    </div>
  );
}
