import { appendFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { HookPayload } from '@0v5rvi5w/core';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Applies each spooled `{at, event}` line in order, then truncates the file. Returns the count applied. */
export function replaySpool(path: string, apply: (p: HookPayload, at: number) => void): number {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch { return 0; }
  let n = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let rec: any;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || typeof rec.at !== 'number' || !rec.event || typeof rec.event !== 'object') continue;
    try { apply(rec.event as HookPayload, rec.at); n++; } catch (err) { console.error('spool replay failed for a line:', err); }
  }
  writeFileSync(path, '');
  return n;
}

/** Replays the spool if it has anything in it (called on every refresh tick). */
export function drainSpoolIfPending(path: string, apply: (p: HookPayload, at: number) => void): number {
  let size = 0;
  try { size = statSync(path).size; } catch { return 0; }
  return size > 0 ? replaySpool(path, apply) : 0;
}

export function logEvent(path: string, p: HookPayload, at: number): void {
  try {
    if (existsSync(path) && statSync(path).size > MAX_LOG_BYTES) renameSync(path, `${path}.1`);
    appendFileSync(path, JSON.stringify({ at, event: p }) + '\n', { mode: 0o600 });
  } catch { /* the event log is best-effort */ }
}
