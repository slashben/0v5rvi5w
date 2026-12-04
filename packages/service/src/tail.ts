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
    let chunk = FIRST_CHUNK;
    // The lines read so far, and the bytes of the line that the last read cut at its start. Lines are split
    // on the newline byte, which is never part of a multi-byte character, so each byte is decoded once.
    let lines: string[] = [];
    let carry: Buffer = Buffer.alloc(0);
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
      chunk *= 2;
      let region = carry.length ? Buffer.concat([part.subarray(0, got), carry]) : part.subarray(0, got);
      carry = Buffer.alloc(0);
      if (start > 0) {
        // The first line may be cut off mid-way: it waits for the next read.
        const nl = region.indexOf(0x0a);
        carry = nl < 0 ? region : region.subarray(0, nl);
        region = nl < 0 ? Buffer.alloc(0) : region.subarray(nl + 1);
      }
      lines = region.toString('utf8').split('\n').filter(Boolean).concat(lines);
      items = assemble(lines);
      const hit = lastConversation(items, wanted);
      if (hit) return hit;
    }
    return items;
  } catch { return []; } finally { fs.closeSync(fd); }
}
