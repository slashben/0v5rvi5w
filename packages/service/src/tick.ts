/**
 * One step of the service's 1 s timer: awaits `refresh` (the process snapshot), then calls `work(n)`, where
 * n counts the steps that reached `work`, from 1. A call made while a step is still running does nothing,
 * so a slow refresh cannot pile steps up. A rejected `refresh` or a throwing `work` goes to `onError`;
 * `work` still runs after a rejected `refresh`.
 */
export function makeTick(
  refresh: () => Promise<void>, work: (n: number) => void, onError: (err: unknown) => void,
): () => Promise<void> {
  let running = false;
  let n = 0;
  return async () => {
    if (running) return;
    running = true;
    try {
      try { await refresh(); } catch (err) { onError(err); }
      try { work(++n); } catch (err) { onError(err); }
    } finally {
      running = false;
    }
  };
}

/**
 * Whether anything acts on the tmux pane and client map right now: a browser tab (routes, typing, jump), or
 * "seen on focus", which decides by the tmux client in the focused editor window and so must not see a map
 * that is 10 s old. It can only act when a window is focused and a session is finished and not yet seen.
 */
export function panesWatched(tabs: number, focused: boolean, unseen: boolean): boolean {
  return tabs > 0 || (focused && unseen);
}

/** Whether step `n` asks tmux for its panes: every 2 steps while the map is watched, every 10 otherwise. */
export function panesDue(n: number, watched: boolean): boolean {
  return n % (watched ? 2 : 10) === 0;
}
