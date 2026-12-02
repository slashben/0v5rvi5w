import { readlinkSync } from 'node:fs';
import { ancestors, comm, ttyOf } from './proctree.js';
import { procStartOf } from './registry.js';

/**
 * What the service needs to know about a process. One implementation per platform, chosen at startup
 * (see createProcInfo). Every member works when detached from its object.
 */
export interface ProcInfo {
  /** Start time as the registry writes it on this platform; undefined when the process is not live. */
  startOf(pid: number): string | undefined;
  /** Parent chain, nearest first; stops at pid 1 or a missing process. */
  ancestors(pid: number): number[];
  /** Short process name (no directory). */
  comm(pid: number): string | undefined;
  /** Controlling terminal as a device path. */
  ttyOf(pid: number): string | undefined;
  /** Executable path, when the platform can tell. */
  exeOf(pid: number): string | undefined;
  /** Brings the facts up to date. Linux: nothing to do. macOS: takes a new snapshot. */
  refresh(): Promise<void>;
}

const squeeze = (s: string): string => s.trim().replace(/\s+/g, ' ');

/**
 * True when two start times name the same moment: equal after trimming and collapsing runs of whitespace
 * (a date string may be padded, `Dec  2` or `Dec 2`). Never true when either side is unknown.
 */
export function sameStart(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && squeeze(a) === squeeze(b);
}

/** The binary a process runs, from /proc. */
export function linuxExeOf(pid: number): string | undefined {
  try { return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''); } catch { return undefined; }
}

export function linuxProcInfo(): ProcInfo {
  return { startOf: procStartOf, ancestors, comm, ttyOf, exeOf: linuxExeOf, refresh: async () => {} };
}
