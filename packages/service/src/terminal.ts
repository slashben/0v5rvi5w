import type { ancestors as Ancestors, ttyOf as TtyOf } from './proctree.js';
import type { TmuxPanes, TmuxSession } from './tmux.js';

/** Without `ttyOf` and `panes` no session counts as inside tmux. */
export interface TerminalDeps {
  ancestors: typeof Ancestors; ttyOf?: typeof TtyOf; panes?: Pick<TmuxPanes, 'sessionForTty'>;
}

/** The tmux session whose pane runs `pid`, if any. */
export function tmuxSessionOf(pid: number, deps: TerminalDeps): TmuxSession | undefined {
  const tty = deps.ttyOf?.(pid);
  return tty === undefined ? undefined : deps.panes?.sessionForTty(tty);
}

/**
 * Process chains (nearest first) that lead to the terminal windows showing a session. A session inside
 * tmux descends from the tmux server, so its windows are found above the attached tmux clients: one
 * chain per client, none when detached. Otherwise the single chain above the session process.
 */
export function terminalChains(pid: number, deps: TerminalDeps): number[][] {
  const tmux = tmuxSessionOf(pid, deps);
  if (tmux) return tmux.clients.map(c => [c, ...deps.ancestors(c)]);
  return [[pid, ...deps.ancestors(pid)]];
}

/** A session counts as focused when the focused terminal's pid is in any of its chains. */
export function sessionFocused(pid: number, focusedPid: number, deps: TerminalDeps): boolean {
  return terminalChains(pid, deps).some(chain => chain.includes(focusedPid));
}
