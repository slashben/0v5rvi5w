import { accessSync, constants, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Proc { cmd: string; args: string[] }
/** `setup` (tmux mode only) runs to completion first; then `run` is spawned with stdio inherited. */
export interface WrapPlan { setup?: Proc; run: Proc }

const PANE_VARS = new Set(['TMUX', 'TMUX_PANE', 'TERM']);

/** tmux treats an argv element ending in `;` as a command separator; a backslash before it escapes it. */
function esc(s: string): string {
  return s.endsWith(';') ? s.slice(0, -1) + '\\;' : s;
}

/**
 * The pane's shell. It runs claude (its argv only, never re-read by a shell) and, when claude exits non-zero
 * (bad flag, unknown --resume id), keeps its output on screen until Enter. INT and QUIT are caught (not ignored,
 * so claude still gets the default action) so the shell outlives a signal sent to the pane's process group.
 */
const PANE_SCRIPT = 'trap : INT QUIT; /usr/bin/env -i TMUX="$TMUX" TMUX_PANE="$TMUX_PANE" TERM="$TERM" "$@"; s=$?; '
  + 'if [ "$s" -ne 0 ]; then printf \'\\n0v5rvi5w: claude exited with status %s; press Enter to close\' "$s"; read -r _; fi; '
  + 'exit "$s"';

const BYPASS_FLAGS = new Set(['-p', '--print', '-v', '--version', '-h', '--help', '--bg', '--background']);
const SUBCOMMANDS = new Set([
  'agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install', 'logs', 'mcp', 'plugin', 'plugins',
  'purge', 'respawn', 'rm', 'setup-token', 'stop', 'kill', 'ultrareview', 'update', 'upgrade',
]);

/** False for non-interactive or informational invocations, which must run claude directly. */
export function shouldWrap(args: string[], tty: { stdinTTY: boolean; stdoutTTY: boolean }): boolean {
  if (!tty.stdinTTY || !tty.stdoutTTY) return false;
  if (args.some(a => BYPASS_FLAGS.has(a))) return false;
  return !(args.length > 0 && SUBCOMMANDS.has(args[0]));
}

/**
 * Not wrapping (no tmux, already inside tmux, or shouldWrap says no) → run claude directly. Otherwise one tmux
 * setup invocation (detached, short-lived; it alone carries the environment in its argv, so the long-lived
 * attach process exposes no secrets in /proc): a throwaway holder window creates the session, the session options are set, then the window that
 * runs claude is created (history-limit is read at pane creation, so it must come after the options), the holder
 * is killed. `run` only attaches. The session ends when claude exits because its window is the only one (after
 * Enter, when claude failed: see PANE_SCRIPT).
 * claude runs under `env -i` with the caller's whole environment, so nothing leaks in from the tmux server;
 * only TMUX, TMUX_PANE and TERM keep the values tmux gives the pane. No shell sees the claude args or env values.
 */
export function planWrap(
  claudeArgs: string[], env: NodeJS.ProcessEnv, cwd: string, tmuxPath: string | undefined, pid: number,
  tty: { stdinTTY: boolean; stdoutTTY: boolean } = { stdinTTY: true, stdoutTTY: true },
): WrapPlan {
  const claude = resolveClaude(env) ?? 'claude';
  if (!tmuxPath || env.TMUX || !shouldWrap(claudeArgs, tty)) return { run: { cmd: claude, args: claudeArgs } };
  const name = `0v5-${pid}`;
  const pairs = Object.entries(env)
    .filter((e): e is [string, string] => e[1] !== undefined && !e[0].includes('=') && !PANE_VARS.has(e[0]))
    .map(([k, v]) => `${k}=${v}`);
  const opt = (k: string, v: string): string[] => ['set-option', '-t', name, k, v, ';'];
  return {
    setup: { cmd: tmuxPath, args: [
      'new-session', '-d', '-s', name, '-c', esc(cwd), 'cat', ';',
      ...opt('mouse', 'on'), ...opt('status', 'off'), ...opt('history-limit', '50000'),
      // the terminal title carries the session name: a launched terminal never runs a prompt that would title it
      ...opt('set-titles', 'on'), ...opt('set-titles-string', '#T · #{b:pane_current_path} [#S]'),
      'new-window', '-t', `${name}:`, '-c', esc(cwd),
      '/bin/sh', '-c', PANE_SCRIPT, 'sh',
      ...pairs.map(esc), claude, ...claudeArgs.map(esc), ';',
      // remain-on-exit is a window option: set it on the claude window (same command queue, so before claude can exit)
      'set-option', '-w', '-t', `${name}:`, 'remain-on-exit', 'off', ';',
      'kill-window', '-t', `${name}:^`,
    ] },
    run: { cmd: tmuxPath, args: ['attach-session', '-t', name] },
  };
}

export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch { return false; }
}

/**
 * The claude to start. `OVERVIEW_CLAUDE_FOUND` (written into the unit by `install`) wins while that file exists:
 * systemd starts the service before the desktop session adds ~/.local/bin, where Claude Code's installer puts
 * it, to the PATH. Otherwise the first claude on PATH.
 */
export function resolveClaude(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const found = env.OVERVIEW_CLAUDE_FOUND;
  if (found && isExecutableFile(found)) return found;
  return findOnPath('claude', env.PATH ?? '');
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
