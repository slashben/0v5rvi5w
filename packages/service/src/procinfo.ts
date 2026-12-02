import { readlinkSync } from 'node:fs';
import { ancestors, comm, ttyOf } from './proctree.js';
import { PsTable } from './psinfo.js';
import { procStartOf } from './registry.js';

export { sameStart } from './registry.js';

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

/** The binary a process runs, from /proc. */
export function linuxExeOf(pid: number): string | undefined {
  try { return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''); } catch { return undefined; }
}

export function linuxProcInfo(): ProcInfo {
  return { startOf: procStartOf, ancestors, comm, ttyOf, exeOf: linuxExeOf, refresh: async () => {} };
}

/** macOS has no /proc and reads a ps snapshot; every other platform gets the /proc implementation. */
export function createProcInfo(platform: NodeJS.Platform = process.platform): ProcInfo {
  return platform === 'darwin' ? new PsTable() : linuxProcInfo();
}
