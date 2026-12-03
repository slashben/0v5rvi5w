import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { Typist } from './control.js';
import type { TmuxResolver } from './tmuxpath.js';
import type { JumpResult } from './http.js';

export type Run = (cmd: string, args: string[], input?: string) => Promise<{ stdout: string }>;

export const SUBMIT_DELAY_MS = 150;
export const MAX_PROMPT = 100_000;
const BUFFER = '0v5rvi5w';

/** Real Run: execFile with `input` written to the child's stdin. */
export const execRun: Run = (cmd, args, input) => new Promise((resolve, reject) => {
  const child = execFile(cmd, args, { timeout: 5000, maxBuffer: 1024 * 1024 }, (err, stdout) =>
    err ? reject(err) : resolve({ stdout: String(stdout) }));
  child.stdin?.on('error', () => { /* child exited early; execFile reports the failure */ });
  child.stdin?.end(input);
});

/** Strips ESC bytes (so `ESC[201~` cannot end the bracketed paste), normalizes \r\n to \n, trims trailing newlines. */
export function cleanPrompt(text: string): string {
  return text.replace(/\x1b/g, '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

/** The tmux session a pane belongs to and the pids of the tmux clients attached to it (none when detached). */
export interface TmuxSession { name: string; clients: number[] }

export class TmuxPanes {
  private panes = new Map<string, { pane: string; session: string }>(); // tty → pane
  private clients = new Map<string, number[]>(); // session name → attached client pids
  /** `tmux` is asked on every refresh, so a tmux installed or removed while the service runs is noticed. */
  constructor(private tmux: TmuxResolver, private run: Run = execRun) {}

  async refresh(): Promise<void> {
    const tmuxPath = this.tmux();
    if (!tmuxPath) { this.panes = new Map(); this.clients = new Map(); return; }
    try {
      // Space, not tab: without a UTF-8 locale (a launchd agent has none) tmux prints "_" for a tab.
      const { stdout } = await this.run(tmuxPath, ['list-panes', '-a', '-F', '#{pane_tty} #{pane_id} #{session_name}']);
      const next = new Map<string, { pane: string; session: string }>();
      for (const line of stdout.split('\n')) {
        const [tty, pane, ...name] = line.split(' ');
        if (tty && pane) next.set(tty, { pane: pane.trim(), session: name.join(' ') });
      }
      this.panes = next;
    } catch { this.panes = new Map(); this.clients = new Map(); return; }
    this.clients = await this.listClients(tmuxPath);
  }

  private async listClients(tmuxPath: string): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    try {
      const { stdout } = await this.run(tmuxPath, ['list-clients', '-F', '#{client_pid} #{session_name}']);
      for (const line of stdout.split('\n')) {
        const i = line.indexOf(' ');
        const pid = Number(line.slice(0, i));
        if (i <= 0 || !Number.isInteger(pid) || pid <= 0) continue;
        const name = line.slice(i + 1);
        out.set(name, [...(out.get(name) ?? []), pid]);
      }
    } catch { return new Map(); }
    return out;
  }

  paneForTty(tty: string): string | undefined { return this.panes.get(tty)?.pane; }

  sessionForTty(tty: string): TmuxSession | undefined {
    const p = this.panes.get(tty);
    return p ? { name: p.session, clients: this.clients.get(p.session) ?? [] } : undefined;
  }
}

const FAILED: JumpResult = { ok: false, reason: 'tmux command failed' };
export const NOT_SUBMITTED: JumpResult = { ok: false, reason: 'session started waiting; the text was typed but not submitted — clear it in the terminal' };
const CHANGED: JumpResult = { ok: false, reason: 'tmux pane changed, try again' };

/**
 * `tty` is the terminal the session was routed to; typing proceeds only while the pane still has it
 * (a reused pane id or stale cache must not receive someone else's prompt). Each prompt uses its own
 * tmux buffer so concurrent prompts cannot paste each other's text.
 */
export function tmuxTypist(
  tmuxPath: string, pane: string, run: Run = execRun,
  sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
  tty?: string,
): Typist {
  /** Verifies the pane's tty and leaves copy mode (which would swallow Enter and Escape). */
  async function ready(): Promise<JumpResult | undefined> {
    const { stdout } = await run(tmuxPath, ['display-message', '-p', '-t', pane, '#{pane_tty} #{pane_in_mode}']);
    const [curTty, inMode] = stdout.trim().split(' ');
    if (tty !== undefined && curTty !== tty) return CHANGED;
    if (inMode === '1') await run(tmuxPath, ['copy-mode', '-q', '-t', pane]);
    return undefined;
  }
  async function key(name: string): Promise<JumpResult> {
    try {
      const bad = await ready();
      if (bad) return bad;
      await run(tmuxPath, ['send-keys', '-t', pane, name]);
      return { ok: true };
    } catch { return FAILED; }
  }
  return {
    async prompt(text, stillClear) {
      const buf = `${BUFFER}-${randomBytes(6).toString('hex')}`;
      try {
        const bad = await ready();
        if (bad) return bad;
        await run(tmuxPath, ['load-buffer', '-b', buf, '-'], cleanPrompt(text));
        try {
          await run(tmuxPath, ['paste-buffer', '-p', '-d', '-b', buf, '-t', pane]);
        } catch (e) {
          await run(tmuxPath, ['delete-buffer', '-b', buf]).catch(() => {});
          throw e;
        }
        await sleep(SUBMIT_DELAY_MS);
        if (!stillClear()) return NOT_SUBMITTED;
        await run(tmuxPath, ['send-keys', '-t', pane, 'Enter']);
        return { ok: true };
      } catch { return FAILED; }
    },
    interrupt: () => key('Escape'),
    clearInput: () => key('C-c'),
  };
}
