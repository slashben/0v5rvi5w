import { readFileSync } from 'node:fs';

function stat(pid: number): { comm: string; ppid: number } | undefined {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const open = s.indexOf('(');
    const close = s.lastIndexOf(')');
    const ppid = Number(s.slice(close + 2).split(' ')[1]);
    if (open < 0 || close < 0 || !Number.isInteger(ppid)) return undefined;
    return { comm: s.slice(open + 1, close), ppid };
  } catch { return undefined; }
}

/** Parent chain of pid, nearest first; stops at pid 1 or a missing process. */
export function ancestors(pid: number): number[] {
  const out: number[] = [];
  let cur = pid;
  while (out.length < 64) {
    const st = stat(cur);
    if (!st || st.ppid <= 1 || out.includes(st.ppid)) break;
    out.push(st.ppid);
    cur = st.ppid;
  }
  return out;
}

export function comm(pid: number): string | undefined {
  return stat(pid)?.comm;
}
