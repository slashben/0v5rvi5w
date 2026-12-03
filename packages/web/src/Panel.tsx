import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PanelItem } from '@0v5rvi5w/core';
import type { SessionView } from '@0v5rvi5w/service/store';
import { connectRemote, fetchCommands, fetchTranscript, markSeen, quitSession } from './api';
import { REMOTE_TITLE, boxLine, modelName } from './format';
import { AskCard } from './AskCard';
import { isCandidate, isSlashCommand, OUTSIDE_TITLE, toolFile } from './links';
import { Markdown, type LinkState } from './Markdown';
import { Background } from './Background';
import { PromptBox } from './PromptBox';
import { isCommandName } from './slash';
import { Working } from './Working';
import { useWorking } from './useWorking';
import { captureAnchor, restoreAnchor, type Anchor } from './scrollAnchor';
import { navigate } from './route';
import { useFileLinks } from './useFileLinks';
import { useJump } from './useJump';

function ToolLine({ item, cwd }: { item: PanelItem; cwd: string }) {
  const [open, setOpen] = useState(false);
  const t = item.tool;
  if (!t) return null;
  const file = toolFile(t, cwd);
  return (
    <div class="item tool">
      <div class="tool-top">
        <button class="toolline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {`▸ ${t.name}: ${t.summary}`}
        </button>
        {file && (file.path !== undefined
          ? <a
              href="#" class="file-link" title="Open in Workspaces"
              onClick={e => { e.preventDefault(); navigate({ tab: 'workspaces', root: cwd, path: file.path }); }}
            >{file.name}</a>
          : <span class="disabled-link" title={OUTSIDE_TITLE}>{file.name}</span>)}
      </div>
      {open && (
        <div class="tooldetail">
          <pre>{JSON.stringify(t.input, null, 2)}</pre>
          {t.result !== undefined && <pre class="result">{t.result}</pre>}
        </div>
      )}
    </div>
  );
}

/** Something the harness told the model, such as a background task finishing: one dim line, details on click. */
function EventLine({ item }: { item: PanelItem }) {
  const [open, setOpen] = useState(false);
  const status = item.event?.status;
  const detail = item.event?.detail;
  const bad = status !== undefined && status !== 'completed';
  return (
    <div class={`item event${bad ? ' event-bad' : ''}`}>
      <button class="toolline" aria-expanded={detail ? open : undefined} disabled={!detail} onClick={() => setOpen(!open)}>
        {`⚙ ${item.text ?? ''}`}
      </button>
      {open && detail && <div class="tooldetail"><pre>{detail}</pre></div>}
    </div>
  );
}

/** How long "Connecting…" stays after the service's ok while the link has not reached the view. */
const SENT_GRACE_MS = 5000;

/**
 * `active` is false while the panel is mounted but not on screen (another tab of the dashboard is shown).
 * `onActivate` is called when you work in the panel: a mouse press, focus, or a key other than Escape.
 */
