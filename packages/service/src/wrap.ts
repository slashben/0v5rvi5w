import { accessSync, constants, statSync } from 'node:fs';
import { join } from 'node:path';

export interface WrapPlan { cmd: string; args: string[] }

/** tmux treats an argv element ending in `;` as a command separator; a backslash before it escapes it. */
function esc(s: string): string {
  return s.endsWith(';') ? s.slice(0, -1) + '\\;' : s;
}

/**
 * tmux not installed, or already inside tmux → run claude directly. Otherwise one tmux invocation:
 * a throwaway holder window creates the session, the session options are set, then the window that runs
 * claude is created (history-limit is read at pane creation, so it must come after the options), the
 * holder is killed, and we attach. The session ends when claude exits because its window is the only one.
 */
export function planWrap(claudeArgs: string[], env: NodeJS.ProcessEnv, cwd: string, tmuxPath: string | undefined, pid: number): WrapPlan {
  if (!tmuxPath || env.TMUX) return { cmd: 'claude', args: claudeArgs };
  const name = `0v5-${pid}`;
  const envArgs = Object.entries(env)
    .filter((e): e is [string, string] => /^(CLAUDE_|ANTHROPIC_)/.test(e[0]) && e[1] !== undefined)
    .flatMap(([k, v]) => ['-e', esc(`${k}=${v}`)]);
  const opt = (k: string, v: string): string[] => ['set-option', '-t', name, k, v, ';'];
  return {
    cmd: tmuxPath,
    args: [
      'new-session', '-d', '-s', name, '-c', esc(cwd), 'cat', ';',
      ...opt('mouse', 'on'), ...opt('status', 'off'), ...opt('history-limit', '50000'),
      'new-window', '-t', `${name}:`, '-c', esc(cwd), ...envArgs, 'claude', ...claudeArgs.map(esc), ';',
      'kill-window', '-t', `${name}:^`, ';',
      'attach-session', '-t', name,
    ],
  };
}

export function findOnPath(name: string, pathEnv: string | undefined = process.env.PATH): string | undefined {
  for (const dir of (pathEnv ?? '').split(':')) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      if (statSync(candidate).isFile()) { accessSync(candidate, constants.X_OK); return candidate; }
    } catch { /* not here */ }
  }
  return undefined;
}
