import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { ProcInfo } from './procinfo.js';

const PS = '/bin/ps';
export const PS_COLUMNS = 'pid=,ppid=,stat=,tty=,lstart=,comm=';
export const SNAPSHOT_TIMEOUT_MS = 5000;
export const LOOKUP_TIMEOUT_MS = 1000;
export const MAX_PS_OUTPUT = 8 * 1024 * 1024;
/** A snapshot older than this is no longer trusted: better an empty board than ended sessions that stay. */
export const MAX_SNAPSHOT_AGE_MS = 10_000;
const MAX_DEPTH = 64;

export interface PsRow { pid: number; ppid: number; stat: string; tty: string; lstart: string; comm: string }

// pid, ppid, stat, tty, then lstart's five fields (weekday, month, day, time, year), then the command with its spaces.
const LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S.*?)\s*$/;

/**
 * One line of ps output; undefined when it does not fit. `lstart` is the five date fields joined by single
 * spaces; `comm` is the rest of the line, trimmed, as printed.
 */
export function parsePsLine(line: string): PsRow | undefined {
  const m = LINE.exec(line);
  if (!m) return undefined;
  return { pid: Number(m[1]), ppid: Number(m[2]), stat: m[3], tty: m[4], lstart: m.slice(5, 10).join(' '), comm: m[10] };
}

export interface PsRunners {
  /** The snapshot command's output; rejects on error or timeout. */
  all(): Promise<string>;
  /** The single-process command's output, synchronous; undefined on any failure, including no such process. */
  one(pid: number): string | undefined;
  now(): number;
  log(message: string): void;
  exists(path: string): boolean;
}

/** Runs the real ps. UTC and the C locale, so start times read as the registry writes them. */
export function realPsRunners(opts: { ps?: string; snapshotTimeoutMs?: number; lookupTimeoutMs?: number } = {}): PsRunners {
  const ps = opts.ps ?? PS;
  const env = { ...process.env, TZ: 'UTC', LC_ALL: 'C' };
  return {
    // SIGKILL, and a deadline of our own: a stuck ps can ignore SIGTERM, and execFile reports only once the
    // child has gone. Without both, a hang would stop the service's tick for as long as it lasts.
    all: () => new Promise((resolve, reject) => {
      const timeout = opts.snapshotTimeoutMs ?? SNAPSHOT_TIMEOUT_MS;
      const child = execFile(ps, ['-axo', PS_COLUMNS], { env, timeout, killSignal: 'SIGKILL', maxBuffer: MAX_PS_OUTPUT },
        (err, stdout) => { clearTimeout(deadline); if (err) reject(err); else resolve(String(stdout)); });
      const deadline = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('ps timed out')); }, timeout + 100);
    }),
    one: pid => {
      try {
        return execFileSync(ps, ['-o', PS_COLUMNS, '-p', String(pid)], {
          env, timeout: opts.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: MAX_PS_OUTPUT,
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch { return undefined; }
    },
    now: Date.now,
    log: message => { console.error(message); },
    exists: existsSync,
  };
}

/**
 * Process facts on macOS, which has no /proc: a snapshot of all processes that `refresh` replaces (the
 * service does that once a second), so lookups are instant. A pid that is not in the snapshot may have
 * started since; it is looked up directly, once, except by `startOf` (see there).
 */
export class PsTable implements ProcInfo {
  private rows = new Map<number, PsRow>();
  private missing = new Set<number>();
  private takenAt: number | undefined;
  private failing = false;

  constructor(private readonly runners: PsRunners = realPsRunners()) {}

  /** Never rejects: when ps fails the previous snapshot stays (until it is too old), logged once per run of failures. */
  refresh = async (): Promise<void> => {
    try {
      const next = new Map<number, PsRow>();
      for (const line of (await this.runners.all()).split('\n')) {
        const row = parsePsLine(line);
        if (row) next.set(row.pid, row);
      }
      if (next.size === 0) throw new Error('no process rows in the ps output');
      this.rows = next;
      this.missing = new Set();
      this.takenAt = this.runners.now();
      this.failing = false;
    } catch (err) {
      if (!this.failing) this.runners.log(`0v5rvi5w: reading the process list failed: ${(err as Error).message}`);
      this.failing = true;
    }
  };

  private trusted(): boolean {
    return this.takenAt !== undefined && this.runners.now() - this.takenAt <= MAX_SNAPSHOT_AGE_MS;
  }

  /** The row for `pid`; with `direct`, a pid the snapshot does not have is asked from ps once per snapshot. */
  private row(pid: number, direct: boolean): PsRow | undefined {
    if (!this.trusted()) return undefined;
    const known = this.rows.get(pid);
    if (known || !direct || !Number.isSafeInteger(pid) || pid <= 0 || this.missing.has(pid)) return known;
    const out = this.runners.one(pid);
    const found = out === undefined ? undefined : out.split('\n').map(parsePsLine).find(r => r?.pid === pid);
    if (found) this.rows.set(pid, found); else this.missing.add(pid);
    return found;
  }

  /**
   * Snapshot only: this runs for every registry file every second, including those of dead sessions, and a
   * new session can wait for the next snapshot. Undefined for a process that can never come back: stopped
   * with no controlling terminal (the rule liveProcStart has on Linux).
   */
  startOf = (pid: number): string | undefined => {
    const r = this.row(pid, false);
    if (!r || (r.stat.startsWith('T') && r.tty === '??')) return undefined;
    return r.lstart;
  };

  /** Same stops as the /proc walk: a parent of 1 or less, a missing process, a repeated parent, 64 entries. */
  ancestors = (pid: number): number[] => {
    const out: number[] = [];
    let cur = pid;
    while (out.length < MAX_DEPTH) {
      const r = this.row(cur, true);
      if (!r || r.ppid <= 1 || out.includes(r.ppid)) break;
      out.push(r.ppid);
      cur = r.ppid;
    }
    return out;
  };

  /** ps prints a path, and a login shell as `-/bin/zsh`: the name is what follows the last slash. */
  comm = (pid: number): string | undefined => {
    const r = this.row(pid, true);
    return r?.comm.slice(r.comm.lastIndexOf('/') + 1).replace(/^-/, '');
  };

  ttyOf = (pid: number): string | undefined => {
    const r = this.row(pid, true);
    return r && r.tty !== '??' ? `/dev/${r.tty}` : undefined;
  };

  /** ps often prints only the name the program was started with; a path is given only when it is one. */
  exeOf = (pid: number): string | undefined => {
    const r = this.row(pid, true);
    return r && r.comm.startsWith('/') && this.runners.exists(r.comm) ? r.comm : undefined;
  };
}
