import type { SessionView } from '@0v5rvi5w/service/store';

export function ago(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function boxLine(v: SessionView, now: number): string {
  switch (v.state) {
    case 'working': return `${v.line} · ${ago(now - v.since)}`;
    case 'blocked': return v.blockedKind === 'question' ? `? ${v.line}` : `⚠ Permission: ${v.line}`;
    case 'done-unseen':
      return v.line ? `✓ Done ${ago(now - v.since)} ago: "${v.line}"` : `✓ Done ${ago(now - v.since)} ago`;
    case 'idle': return v.since === 0 ? 'No activity yet' : `Finished ${ago(now - v.since)} ago`;
  }
}