export function Panel({ view, now, onClose, onActivate, active = true }: {
  view: SessionView; now: number; onClose: () => void; onActivate?: () => void; active?: boolean;
}) {
  const [items, setItems] = useState<PanelItem[]>([]);
  const [error, setError] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // The item at the top while scrolled up, kept in place when the panel's width changes.
  const anchor = useRef<Anchor>();
  const { failure, run } = useJump(view.key);
  const [quit, setQuit] = useState<'off' | 'confirm' | 'pending'>('off');
  // Unlike a failed jump, a failed quit stays until the next action: the session is still running.
  const [quitFailure, setQuitFailure] = useState<string | undefined>();
  // 'sent': the service saw the session connected; the link shows once remoteUrl reaches this view.
  const [remote, setRemote] = useState<'off' | 'pending' | 'sent'>('off');
  const [remoteFailure, setRemoteFailure] = useState<string | undefined>();
  // A ref, not the state: a double click arrives before the render that follows the first click.
  const connecting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  // Same rule as the service: "blocked" with nothing to answer is an approved tool still running.
  const turnRunning = view.state === 'working' || (view.state === 'blocked' && !view.awaitingAnswer);
  const doQuit = async () => {
    if (quit === 'pending') return;
    setQuit('pending');
    const r = await quitSession(view.key);
    // On success the session leaves the board and this panel is usually gone already.
    if (!mounted.current) return;
    setQuit('off');
    if (!r.ok) setQuitFailure(r.reason ?? 'quit failed');
  };

  // Once the link is here the local state has done its job: a later disconnect must show the button again,
  // and a connect that came after the service gave up must not leave "did not connect" beside the link.
  useEffect(() => {
    if (!view.remoteUrl) return;
    setRemote('off');
    setRemoteFailure(undefined);
  }, [view.remoteUrl]);
  // The service saw it connected, but the link never reached this view (disconnected again at once).
  useEffect(() => {
    if (remote !== 'sent') return;
    const t = setTimeout(() => setRemote('off'), SENT_GRACE_MS);
    return () => clearTimeout(t);
  }, [remote]);

  // The prompt rule: the command's Enter would land in whatever dialog is open.
  const canType = view.state !== 'blocked' && view.asks.length === 0;
  // Quit and Remote Control are slash commands typed into a terminal; the message route has none.
  const typed = view.control === 'tmux' || view.control === 'vscode';
  const doConnect = async () => {
    // Not beside a quit: both type a slash command into the same input line.
    if (connecting.current || quit !== 'off') return;
    connecting.current = true;
    setQuitFailure(undefined);
    setRemoteFailure(undefined);
    setRemote('pending');
    const r = await connectRemote(view.key);
    connecting.current = false;
    if (!mounted.current) return;
    setRemote(r.ok ? 'sent' : 'off');
    if (!r.ok) setRemoteFailure(r.reason ?? 'connect failed');
  };

  useEffect(() => {
    let live = true;
    fetchTranscript(view.key).then(
      i => { if (live) { setItems(i); setError(false); } },
      () => { if (live) setError(true); },
    );
    return () => { live = false; };
  }, [view.key, view.rev]);

  // Auto-seen only while the user is actually looking at this panel; re-check when they come back to it.
  useEffect(() => {
    if (view.state !== 'done-unseen' || !active) return;
    let marked = false;
    const check = () => {
      if (marked || document.visibilityState !== 'visible' || !document.hasFocus()) return;
      marked = true;
      void markSeen(view.key);
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [view.key, view.state, active]);

  // File references Claude wrote: the service says which are files of this session's folder.
  const texts = useMemo(() => items.filter(i => i.kind === 'assistant').map(i => i.text ?? ''), [items]);
  // A `/name` that is a slash command is not a path at the root; the list is the session's own.
  const [commands, setCommands] = useState<Parameters<typeof isCommandName>[0]>([]);
  useEffect(() => {
    let live = true;
    setCommands([]);
    void fetchCommands(view.key).then(l => { if (live) setCommands(l.commands); });
    return () => { live = false; };
  }, [view.key]);
  const isCommand = useMemo(() => isCommandName(commands), [commands]);
  const lookup = useFileLinks(view.key, texts, isCommand);
  const working = useWorking(view, items);
  const fileLink = (candidate: string): LinkState | undefined => {
    if (isSlashCommand(candidate, isCommand)) return undefined;
    const r = lookup(candidate);
    if (!r) return undefined;
    if (r.kind === 'outside') return { state: 'disabled', title: OUTSIDE_TITLE };
    const to = r.kind === 'dir' ? { dir: r.path } : { path: r.path, line: r.line, endLine: r.endLine };
    return { state: 'link', title: 'Open in Workspaces', onClick: () => navigate({ tab: 'workspaces', root: view.cwd, ...to }) };
  };
  const codeLink = (span: string): LinkState | undefined => (isCandidate(span, isCommand) ? fileLink(span) : undefined);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, view.state, view.line, working.shown?.label]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    anchor.current = stick.current ? undefined : captureAnchor(el);
  };

  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
      else if (anchor.current) restoreAnchor(el, anchor.current);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <aside
      class="panel" aria-label="Transcript"
      onMouseDown={onActivate} onFocusIn={onActivate}
      onKeyDown={e => { if (e.key !== 'Escape') onActivate?.(); }}
    >
      <header class="panel-head">
        <div class="panel-title">
          <h2>{view.name}</h2>
          <button class="close" aria-label="Close panel" onClick={onClose}>×</button>
        </div>
        <button class="cwd" title="Open in Workspaces" onClick={() => navigate({ tab: 'workspaces', root: view.cwd })}>{view.cwd}</button>
        <div class="panel-meta">
          <span>
            <span class={`state state-${view.state}`}>{view.state}</span>
            {view.model && <span class="model" title={view.model}>{modelName(view.model)}</span>}
            {view.remoteUrl ? (
              <a class="remote-link" href={view.remoteUrl} target="_blank" rel="noopener noreferrer" title={REMOTE_TITLE}>Open on claude.ai</a>
            ) : remote !== 'off' ? (
              <span class="remote-pending" role="status">Connecting…</span>
            ) : typed && (
              <button
                class="remotebtn" disabled={!canType || quit !== 'off'}
                title={canType ? undefined : 'Answer the pending request first'}
                onClick={() => void doConnect()}
              >Remote Control</button>
            )}
          </span>
          {quit === 'off' && (
            <span class="panel-actions">
              {typed && (
                <button
                  class="quitbtn" disabled={view.awaitingAnswer}
                  title={view.awaitingAnswer ? 'Answer the pending request first' : undefined}
                  onClick={() => { setQuitFailure(undefined); setRemoteFailure(undefined); setQuit('confirm'); }}
                >Quit session</button>
              )}
              <button class="jumpbtn" onClick={() => { setQuitFailure(undefined); setRemoteFailure(undefined); void run(); }}>Jump to terminal</button>
            </span>
          )}
        </div>
        {quit !== 'off' && (
          <div class="quit-confirm">
            <div>
              <div>{quit === 'pending' ? 'Quitting…' : 'Quit this session?'}</div>
              {quit === 'confirm' && turnRunning && <div class="dim">A turn is running; it will be interrupted.</div>}
            </div>
            <span class="panel-actions">
              <button disabled={quit === 'pending'} onClick={() => setQuit('off')}>Cancel</button>
              <button class="deny" disabled={quit === 'pending'} onClick={() => void doQuit()}>Quit</button>
            </span>
          </div>
        )}
        {failure && <div class="failure">{failure}</div>}
        {quitFailure && <div class="failure" role="alert">{quitFailure}</div>}
        {remoteFailure && <div class="failure" role="alert">{remoteFailure}</div>}
      </header>
      <div class="panel-body" ref={scroller} onScroll={onScroll}>
        {error && <div class="item dim">Could not load transcript.</div>}
        {items.map(i =>
          i.kind === 'tool'
            ? <ToolLine key={i.id} item={i} cwd={view.cwd} />
            : i.kind === 'event'
            ? <EventLine key={i.id} item={i} />
            : i.kind === 'marker'
            ? <div key={i.id} class="item marker">{i.text}</div>
            : (
              <div key={i.id} class={`item ${i.kind}`}>
                <span class="who">{i.kind === 'user' ? 'you' : i.kind === 'output' ? 'output' : 'claude'}</span>
                {i.kind === 'assistant' ? <Markdown text={i.text ?? ''} fileLink={fileLink} codeLink={codeLink} /> : <div class="text">{i.text}</div>}
              </div>
            ),
        )}
        {view.state === 'blocked' && view.asks.length === 0 && <div class="item waiting-line">{boxLine(view, now)}</div>}
        {working.shown && <Working label={working.shown.label} startedAt={working.shown.startedAt} />}
      </div>
      <div class="panel-foot">
        {view.asks.map(a => <AskCard key={a.id} sessionKey={view.key} ask={a} />)}
        <Background tasks={view.background} />
        <PromptBox view={view} onSent={working.onSent} onInterrupt={working.onInterrupt} />
      </div>
    </aside>
  );
}
