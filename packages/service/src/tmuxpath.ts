import { findOnPath, isExecutableFile } from './wrap.js';

export { resolveClaude } from './wrap.js';

/** Looks tmux up at the moment of use; undefined when there is none. */
export type TmuxResolver = () => string | undefined;

/**
 * The tmux to use right now. `OVERVIEW_TMUX` (written into the unit by `install`, or set by hand) wins while that
 * file exists, so the service drives the same tmux the wrapper starts sessions with; otherwise the first tmux on PATH.
 */
export function resolveTmux(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const pinned = env.OVERVIEW_TMUX;
  if (pinned && isExecutableFile(pinned)) return pinned;
  return findOnPath('tmux', env.PATH ?? '');
}
