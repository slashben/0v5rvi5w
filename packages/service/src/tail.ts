import fs from 'node:fs';
import { assemble, type PanelItem } from '@0v5rvi5w/core';

export const MAX_TAIL_BYTES = 8 * 1024 * 1024;
const FIRST_CHUNK = 256 * 1024;

const isConversation = (i: PanelItem) => i.kind === 'user' || i.kind === 'assistant';

/** Items from the `wanted`-th-from-last user/assistant item onward. */
function lastConversation(items: PanelItem[], wanted: number): PanelItem[] | undefined {
  let seen = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    if (isConversation(items[i]) && ++seen === wanted) return items.slice(i);
  }
  return undefined;
}

/**
 * Reads the end of a transcript backwards in doubling chunks (never more than
 * MAX_TAIL_BYTES in total) and returns the last `wanted` conversation items.
 */
export function tailItems(path: string, wanted = 30): PanelItem[] {
  let fd: number;
  try { fd = fs.openSync(path, 'r'); } catch { return []; }
  try {
    const size = fs.fstatSync(fd).size;
    let start = size;
    let buf = Buffer.alloc(0);
    let chunk = FIRST_CHUNK;
    let items: PanelItem[] = [];
    while (start > 0 && size - start < MAX_TAIL_BYTES) {
      const len = Math.min(chunk, start, MAX_TAIL_BYTES - (size - start));
      const part = Buffer.alloc(len);
      let got = 0;
      while (got < len) {
        const n = fs.readSync(fd, part, got, len - got, start - len + got);
        if (n === 0) break;
        got += n;
      }
      start -= len;
      buf = Buffer.concat([part.subarray(0, got), buf]);
      chunk *= 2;
      let text = buf.toString('utf8');
      if (start > 0) {
        // The first line may be cut off mid-way: drop it.
        const nl = text.indexOf('\n');
        text = nl < 0 ? '' : text.slice(nl + 1);
      }
      items = assemble(text.split('\n').filter(Boolean));
      const hit = lastConversation(items, wanted);
      if (hit) return hit;
    }
    return items;
  } catch { return []; } finally { fs.closeSync(fd); }
}
