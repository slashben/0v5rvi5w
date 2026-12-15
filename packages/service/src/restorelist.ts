import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Sessions not seen running for this long are no longer offered. */
export const RESTORE_MAX_AGE_MS = 7 * 86_400_000;
/** Shortest gap between two writes of one session's lastSeenAt. */
export const SEEN_REFRESH_MS = 60_000;
/** A session ended on purpose may still be listed by the registry for a moment; it is not re-added meanwhile. */
export const REENTRY_GRACE_MS = 30_000;

export interface RestoreEntry { sessionId: string; lastSeenAt: number }

/**
 * Sessions to offer after a restart: every session that has been open and was not ended on purpose.
 * Persisted to `path`; a missing or unreadable file is an empty list.
 */
export class RestoreList {
  private seen = new Map<string, number>();
  /** sessionId → when it ended on purpose; in memory only. */
  private endedAt = new Map<string, number>();

  constructor(private path: string, private now: () => number) {
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as { sessions?: unknown };
      if (raw && Array.isArray(raw.sessions)) {
        for (const e of raw.sessions as { sessionId?: unknown; lastSeenAt?: unknown }[]) {
          if (e && typeof e.sessionId === 'string' && typeof e.lastSeenAt === 'number' && Number.isFinite(e.lastSeenAt)) {
            this.seen.set(e.sessionId, e.lastSeenAt);
          }
        }
      }
    } catch { /* missing or corrupt: empty */ }
  }

  observe(sessionIds: string[]): void {
    const at = this.now();
    let changed = false;
    for (const id of sessionIds) {
      const ended = this.endedAt.get(id);
      if (ended !== undefined) {
        if (at - ended < REENTRY_GRACE_MS) continue;
        this.endedAt.delete(id);
      }
      const last = this.seen.get(id);
      if (last === undefined || at - last >= SEEN_REFRESH_MS) { this.seen.set(id, at); changed = true; }
    }
    if (changed) this.flush();
  }

  ended(sessionId: string, reason: unknown): void {
    if (typeof reason !== 'string' || reason === '' || reason === 'other') return;
    this.remove([sessionId]);
  }

  remove(sessionIds: string[]): void {
    const at = this.now();
    let changed = false;
    for (const id of sessionIds) {
      this.endedAt.set(id, at);
      if (this.seen.delete(id)) changed = true;
    }
    if (changed) this.flush();
  }

  entries(): RestoreEntry[] {
    const at = this.now();
    let changed = false;
    for (const [id, last] of this.seen) {
      if (at - last > RESTORE_MAX_AGE_MS) { this.seen.delete(id); changed = true; }
    }
    if (changed) this.flush();
    return [...this.seen].map(([sessionId, lastSeenAt]) => ({ sessionId, lastSeenAt }));
  }

  /** Writes the list (mode 0600) through a temporary file; best effort. */
  private flush(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ sessions: [...this.seen].map(([sessionId, lastSeenAt]) => ({ sessionId, lastSeenAt })) }), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.path);
    } catch { /* persistence is best-effort */ }
  }
}
