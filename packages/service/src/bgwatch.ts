import fs from 'node:fs';
import { parseTaskNotification } from '@0v5rvi5w/core';

/** Most bytes one read takes; a longer backlog is read over the following polls. */
export const MAX_READ_BYTES = 8 * 1024 * 1024;

export const sizeOf = (path: string): number => { try { return fs.statSync(path).size; } catch { return 0; } };
export const mtimeOf = (path: string): number => { try { return fs.statSync(path).mtimeMs; } catch { return 0; } };

/**
 * Whole lines appended to a file since `offset`; the returned offset is where the next read starts.
 * A last line still being written (no newline yet) is left for the next read. A file that got shorter
 * than the offset, or is gone, restarts at its current size.
 */
export function readAppended(path: string, offset: number): { lines: string[]; offset: number } {
  let fd: number;
  try { fd = fs.openSync(path, 'r'); } catch { return { lines: [], offset: 0 }; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < offset) return { lines: [], offset: size };
    const len = Math.min(size - offset, MAX_READ_BYTES);
    if (len === 0) return { lines: [], offset };
    const buf = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, offset + got);
      if (n === 0) break;
      got += n;
    }
    const end = buf.lastIndexOf(0x0a, got - 1);
    // A full read without a single newline is one oversized line: skip it rather than stall on it forever.
    if (end < 0) return { lines: [], offset: got === MAX_READ_BYTES ? offset + got : offset };
    return { lines: buf.toString('utf8', 0, end).split('\n'), offset: offset + end + 1 };
  } catch { return { lines: [], offset }; } finally { fs.closeSync(fd); }
}

/** Task ids of the notifications that report an end (they carry a status) among transcript lines. */
export function endedIds(lines: string[]): string[] {
  const ids: string[] = [];
  for (const line of lines) {
    if (!line.includes('<task-notification>')) continue;
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (o?.type !== 'queue-operation' || o.operation !== 'enqueue' || typeof o.content !== 'string') continue;
    const note = parseTaskNotification(o.content);
    if (note?.status && !ids.includes(note.id)) ids.push(note.id);
  }
  return ids;
}
