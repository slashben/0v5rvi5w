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
 * Whether step `n` asks tmux for its panes: every 2 steps while a browser tab is connected, every 10 otherwise.
 * Nobody types into a session or looks at its route without a tab, so the slower pace only delays
 * "seen on focus" for a tmux session that is new.
 */
export function panesDue(n: number, tabs: number): boolean {
  return n % (tabs > 0 ? 2 : 10) === 0;
}
