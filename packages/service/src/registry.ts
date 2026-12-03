import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export interface RegistryEntry {
  pid: number; procStart?: string; sessionId: string; cwd: string; name?: string; kind: string;
  status: string; waitingFor?: string; statusUpdatedAt: number; configDir: string;
  /** Remote Control session id (`session_…`), only when Remote Control is on and the value is a plain id. */
  bridgeSessionId?: string;
  /** The session's local socket for messages from other sessions; only an absolute path ending in `.sock`. */
  messagingSocketPath?: string;
  peerProtocol?: number;
  /** What started the session: `cli`, `claude-desktop`, … */
  entrypoint?: string;
  /** Claude Desktop's own id for the session (`local_…`), only when it has that shape, so it can go in a link. */
  hostSessionId?: string;
  /** A key file for the messaging socket (`<pid>.<hash>.key`) is beside the entry. */
  hasPeerKey: boolean;
}

/**
 * Returns the process start time as the registry writes it on this platform (clock ticks on Linux, a UTC
 * date string on macOS), or undefined if there is no such live process.
 */
export type ProcStartFn = (pid: number) => string | undefined;

const squeeze = (s: string): string => s.trim().replace(/\s+/g, ' ');

/**
 * True when two start times name the same moment: equal after trimming and collapsing runs of whitespace
 * (a date string may be padded, `Dec  2` or `Dec 2`). Never true when either side is unknown.
 */
export function sameStart(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && squeeze(a) === squeeze(b);
}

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

/** Claude Code writes `null` when Remote Control is turned off; anything not a plain id is ignored so it can go in a URL. */
const BRIDGE_ID = /^session_[A-Za-z0-9]+$/;

const HOST_ID = /^local_[A-Za-z0-9-]{1,64}$/;
const socketPath = (v: unknown): string | undefined =>
  typeof v === 'string' && isAbsolute(v) && v.endsWith('.sock') && !v.includes('\0') ? v : undefined;

const safeReaddir = (d: string) => { try { return readdirSync(d); } catch { return []; } };

export function scanRegistry(configDirs: string[], procStart: ProcStartFn = procStartOf): RegistryEntry[] {
  const out: RegistryEntry[] = [];
  for (const configDir of configDirs) {
    const sdir = join(configDir, 'sessions');
    const files = safeReaddir(sdir);
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      let j: any;
      try { j = JSON.parse(readFileSync(join(sdir, f), 'utf8')); } catch { continue; }
      if (!j || typeof j.pid !== 'number' || typeof j.sessionId !== 'string') continue;
      const live = procStart(j.pid);
      if (live === undefined) continue;
      if (j.procStart !== undefined && !sameStart(String(j.procStart), live)) continue;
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
        bridgeSessionId: typeof j.bridgeSessionId === 'string' && BRIDGE_ID.test(j.bridgeSessionId) ? j.bridgeSessionId : undefined,
        messagingSocketPath: socketPath(j.messagingSocketPath),
        peerProtocol: typeof j.peerProtocol === 'number' ? j.peerProtocol : undefined,
        entrypoint: typeof j.entrypoint === 'string' ? j.entrypoint : undefined,
        hostSessionId: typeof j.hostSessionId === 'string' && HOST_ID.test(j.hostSessionId) ? j.hostSessionId : undefined,
        hasPeerKey: files.some(k => k.startsWith(`${j.pid}.`) && k.endsWith('.key')),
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
