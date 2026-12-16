import { useEffect, useRef, useState } from 'preact/hooks';
import type { RestoreView } from '@0v5rvi5w/service/history';
import { forgetRestore, resumeSession } from './api';
import { timeAgo } from './format';
import { label, short } from './ResumeSession';

type Status = { kind: 'starting' } | { kind: 'restored' } | { kind: 'failed'; reason: string };

/**
 * Offered when the board is empty: the sessions that were open before (usually a restart). Restore resumes the
 * ticked ones one at a time through the Resume route; every answer takes the rest off the list.
 */
export function RestoreSessions({ view, onClose }: { view: RestoreView; onClose: () => void }) {
  const rows = view.sessions;
  const [ticked, setTicked] = useState(() => new Set(rows.filter(r => r.restorable).map(r => r.sessionId)));
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  // State updates land after the event: a ref keeps a second click in the same tick from starting a second pass.
  const busy = useRef(false);
  // It opens by itself: focus moves into it so Esc and the keyboard work at once.
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { dialog.current?.focus(); }, []);

  const notNow = () => {
    if (busy.current) return;
    void forgetRestore(rows.map(r => r.sessionId));
    onClose();
  };
  const toggle = (id: string) => setTicked(t => {
    const n = new Set(t);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const restore = async () => {
    if (busy.current || ticked.size === 0) return;
    busy.current = true;
    setRunning(true);
    const chosen = rows.filter(r => ticked.has(r.sessionId));
    const rest = rows.filter(r => !ticked.has(r.sessionId)).map(r => r.sessionId);
    if (rest.length) void forgetRestore(rest);
    let failed = false;
    for (const r of chosen) {
      setStatus(s => ({ ...s, [r.sessionId]: { kind: 'starting' } }));
      const res = await resumeSession({ sessionId: r.sessionId, model: '' });
      if (!res.ok) failed = true;
      setStatus(s => ({ ...s, [r.sessionId]: res.ok ? { kind: 'restored' } : { kind: 'failed', reason: res.reason ?? 'could not resume the session' } }));
    }
    setRunning(false);
    if (failed) setDone(true); else onClose();
  };

  const statusText = (id: string): string | undefined => {
    const s = status[id];
    return s?.kind === 'starting' ? 'starting…' : s?.kind === 'restored' ? 'restored' : s?.kind === 'failed' ? s.reason : undefined;
  };

  return (
    // A click outside only closes: the list is the one record of the sessions, and the dialog opened unasked.
    <div class="overlay" onMouseDown={e => { if (e.target === e.currentTarget && !running) onClose(); }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="rst-title" ref={dialog} tabIndex={-1}
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); if (done) onClose(); else notNow(); } }}>
        <h2 id="rst-title">Restore last sessions?</h2>
        <p>These sessions were open when they last ran.</p>
        <div class="rs-list">
          {rows.map(r => (
            <label class="rs-row" key={r.sessionId}>
              <input type="checkbox" checked={ticked.has(r.sessionId)} disabled={!r.restorable || running || done}
                onChange={() => toggle(r.sessionId)} />
              <span class="rs-text">
                <span class="rs-line">
                  <span class="rs-name">{label(r)}</span>
                  {r.cwd && <span class="rs-config">{short(r.cwd, view.home)}</span>}
                  {r.lastActive !== undefined && <span class="rs-when">{timeAgo(Date.now() - r.lastActive)}</span>}
                </span>
                {!r.restorable && <span class="rs-prompt">{r.reason}</span>}
                {statusText(r.sessionId) && <span class="rs-prompt" role="status">{statusText(r.sessionId)}</span>}
              </span>
            </label>
          ))}
        </div>
        <div class="ns-actions">
          {done
            ? <button type="button" class="primary" onClick={onClose}>Close</button>
            : <>
              <button type="button" onClick={notNow} disabled={running}>Not now</button>
              <button type="button" class="primary" onClick={() => void restore()} disabled={running || ticked.size === 0}>
                {`Restore ${ticked.size}`}
              </button>
            </>}
        </div>
      </div>
    </div>
  );
}
