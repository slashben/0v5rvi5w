import { useEffect, useState } from 'preact/hooks';
import type { PanelItem } from '@0v5rvi5w/core';
import type { SessionView } from '@0v5rvi5w/service/store';

/** How long a sent prompt shows "Working…" with nothing new from the session: a prompt that started nothing. */
export const BACKSTOP_MS = 15_000;
const PENDING_LABEL = 'Working…';

interface Pending { at: number; ids: Set<string>; state: SessionView['state']; stateSince: number }

/**
 * What the working line at the bottom of the panel shows, if anything. It shows while the session works or waits
 * on its background agents, and from
 * the moment a prompt is sent (`onSent`) until the session's state changes, a built-in command's output lands in
 * the transcript, or BACKSTOP_MS pass with nothing new. A successful interrupt (`onInterrupt`) hides it until the
 * state leaves "working": the tracked state lags an Esc interrupt by seconds.
 */
export function useWorking(view: SessionView, items: PanelItem[]): {
  shown?: { label: string; startedAt: number }; onSent: () => void; onInterrupt: () => void;
} {
  const [pending, setPending] = useState<Pending | undefined>();
  const [stopped, setStopped] = useState(false);

  // Any state change ends a pending send: the session either took the prompt or finished with it.
  const stale = pending !== undefined && (view.state !== pending.state || view.stateSince !== pending.stateSince);
  const answered = pending !== undefined && items.some(i => i.kind === 'output' && !pending.ids.has(i.id));
  const live = pending !== undefined && !stale && !answered ? pending : undefined;

  useEffect(() => { if (pending && !live) setPending(undefined); }, [pending, live]);
  useEffect(() => { if (view.state !== 'working') setStopped(false); }, [view.state]);

  // The backstop restarts whenever something new arrives.
  useEffect(() => {
    if (!live) return;
    const t = setTimeout(() => setPending(undefined), BACKSTOP_MS);
    return () => clearTimeout(t);
  }, [live, view.rev, view.state, items.length]);

  const onSent = () => {
    setStopped(false);
    setPending({ at: Date.now(), ids: new Set(items.map(i => i.id)), state: view.state, stateSince: view.stateSince });
  };
  const onInterrupt = () => { setPending(undefined); setStopped(true); };

  let shown: { label: string; startedAt: number } | undefined;
  // Held: the turn is over but the session waits on its background agents; the view's line says so.
  if (!stopped && (view.state === 'working' || view.held)) shown = { label: view.line || PENDING_LABEL, startedAt: view.since };
  else if (!stopped && live) shown = { label: PENDING_LABEL, startedAt: live.at };
  return { shown, onSent, onInterrupt };
}
