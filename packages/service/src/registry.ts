import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RegistryEntry {
  pid: number; procStart?: string; sessionId: string; cwd: string; name?: string; kind: string;
  status: string; waitingFor?: string; statusUpdatedAt: number; configDir: string;
}

/** Returns the process start time (clock ticks), or undefined if there is no such live process. */
export type ProcStartFn = (pid: number) => string | undefined;

/**
 * Start time from a /proc/<pid>/stat line, or undefined for a process that can never come back:
 * stopped with no controlling terminal (suspended, then its terminal was closed).
 */
export function liveProcStart(stat: string): string | undefined {
  // comm (field 2) may contain spaces and parens: split after the last ')'.
  // The remainder starts at field 3: state is index 0, tty_nr index 4, starttime index 19.
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  if (f[0] === 'T' && f[4] === '0') return undefined;
  return f[19];
}

export const procStartOf: ProcStartFn = pid => {
  try { return liveProcStart(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return undefined; }
};

const safeReaddir = (d: string) => { try { return readdirSync(d); } catch { return []; } };

export function scanRegistry(configDirs: string[], procStart: ProcStartFn = procStartOf): RegistryEntry[] {
  const out: RegistryEntry[] = [];
  for (const configDir of configDirs) {
    const sdir = join(configDir, 'sessions');
    for (const f of safeReaddir(sdir)) {
      if (!f.endsWith('.json')) continue;
      let j: any;
      try { j = JSON.parse(readFileSync(join(sdir, f), 'utf8')); } catch { continue; }
      if (!j || typeof j.pid !== 'number' || typeof j.sessionId !== 'string') continue;
      const live = procStart(j.pid);
      if (live === undefined) continue;
      if (j.procStart !== undefined && String(j.procStart) !== live) continue;
      out.push({
        pid: j.pid,
        procStart: j.procStart === undefined ? undefined : String(j.procStart),
        sessionId: j.sessionId,
        cwd: typeof j.cwd === 'string' ? j.cwd : '',
        name: typeof j.name === 'string' ? j.name : undefined,
        kind: typeof j.kind === 'string' ? j.kind : '',
        status: typeof j.status === 'string' ? j.status : '',
        waitingFor: typeof j.waitingFor === 'string' ? j.waitingFor : undefined,
        statusUpdatedAt: typeof j.statusUpdatedAt === 'number' ? j.statusUpdatedAt : 0,
        configDir,
      });
    }
  }
  return out;
}

export function transcriptPathFor(e: RegistryEntry): string | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(e.sessionId)) return undefined;
  const projects = join(e.configDir, 'projects');
  for (const p of safeReaddir(projects)) {
    const cand = join(projects, p, `${e.sessionId}.jsonl`);
    if (existsSync(cand)) return cand;
  }
  return undefined;
}
