import type { PanelItem } from '@0v5rvi5w/core';
import type { JumpResult } from '@0v5rvi5w/service/http';
import type { SessionView } from '@0v5rvi5w/service/store';

export function subscribe(onViews: (v: SessionView[]) => void, onStatus: (up: boolean) => void): () => void {
  const es = new EventSource('/api/events');
  es.addEventListener('sessions', e => {
    try { onViews(JSON.parse((e as MessageEvent<string>).data) as SessionView[]); onStatus(true); } catch { /* ignore bad frame */ }
  });
  es.onopen = () => onStatus(true);
  es.onerror = () => onStatus(false);
  return () => es.close();
}

const base = (key: string) => `/api/sessions/${encodeURIComponent(key)}`;

export async function fetchTranscript(key: string): Promise<PanelItem[]> {
  const r = await fetch(`${base(key)}/transcript`);
  if (!r.ok) throw new Error(`transcript ${r.status}`);
  return ((await r.json()) as { items: PanelItem[] }).items;
}

export async function markSeen(key: string): Promise<void> {
  try { await fetch(`${base(key)}/seen`, { method: 'POST' }); } catch { /* best effort */ }
}

export async function jump(key: string): Promise<JumpResult> {
  try {
    const r = await fetch(`${base(key)}/jump`, { method: 'POST' });
    return (await r.json()) as JumpResult;
  } catch {
    return { ok: false, reason: 'service unreachable' };
  }
}
