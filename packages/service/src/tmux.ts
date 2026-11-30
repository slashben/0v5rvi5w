import { execFile } from 'node:child_process';
import type { Typist } from './control.js';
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

export class TmuxPanes {
  private map = new Map<string, string>();
  constructor(private tmuxPath: string, private run: Run = execRun) {}

  async refresh(): Promise<void> {
    try {
      const { stdout } = await this.run(this.tmuxPath, ['list-panes', '-a', '-F', '#{pane_tty} #{pane_id}']);
      const next = new Map<string, string>();
      for (const line of stdout.split('\n')) {
        const i = line.indexOf(' ');
        if (i > 0) next.set(line.slice(0, i), line.slice(i + 1).trim());
      }
      this.map = next;
    } catch { this.map = new Map(); }
  }

  paneForTty(tty: string): string | undefined { return this.map.get(tty); }
}

const FAILED: JumpResult = { ok: false, reason: 'tmux command failed' };

export function tmuxTypist(
  tmuxPath: string, pane: string, run: Run = execRun,
  sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
): Typist {
  return {
    async prompt(text) {
      try {
        await run(tmuxPath, ['load-buffer', '-b', BUFFER, '-'], cleanPrompt(text));
        await run(tmuxPath, ['paste-buffer', '-p', '-d', '-b', BUFFER, '-t', pane]);
        await sleep(SUBMIT_DELAY_MS);
        await run(tmuxPath, ['send-keys', '-t', pane, 'Enter']);
        return { ok: true };
      } catch { return FAILED; }
    },
    async interrupt() {
      try { await run(tmuxPath, ['send-keys', '-t', pane, 'Escape']); return { ok: true }; } catch { return FAILED; }
    },
  };
}
