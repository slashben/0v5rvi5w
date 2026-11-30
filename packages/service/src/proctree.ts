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

/** Device path for a /proc stat tty_nr, e.g. 34823 (major 136, minor 7) -> '/dev/pts/7'; undefined for none or non-pts. */
export function parseTtyNr(ttyNr: number): string | undefined {
  if (!Number.isInteger(ttyNr) || ttyNr <= 0) return undefined;
  const major = (ttyNr >> 8) & 0xfff;
  const minor = (ttyNr & 0xff) | ((ttyNr >> 12) & 0xfff00);
  return major === 136 ? `/dev/pts/${minor}` : undefined;
}

/** Controlling terminal of pid as a device path; undefined when none, not a pts, or the process is gone. */
export function ttyOf(pid: number): string | undefined {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // After the last ')' field 3 (state) is index 0, so tty_nr (field 7) is index 4.
    return parseTtyNr(Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[4]));
  } catch { return undefined; }
}
