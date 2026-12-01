import { useEffect, useRef, useState } from 'preact/hooks';
import type { ResumeList, ResumeRow } from '@0v5rvi5w/service/history';
import { fetchResumeList, resumeSession } from './api';
import { ago } from './format';

/** `/home/me/x` shown as `~/x`. */
function short(path: string, home: string): string {
  return path === home ? '~' : home && path.startsWith(home + '/') ? '~' + path.slice(home.length) : path;
}
/** `~` expanded and trailing slashes removed, so a typed path, the board's path and the transcript's path compare equal. */
function norm(path: string, home: string): string {
  const p = path.trim();
  const full = p === '~' ? home : p.startsWith('~/') ? home + p.slice(1) : p;
  return full.replace(/\/+$/, '') || '/';
}
const label = (r: ResumeRow): string => r.name || r.title || '(untitled)';
function when(ms: number): string {
  const a = ago(ms);
  return a === 'just now' ? a : `${a} ago`;
}

/** Choose a workspace, then one of its closed sessions, and resume it in a new terminal window. All checks are the service's. */
export function ResumeSession({ initialCwd, onClose }: { initialCwd?: string; onClose: () => void }) {
  const [list, setList] = useState<ResumeList | undefined>();
  const [cwd, setCwd] = useState('');
  const [picked, setPicked] = useState<string | undefined>();
  const [model, setModel] = useState('');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  // State updates land after the event: a ref keeps a second click in the same tick from sending twice.
  const busy = useRef(false);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void fetchResumeList().then(l => {
      if (!live) return;
      if (!l) { setFailure('service unreachable'); return; }
      setList(l);
      const want = initialCwd !== undefined ? l.workspaces.find(w => norm(w.cwd, l.home) === norm(initialCwd, l.home)) : undefined;
      const start = want ?? l.workspaces[0];
      setCwd(start ? short(start.cwd, l.home) : initialCwd ?? '');
      setPicked(start?.sessions[0]?.sessionId);
    });
    first.current?.focus();
    return () => { live = false; };
  }, []);

  const home = list?.home ?? '';
  const ws = list?.workspaces.find(w => norm(w.cwd, home) === norm(cwd, home));
  const rows = ws?.sessions ?? [];
  const chosen = rows.find(r => r.sessionId === picked);
  const ready = chosen !== undefined && !pending;

  const changeCwd = (e: Event) => {
    const v = (e.currentTarget as HTMLInputElement).value;
    setCwd(v);
    setPicked(list?.workspaces.find(w => norm(w.cwd, home) === norm(v, home))?.sessions[0]?.sessionId);
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!ready || busy.current) return;
    busy.current = true;
    setPending(true);
    setFailure(undefined);
    const r = await resumeSession({ sessionId: chosen.sessionId, model });
    busy.current = false;
    setPending(false);
    if (r.ok) onClose(); else setFailure(r.reason ?? 'could not resume the session');
  };

  return (
    <div class="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="rs-title"
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
        <h2 id="rs-title">Resume session</h2>
        <form onSubmit={submit}>
          <label for="rs-cwd">Workspace</label>
          <input id="rs-cwd" ref={first} type="text" list="rs-workspaces" value={cwd} onInput={changeCwd}
            autocomplete="off" spellcheck={false} />
          <datalist id="rs-workspaces">
            {(list?.workspaces ?? []).map(w => <option key={w.cwd} value={short(w.cwd, home)} />)}
          </datalist>

          <div class="rs-list" role="radiogroup" aria-label="Sessions">
            {list && rows.length === 0 && <div class="rs-none">No closed sessions here.</div>}
            {rows.map(r => (
              <label class="rs-row" key={r.sessionId}>
                <input type="radio" name="rs-session" value={r.sessionId} checked={r.sessionId === picked}
                  onChange={() => setPicked(r.sessionId)} />
                <span class="rs-text">
                  <span class="rs-line">
                    <span class="rs-name">{label(r)}</span>
                    <span class="rs-when">{when(Date.now() - r.lastActive)}</span>
                    <span class="rs-config">{short(r.configDir, home)}</span>
                  </span>
                  <span class="rs-prompt" title={r.lastPrompt}>{r.lastPrompt}</span>
                </span>
              </label>
            ))}
          </div>

          <label for="rs-model">Model</label>
          <select id="rs-model" value={model} onChange={e => setModel((e.currentTarget as HTMLSelectElement).value)}>
            <option value="">{chosen?.model ? `session's own (${chosen.model})` : "session's own"}</option>
            {(list?.models ?? []).map(m => <option key={m} value={m}>{m}</option>)}
          </select>

          {failure && <div class="failure" role="alert">{failure}</div>}
          <div class="ns-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button type="submit" class="primary" disabled={!ready}>{pending ? 'Resuming…' : 'Resume'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
