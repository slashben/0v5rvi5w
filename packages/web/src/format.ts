import type { SessionView } from '@0v5rvi5w/service/store';

export function ago(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const MODEL_ID = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{6,})?(\[1m\])?$/;

/** `claude-opus-5-5` gives `Opus 5.5`; an ID that does not fit the pattern is returned as it is. */
export function modelName(id: string): string {
  const m = MODEL_ID.exec(id);
  if (!m) return id;
  const [, family, major, minor, wide] = m;
  return `${family![0]!.toUpperCase()}${family!.slice(1)} ${major}${minor ? `.${minor}` : ''}${wide ? ' [1m]' : ''}`;
}

/** `claude-opus-5-5` gives `opus`; an ID that does not fit the pattern is returned as it is. */
export function modelFamily(id: string): string {
  return MODEL_ID.exec(id)?.[1] ?? id;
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

/** Tooltip for the claude.ai link: the registry only says Remote Control is on, not that it is connected right now. */
export const REMOTE_TITLE = 'Remote Control on, open on claude.ai (may be reconnecting)';
