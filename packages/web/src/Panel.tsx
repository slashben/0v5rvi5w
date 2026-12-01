import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PanelItem } from '@0v5rvi5w/core';
import type { SessionView } from '@0v5rvi5w/service/store';
import { fetchTranscript, markSeen } from './api';
import { boxLine, modelName } from './format';
import { AskCard } from './AskCard';
import { Markdown } from './Markdown';
import { PromptBox } from './PromptBox';
import { useJump } from './useJump';

function ToolLine({ item }: { item: PanelItem }) {
  const [open, setOpen] = useState(false);
  const t = item.tool;
  if (!t) return null;
  return (
    <div class="item tool">
      <button class="toolline" aria-expanded={open} onClick={() => setOpen(!open)}>
        {`▸ ${t.name}: ${t.summary}`}
      </button>
      {open && (
        <div class="tooldetail">
          <pre>{JSON.stringify(t.input, null, 2)}</pre>
          {t.result !== undefined && <pre class="result">{t.result}</pre>}
        </div>
      )}
    </div>
  );
}

export function Panel({ view, now, onClose }: { view: SessionView; now: number; onClose: () => void }) {
  const [items, setItems] = useState<PanelItem[]>([]);
  const [error, setError] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { failure, run } = useJump(view.key);

  useEffect(() => {
    let live = true;
    fetchTranscript(view.key).then(
      i => { if (live) { setItems(i); setError(false); } },
      () => { if (live) setError(true); },
    );
    return () => { live = false; };
  }, [view.key, view.rev]);

  // Auto-seen only while the user is actually looking at this page; re-check when they come back to it.
  useEffect(() => {
    if (view.state !== 'done-unseen') return;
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
  }, [view.key, view.state]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, view.state, view.line]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  return (
    <aside class="panel" aria-label="Transcript">
      <header class="panel-head">
        <div class="panel-title">
          <h2>{view.name}</h2>
          <button class="close" aria-label="Close panel" onClick={onClose}>×</button>
        </div>
        <div class="cwd">{view.cwd}</div>
        <div class="panel-meta">
          <span>
            <span class={`state state-${view.state}`}>{view.state}</span>
            {view.model && <span class="model" title={view.model}>{modelName(view.model)}</span>}
          </span>
          <button class="jumpbtn" onClick={() => void run()}>Jump to terminal</button>
        </div>
        {failure && <div class="failure">{failure}</div>}
      </header>
      <div class="panel-body" ref={scroller} onScroll={onScroll}>
        {error && <div class="item dim">Could not load transcript.</div>}
        {items.map(i =>
          i.kind === 'tool'
            ? <ToolLine key={i.id} item={i} />
            : (
              <div key={i.id} class={`item ${i.kind}`}>
                <span class="who">{i.kind === 'user' ? 'you' : i.kind === 'output' ? 'output' : 'claude'}</span>
                {i.kind === 'assistant' ? <Markdown text={i.text ?? ''} /> : <div class="text">{i.text}</div>}
              </div>
            ),
        )}
        {view.state === 'blocked' && view.asks.length === 0 && <div class="item waiting-line">{boxLine(view, now)}</div>}
      </div>
      <div class="panel-foot">
        {view.asks.map(a => <AskCard key={a.id} sessionKey={view.key} ask={a} />)}
        <PromptBox view={view} />
      </div>
    </aside>
  );
}
