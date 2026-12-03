import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';

export const FOCUS_SEEN_MS = 2000;
const SHOW_TIMEOUT_MS = 1000;

export interface WindowInfo {
  workspaceName: string; terminalPids: number[]; activePid: number | null; focused: boolean; focusSince: number;
  /** The window's workspace file or single folder, as the extension reported it. Untrusted: check before use. */
  workspacePath?: string;
}
const MAX_PATH = 4096;
export interface ShowResult { ok: boolean; workspaceName?: string; workspacePath?: string }

export function focusSeenDue(focusSince: number, stateSince: number, now: number): boolean {
  return now - Math.max(focusSince, stateSince) >= FOCUS_SEEN_MS;
}

/**
 * WebSocket hub for the VS Code extension. Host/Origin checking is done by the
 * HTTP server before `onUpgrade`; this class only checks the path.
 */
export class ExtHub {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly windows = new Map<WebSocket, WindowInfo>();
  private readonly pending = new Map<string, (ok: boolean) => void>();

  constructor(private readonly now: () => number = Date.now) {}

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let path: string;
    try { path = new URL(req.url ?? '/', 'http://localhost').pathname; } catch { path = ''; }
    if (path !== '/ext') { socket.destroy(); return; }
    this.wss.handleUpgrade(req, socket, head, ws => this.attach(ws));
  }

  private attach(ws: WebSocket): void {
    ws.on('message', data => {
      let m: any;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'state') this.onState(ws, m);
      else if ((m.type === 'shown' || m.type === 'typed') && typeof m.id === 'string') this.pending.get(m.id)?.(m.ok === true);
    });
    ws.on('close', () => this.windows.delete(ws));
    ws.on('error', () => this.windows.delete(ws));
  }

  private onState(ws: WebSocket, m: any): void {
    if (!Array.isArray(m.terminalPids) || !m.terminalPids.every((n: unknown) => Number.isInteger(n))) return;
    const activePid = Number.isInteger(m.activePid) ? (m.activePid as number) : null;
    const next = {
      workspaceName: typeof m.workspaceName === 'string' ? m.workspaceName : '',
      terminalPids: m.terminalPids as number[], activePid, focused: m.focused === true,
      ...(typeof m.workspacePath === 'string' && m.workspacePath !== '' && m.workspacePath.length <= MAX_PATH ? { workspacePath: m.workspacePath as string } : {}),
    };
    const prev = this.windows.get(ws);
    const same = prev && prev.activePid === next.activePid && prev.focused === next.focused;
    this.windows.set(ws, { ...next, focusSince: same ? prev.focusSince : this.now() });
  }

  private find(pids: number[]): [WebSocket, WindowInfo] | undefined {
    for (const entry of this.windows) if (entry[1].terminalPids.some(p => pids.includes(p))) return entry;
    return undefined;
  }

  windowForPid(pids: number[]): WindowInfo | undefined {
    return this.find(pids)?.[1];
  }

  /** Sends `frame` (given a fresh id) to the window owning one of `pids` and waits up to 1 s for its reply. */
  private request(pids: number[], frame: (id: string, pid: number) => object): Promise<ShowResult> {
    const found = this.find(pids);
    if (!found) return Promise.resolve({ ok: false });
    const [ws, info] = found;
    const pid = info.terminalPids.find(p => pids.includes(p))!;
    const id = randomUUID();
    return new Promise(resolve => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        this.pending.delete(id);
        // the window's state as it is now: it may have changed since the request went out
        const now = this.windows.get(ws) ?? info;
        resolve(ok ? { ok, workspaceName: now.workspaceName, ...(now.workspacePath ? { workspacePath: now.workspacePath } : {}) } : { ok });
      };
      const timer = setTimeout(() => done(false), SHOW_TIMEOUT_MS);
      this.pending.set(id, done);
      try { ws.send(JSON.stringify(frame(id, pid))); } catch { done(false); }
    });
  }

  show(pids: number[]): Promise<ShowResult> {
    return this.request(pids, (id, pid) => ({ type: 'show', id, pid }));
  }

  /** Sends raw text to the terminal owning one of `pids`; false on no window, no reply within 1 s, or ok:false. */
  async type(pids: number[], text: string): Promise<boolean> {
    return (await this.request(pids, (id, pid) => ({ type: 'type', id, pid, text }))).ok;
  }

  focusedPidSince(): { pid: number; since: number } | undefined {
    for (const w of this.windows.values()) {
      if (w.focused && w.activePid !== null) return { pid: w.activePid, since: w.focusSince };
    }
    return undefined;
  }
}
