import type { BgTaskView, SessionView } from '@0v5rvi5w/service/store';

export function ago(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** `9 min ago`; in the first minute `just now`, which takes no "ago". */
export function timeAgo(ms: number): string {
  const a = ago(ms);
  return a === 'just now' ? a : `${a} ago`;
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
  // Held: the turn is over, so the time counts from its end.
  if (v.held) return `${v.line} · ${ago(now - v.since)}`;
  switch (v.state) {
    case 'working': return `${v.line} · ${ago(now - v.since)}`;
    case 'blocked': return v.blockedKind === 'question' ? `? ${v.line}` : `⚠ Permission: ${v.line}`;
    case 'done-unseen':
      return v.line ? `✓ Done ${timeAgo(now - v.since)}: "${v.line}"` : `✓ Done ${timeAgo(now - v.since)}`;
    case 'idle': return v.since === 0 ? 'No activity yet' : `Finished ${timeAgo(now - v.since)}`;
  }
}

/** Tooltip for the claude.ai link: the registry only says Remote Control is on, not that it is connected right now. */
export const REMOTE_TITLE = 'Remote Control on, open on claude.ai (may be reconnecting)';

/** Tooltip of the background badge: one line per running task. */
export function bgTitle(tasks: BgTaskView[]): string {
  return tasks.map(t => `${t.kind === 'agent' ? t.agentType ?? 'agent' : t.kind}: ${t.label}`).join('\n');
}
